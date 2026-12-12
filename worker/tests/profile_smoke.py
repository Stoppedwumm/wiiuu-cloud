"""Exercise the compiled emulator's account initialization without games or keys."""
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

EMULATOR = '/opt/emulator/Ryujinx.Headless.SDL2'
DEFAULT_ID = '00000000000000010000000000000000'
RESTORED_ID = '00000000000000020000000000000000'

with tempfile.TemporaryDirectory(prefix='profile-smoke-') as temporary:
    root = Path(temporary)
    runtime = root / 'runtime'
    runtime.mkdir(mode=0o700)
    home = root / 'home'
    home.mkdir()
    config = home / '.config'
    config.mkdir()
    env = {**os.environ, 'HOME': str(home), 'XDG_CONFIG_HOME': str(config), 'DISPLAY': ':99', 'XDG_RUNTIME_DIR': str(runtime)}
    display = subprocess.Popen(['Xvfb', ':99', '-screen', '0', '1280x720x24', '-nolisten', 'tcp', '-ac'], env=env)
    try:
        for attempt in range(50):
            check = subprocess.run(['xdotool', 'getdisplaygeometry'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if check.returncode == 0:
                break
            if display.poll() is not None:
                raise RuntimeError('Test X server exited')
            time.sleep(0.1)
        else:
            raise RuntimeError('Test X server did not become ready')

        data = root / 'data'
        data.mkdir()
        profiles_path = data / 'system' / 'Profiles.json'

        def initialize_accounts():
            # This fork leaves service threads alive after --list-inputs-ids.
            # That message is emitted after account initialization completes;
            # wait for it, inspect the real profile state, then stop the probe.
            log = root / 'probe.log'
            with log.open('w') as output:
                process = subprocess.Popen([EMULATOR, '--root-data-dir', str(data), '--list-inputs-ids', '--disable-file-logging', str(root / 'unused.nsp')], env=env, stdout=output, stderr=subprocess.STDOUT)
                try:
                    deadline = time.monotonic() + 15
                    while time.monotonic() < deadline:
                        if 'Input Ids:' in log.read_text(errors='replace'):
                            return json.loads(profiles_path.read_text())
                        if process.poll() is not None:
                            raise RuntimeError(f'Emulator probe exited before account initialization: {process.returncode}')
                        time.sleep(0.1)
                    raise RuntimeError('Emulator did not complete account initialization')
                finally:
                    if process.poll() is None:
                        process.terminate()
                        try:
                            process.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            process.kill()
                            process.wait()
                    print(log.read_text(errors='replace'))

        fresh = initialize_accounts()
        assert len(fresh['profiles']) == 1, fresh
        assert fresh['profiles'][0]['user_id'] == DEFAULT_ID, fresh
        assert fresh['last_opened'] == DEFAULT_ID, fresh

        # A synchronized profile must retain its identity and active selection.
        restored = copy.deepcopy(fresh)
        existing = copy.deepcopy(restored['profiles'][0])
        existing['user_id'] = RESTORED_ID
        existing['name'] = 'Existing player'
        restored['profiles'].append(existing)
        restored['last_opened'] = RESTORED_ID
        profiles_path.write_text(json.dumps(restored))
        reopened = initialize_accounts()
        assert len(reopened['profiles']) == 2, reopened
        assert reopened['last_opened'] == RESTORED_ID, reopened
        selected = next(p for p in reopened['profiles'] if p['user_id'] == RESTORED_ID)
        default = next(p for p in reopened['profiles'] if p['user_id'] == DEFAULT_ID)
        assert selected['name'] == 'Existing player', reopened
        assert selected['account_state'] == fresh['profiles'][0]['account_state'], reopened
        assert default['account_state'] != selected['account_state'], reopened
        print('Fresh and restored emulator user profiles initialized successfully')
    finally:
        display.terminate()
        try:
            display.wait(timeout=5)
        except subprocess.TimeoutExpired:
            display.kill()
            display.wait()
