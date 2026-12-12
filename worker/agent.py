"""One headless emulator, one authenticated tunnel-compatible A/V websocket."""
import asyncio
import hmac
import json
import os
import signal
import time
from aiohttp import web, WSMsgType

SECRET = os.environ['SESSION_SECRET']
LAUNCH = json.load(open('/data/launch.json'))
P, S = LAUNCH['profile'], LAUNCH['settings']
KEYS = ['x', 'z', 'v', 'c', 'e', 'u', 'q', 'o', 'minus', 'plus', 'f', 'h', 'Up', 'Down', 'Left', 'Right']
AXES = [('a', 'd'), ('w', 's'), ('j', 'l'), ('i', 'k')]
emulator = None
viewer = None
held = set()
last_input = 0
paused_at = 0
stopping = False
input_lock = asyncio.Lock()
children = []

async def spawn(*args, **kwargs):
    p = await asyncio.create_subprocess_exec(*args, **kwargs)
    return p

async def keys(wanted):
    global held
    async with input_lock:
        args = []
        for k in held - wanted:
            args += ['keyup', k]
        for k in wanted - held:
            args += ['keydown', k]
        if args:
            p = await spawn('xdotool', *args)
            await p.wait()
        held = wanted

async def apply_input(state):
    global last_input
    b, axes = state.get('buttons', []), state.get('axes', [])
    if len(b) != 16 or len(axes) != 4 or any(type(x) is not bool for x in b) or any(type(x) not in (int, float) or not -1 <= x <= 1 for x in axes):
        raise ValueError('Invalid controller state')
    wanted = {KEYS[i] for i, pressed in enumerate(b) if pressed}
    for value, (negative, positive) in zip(axes, AXES):
        if value < -S['deadzone']:
            wanted.add(negative)
        elif value > S['deadzone']:
            wanted.add(positive)
    last_input = time.monotonic()
    await keys(wanted)

@web.middleware
async def authenticate(request, handler):
    if not hmac.compare_digest(request.headers.get('Authorization', ''), 'Bearer ' + SECRET):
        raise web.HTTPUnauthorized()
    return await handler(request)

async def health(_request):
    return web.json_response({'ready': emulator is not None and emulator.returncode is None and not stopping})

async def pause(_request):
    global paused_at
    if emulator.returncode is not None:
        raise web.HTTPConflict()
    emulator.send_signal(signal.SIGSTOP)
    paused_at = time.monotonic()
    return web.json_response({'ok': True})

async def resume(_request):
    global paused_at
    if emulator.returncode is None:
        emulator.send_signal(signal.SIGCONT)
    paused_at = 0
    return web.json_response({'ok': True})

async def stop(_request):
    global stopping
    stopping = True
    await keys(set())
    if emulator.returncode is None:
        emulator.send_signal(signal.SIGCONT)
        emulator.send_signal(signal.SIGINT)
        try:
            await asyncio.wait_for(emulator.wait(), 18)
        except asyncio.TimeoutError:
            emulator.kill()
            await emulator.wait()
    return web.json_response({'ok': True})

