import Docker from "dockerode";
import path from "node:path";
import { mkdir, writeFile, access } from "node:fs/promises";
export const docker = new Docker({
  socketPath: process.env.DOCKER_SOCKET || "/var/run/docker.sock",
});
export const stateDir = path.resolve(
  process.env.STATE_DIR || "/var/lib/wiiuu-cloud",
);
export const containerName = (id) => `wiiuu-${id}`;
export const workerURL = (id) => `http://${containerName(id)}:9000`;
export async function worker(s, route, body) {
  const r = await fetch(`${workerURL(s.id)}${route}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${s.secret}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(route === "/stop" ? 25000 : 5000),
  });
  if (!r.ok) throw new Error(`Worker ${route} failed: ${r.status}`);
  return r.json();
}
export function dataDir(s) {
  return path.join(stateDir, "sessions", s.id);
}
export async function create(s, rom) {
  const dir = dataDir(s);
  await mkdir(path.join(dir, "bis/user"), { recursive: true });
  await mkdir(path.join(dir, "bis/system"), { recursive: true });
  await mkdir(path.join(dir, "system"), { recursive: true });
  const gamePath = path.join(process.env.GAMES_DIR || "/srv/wiiuu/games", rom);
  await access(gamePath);
  const keyMounts = [];
  for (const name of ["prod.keys", "title.keys"]) {
    const source = path.join(process.env.KEYS_DIR || "/srv/wiiuu/keys", name);
    try {
      await access(source);
      keyMounts.push({
        Type: "bind",
        Source: source,
        Target: `/data/system/${name}`,
        ReadOnly: true,
      });
    } catch (e) {
      if (name === "prod.keys" || e.code !== "ENOENT") throw e;
    }
  }
  await writeFile(
    path.join(dir, "launch.json"),
    JSON.stringify({
      profile: s.profile,
      settings: s.settings,
      extension: path.extname(rom),
    }),
    { mode: 0o644 },
  );
  // New files inside restored directories must be writable by the unprivileged worker.
  const { execFile } = await import("node:child_process");
  await new Promise((ok, no) =>
    execFile("chown", ["-R", "1000:1000", dir], (e) => (e ? no(e) : ok())),
  );
  const devices = process.env.GPU_DEVICE
    ? [
        {
          PathOnHost: process.env.GPU_DEVICE,
          PathInContainer: "/dev/dri/renderD128",
          CgroupPermissions: "rwm",
        },
      ]
    : [];
  const c = await docker.createContainer({
    Image: process.env.WORKER_IMAGE || "wiiuu-cloud-worker:local",
    name: containerName(s.id),
    User: "1000:1000",
    Env: [`SESSION_SECRET=${s.secret}`, "DISPLAY=:99", "HOME=/tmp/home"],
    Labels: {
      "wiiuu.managed": "true",
      "wiiuu.host": process.env.HOST_ID || "primary",
      "wiiuu.session": s.id,
    },
    HostConfig: {
      NetworkMode: process.env.WORKER_NETWORK || "wiiuu-cloud",
      Memory: s.profile.ramMiB * 1024 * 1024,
      MemorySwap: s.profile.ramMiB * 1024 * 1024,
      NanoCpus: Math.round(s.profile.cpu * 1e9),
      PidsLimit: 256,
      ShmSize: 512 * 1024 * 1024,
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges:true"],
      Devices: devices,
      GroupAdd: process.env.GPU_GID ? [process.env.GPU_GID] : [],
      Tmpfs: { "/tmp": "rw,nosuid,size=1g,uid=1000,gid=1000" },
      Mounts: [
        { Type: "bind", Source: dir, Target: "/data" },
        {
          Type: "bind",
          Source: gamePath,
          Target: `/game/title${path.extname(rom)}`,
          ReadOnly: true,
        },
        ...keyMounts,
        {
          Type: "bind",
          Source: path.join(
            process.env.FIRMWARE_DIR || "/srv/wiiuu/firmware",
            "Contents",
          ),
          Target: "/data/bis/system/Contents",
          ReadOnly: true,
        },
      ],
      LogConfig: {
        Type: "json-file",
        Config: { "max-size": "10m", "max-file": "2" },
      },
      RestartPolicy: { Name: "no" },
    },
  });
  await c.start();
  for (let i = 0; i < 60; i++) {
    try {
      const status = await worker(s, "/health");
      if (status.ready) return;
    } catch {}
    const info = await c.inspect();
    if (!info.State.Running)
      throw new Error("Emulator container exited; inspect Docker logs");
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Emulator failed to become ready in 30 seconds");
}
export async function halt(s) {
  const c = docker.getContainer(containerName(s.id));
  try {
    if ((await c.inspect()).State.Running) {
      try {
        await worker(s, "/stop", {});
      } catch {}
      try {
        await c.stop({ t: 20 });
      } catch (e) {
        if (e.statusCode !== 304) throw e;
      }
    }
  } catch (e) {
    if (e.statusCode !== 404) throw e;
  }
  // Removal is required before releasing the account lock.
  try {
    await c.remove({ force: false });
  } catch (e) {
    if (e.statusCode !== 404) throw e;
  }
}