async def play(request):
    global viewer
    if viewer is not None or stopping or emulator.returncode is not None:
        raise web.HTTPConflict()
    ws = web.WebSocketResponse(max_msg_size=8192, heartbeat=20)
    viewer = ws
    ff = None
    pump = None
    try:
        await ws.prepare(request)
        width, fps = P['width'], P['fps']
        height = 720 if width == 1280 else 1080
        # Small fMP4 fragments pass unchanged through Cloudflare's WebSocket tunnel.
        ff = await spawn('ffmpeg', '-hide_banner', '-loglevel', 'warning', '-nostdin',
            '-thread_queue_size', '64', '-f', 'x11grab', '-framerate', str(fps), '-video_size', f'{width}x{height}', '-i', ':99',
            '-thread_queue_size', '64', '-f', 'pulse', '-i', 'cloud.monitor',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-level:v', '4.2',
            '-pix_fmt', 'yuv420p', '-threads', '2', '-b:v', f"{P['bitrateKbps']}k", '-maxrate', f"{P['bitrateKbps']}k", '-bufsize', f"{P['bitrateKbps']}k",
            '-g', str(max(1, fps // 5)), '-keyint_min', str(max(1, fps // 5)), '-sc_threshold', '0',
            '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
            '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '100000', '-flush_packets', '1', '-f', 'mp4', 'pipe:1',
            stdout=asyncio.subprocess.PIPE)
        async def send_media():
            try:
                while chunk := await ff.stdout.read(65536):
                    await asyncio.wait_for(ws.send_bytes(chunk), 5)
            finally:
                await ws.close()
        pump = asyncio.create_task(send_media())
        async for message in ws:
            if message.type == WSMsgType.TEXT:
                packet = json.loads(message.data)
                if packet.get('type') == 'input':
                    await apply_input(packet['state'])
    finally:
        if pump:
            pump.cancel()
        if ff and ff.returncode is None:
            ff.kill()
            await ff.wait()
        await keys(set())
        viewer = None
    return ws

async def watchdog():
    global paused_at
    while True:
        await asyncio.sleep(.2)
        if held and time.monotonic() - last_input > 1:
            await keys(set())
        # A dead controller must never leave the emulator frozen indefinitely.
        if paused_at and time.monotonic() - paused_at > 30:
            if emulator.returncode is None:
                emulator.send_signal(signal.SIGCONT)
            paused_at = 0
        if emulator.returncode is not None and viewer:
            await viewer.close()

async def startup(app):
    global emulator
    os.makedirs('/tmp/home', exist_ok=True)
    os.makedirs('/tmp/runtime', mode=0o700, exist_ok=True)
    os.environ['XDG_RUNTIME_DIR'] = '/tmp/runtime'
    width = P['width']
    height = 720 if width == 1280 else 1080
    children.append(await spawn('Xvfb', ':99', '-screen', '0', f'{width}x{height}x24', '-nolisten', 'tcp', '-ac'))
    for _ in range(50):
        p = await spawn('xdotool', 'getdisplaygeometry', stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        if await p.wait() == 0:
            break
        await asyncio.sleep(.1)
    p = await spawn('pulseaudio', '--start', '--exit-idle-time=-1', '--load=module-null-sink sink_name=cloud', '--daemonize=yes')
    if await p.wait() != 0:
        raise RuntimeError('PulseAudio failed')
    os.environ['PULSE_SINK'] = 'cloud'
    args = ['/opt/emulator/Ryujinx.Headless.SDL2', '--root-data-dir', '/data', '--fullscreen', '--input-id-1', '0',
            '--graphics-backend', P['graphicsBackend'], '--resolution-scale', str(P['resolutionScale']),
            '--memory-manager-mode', P['memoryManager'], '--system-language', S['language'], '--system-region', S['region'],
            '--system-timezone', S['timezone'], '--disable-file-logging']
    for field, flag, invert in [('docked', '--disable-docked-mode', True), ('vsync', '--disable-vsync', True),
        ('ptc', '--disable-ptc', True), ('shaderCache', '--disable-shader-cache', True),
        ('textureRecompression', '--enable-texture-recompression', False), ('expandRam', '--expand-ram', False)]:
        enabled = not P[field] if invert else P[field]
        if enabled:
            args.append(flag)
    args.append('/game/title' + LAUNCH['extension'])
    emulator = await spawn(*args)
    await asyncio.sleep(2)
    if emulator.returncode is not None:
        raise RuntimeError('Headless emulator failed to launch')
    p = await spawn('xdotool', 'search', '--onlyvisible', '--pid', str(emulator.pid), stdout=asyncio.subprocess.PIPE)
    windows, _ = await p.communicate()
    if windows.strip():
        focus = await spawn('xdotool', 'windowfocus', windows.decode().splitlines()[-1])
        await focus.wait()
    # No desktop shell, emulator library, raw keyboard, mouse, or arbitrary CLI is exposed.
    app['watchdog'] = asyncio.create_task(watchdog())

async def cleanup(app):
    app['watchdog'].cancel()
    await stop(None)
    for child in children:
        if child.returncode is None:
            child.terminate()
            await child.wait()

app = web.Application(middlewares=[authenticate], client_max_size=8192)
app.add_routes([web.get('/health', health), web.post('/pause', pause), web.post('/resume', resume), web.post('/stop', stop), web.get('/play', play)])
app.on_startup.append(startup)
app.on_cleanup.append(cleanup)
web.run_app(app, host='0.0.0.0', port=9000, access_log=None)
