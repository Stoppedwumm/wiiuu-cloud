import { randomUUID, randomBytes } from "node:crypto";
import { rm, readFile } from "node:fs/promises";
import os from "node:os";
import { capacity, cpuDelta } from "./capacity.js";
import { HttpError, hostPolicy, profile, userSettings } from "./schema.js";
import * as runtime from "./runtime.js";
import { Saves } from "./saves.js";
export class Sessions {
  constructor(db, adapter = runtime) {
    this.runtime = adapter;
    this.db = db;
    this.hostId = process.env.HOST_ID || "primary";
    this.key = `hosts/${this.hostId}`;
    this.saves = new Saves(db);
    this.busy = new Set();
    this.viewers = new Map();
    this.lastCpu = null;
    this.lastSync = new Map();
    this.ready = false;
    this.closing = false;
  }
  async init() {
    const stateRecord = await this.db.read(this.key);
    if (!stateRecord)
      await this.db.write(this.key, {
        policy: hostPolicy.parse({
          cpu: Number(process.env.HOST_CPU || os.cpus().length),
          ramMiB: Number(
            process.env.HOST_RAM_MIB || Math.floor(os.totalmem() / 1048576),
          ),
        }),
        sessions: {},
        sample: { at: 0 },
      });
    // Never steal an expired lease. Reconcile this host's actual containers first.
    const state = await this.state();
    const containers = await this.runtime.docker.listContainers({
      all: true,
      filters: JSON.stringify({
        label: [`wiiuu.host=${this.hostId}`, "wiiuu.managed=true"],
      }),
    });
    for (const c of containers)
      if (!state.sessions[c.Labels["wiiuu.session"]])
        throw new Error(
          `Untracked container ${c.Id}; manual reconciliation required before admission`,
        );
    for (const s of Object.values(state.sessions))
      await this.stop(s.id).catch((e) =>
        console.error("Recovery retained locked save", s.id, e.message),
      );
    await this.runtime.validate?.();
    await this.sample();
    await new Promise((r) => setTimeout(r, 1000));
    await this.sample();
    this.ready = !this.closing;
  }
  async state() {
    return this.db.read(this.key);
  }
  async list() {
    return Object.values((await this.state())?.sessions || {});
  }
  public(s) {
    if (!s) return null;
    return {
      id: s.id,
      gameId: s.gameId,
      title: s.title,
      status: s.status,
      createdAt: s.createdAt,
      lastSeen: s.lastSeen,
      usage: s.usage || null,
      syncError: s.syncError || null,
    };
  }
  async own(uid) {
    const lock = await this.db.read(`activeUsers/${uid}`);
    if (!lock) return null;
    if (lock.host !== this.hostId)
      throw new HttpError(409, "Your account has a stream on another host");
    return (await this.state()).sessions[lock.id] || null;
  }
  async update(id, fields) {
    await this.db.transaction(async (tx) => {
      const state = await tx.read(this.key);
      if (state.sessions[id]) {
        state.sessions[id] = { ...state.sessions[id], ...fields };
        await tx.patch(this.key, { sessions: state.sessions });
      }
    });
  }
  async start(uid, gameId) {
    if (!this.ready || this.closing) throw new HttpError(503, "Host is recovering");
    const game = await this.db.read(`games/${gameId}`);
    if (!game?.enabled) throw new HttpError(404, "Game unavailable");
    const settings = userSettings.parse(
      (await this.db.read(`users/${uid}`))?.settings || {},
    );
    const sessionId = randomUUID(),
      secret = randomBytes(32).toString("hex"),
      lock = `activeUsers/${uid}`;
    let s;
    await this.db.transaction(async (tx) => {
      if (this.closing) throw new HttpError(503, "Host is shutting down");
      const [h, us] = await Promise.all([tx.read(this.key), tx.read(lock)]);
      if (us)
        throw new HttpError(
          409,
          "You already have an active stream. Resume or stop it first.",
        );
      if (Date.now() - h.sample.at > 15000)
        throw new HttpError(503, "Resource telemetry is stale");
      const p = profile.parse({ ...h.policy.defaults, ...game.overrides });
      if (
        capacity(h.policy, h.sample, Object.values(h.sessions), p).available < 1
      )
        throw new HttpError(503, "Insufficient capacity for this game");
      s = {
        id: sessionId,
        uid,
        gameId,
        title: game.title,
        secret,
        profile: p,
        settings,
        status: "starting",
        createdAt: Date.now(),
        lastSeen: Date.now(),
      };
      await tx.patch(this.key, { sessions: { ...h.sessions, [sessionId]: s } });
      await tx.create(lock, { id: sessionId, host: this.hostId });
    });
    this.busy.add(s.id);
    let restored = false;
    try {
      if (this.closing) throw new HttpError(503, "Host is shutting down");
      await this.saves.restore(uid, gameId, this.runtime.dataDir(s));
      restored = true;
      await this.runtime.create(s, game.rom);
      await this.update(s.id, { status: "running" });
      return this.public({ ...s, status: "running" });
    } catch (e) {
      // Preserve any game writes if startup failed after restoring the previous save.
      try {
        await this.runtime.halt(s);
        if (restored)
          await this.saves.upload(s.uid, s.gameId, this.runtime.dataDir(s));
        await this.release(s);
        await rm(this.runtime.dataDir(s), { recursive: true, force: true });
      } catch (cleanup) {
        await this.update(s.id, {
          status: "recovery_required",
          syncError: cleanup.message,
        });
      }
      throw e;
    } finally {
      this.busy.delete(s.id);
    }
  }
  async release(s) {
    await this.db.transaction(async (tx) => {
      const lock = `activeUsers/${s.uid}`,
        [h, us] = await Promise.all([tx.read(this.key), tx.read(lock)]);
      delete h.sessions[s.id];
      await tx.patch(this.key, { sessions: h.sessions });
      if (us?.id === s.id && us?.host === this.hostId) await tx.remove(lock);
    });
    this.lastSync.delete(s.id);
  }
  async stop(id) {
    if (this.busy.has(id))
      throw new HttpError(
        409,
        "Session operation in progress; try again shortly",
      );
    this.busy.add(id);
    try {
      const s = (await this.state()).sessions[id];
      if (!s) return;
      await this.update(id, { status: "stopping" });
      this.viewers.get(id)?.close(1000, "Session stopping");
      await this.runtime.halt(s);
      try {
        await this.saves.upload(s.uid, s.gameId, this.runtime.dataDir(s));
      } catch (e) {
        await this.update(id, { status: "sync_failed", syncError: e.message });
        throw new HttpError(
          503,
          "Save sync failed. Your local save and account lock are retained. Retry Stop to sync.",
        );
      }
      await this.release(s);
      await rm(this.runtime.dataDir(s), { recursive: true, force: true });
    } finally {
      this.busy.delete(id);
    }
  }
  async checkpoint(s) {
    if (this.busy.has(s.id) || s.status !== "running") return;
    this.busy.add(s.id);
    try {
      await this.runtime.worker(s, "/pause", {});
      try {
        await this.saves.upload(s.uid, s.gameId, this.runtime.dataDir(s), () =>
          this.runtime.worker(s, "/resume", {}),
        );
        this.lastSync.set(s.id, Date.now());
        await this.update(s.id, { syncError: null });
      } finally {
        await this.runtime.worker(s, "/resume", {});
      }
    } catch (e) {
      await this.update(s.id, { syncError: e.message });
    } finally {
      this.busy.delete(s.id);
    }
  }
  async sample() {
    const h = await this.state(),
      usages = {};
    for (const s of Object.values(h.sessions)) {
      try {
        const c = this.runtime.docker.getContainer(
          this.runtime.containerName(s.id),
        );
        const info = await c.inspect();
        if (!info.State.Running) {
          usages[s.id] = { cpu: 0, ramMiB: 0, exited: true };
          continue;
        }
        const st = await c.stats({ stream: false });
        const delta =
          st.cpu_stats.cpu_usage.total_usage -
          st.precpu_stats.cpu_usage.total_usage;
        const system =
          st.cpu_stats.system_cpu_usage - st.precpu_stats.system_cpu_usage;
        usages[s.id] = {
          cpu:
            system > 0
              ? Math.max(
                  0,
                  (delta / system) *
                    (st.cpu_stats.online_cpus || os.cpus().length),
                )
              : 0,
          ramMiB: (st.memory_stats.usage || 0) / 1048576,
        };
      } catch (e) {
        if (e.statusCode === 404)
          usages[s.id] = { cpu: 0, ramMiB: 0, exited: true };
        else throw e;
      }
    }
    let available = os.freemem() / 1048576,
      total = os.totalmem() / 1048576;
    try {
      const mem = await readFile("/host/proc/meminfo", "utf8");
      available = Number(mem.match(/MemAvailable:\s+(\d+)/)[1]) / 1024;
      total = Number(mem.match(/MemTotal:\s+(\d+)/)[1]) / 1024;
    } catch {}
    this.lastCpu = cpuDelta(os.cpus(), this.lastCpu);
    const sample = {
      at: Date.now(),
      cpuTotal: os.cpus().length,
      cpuUsed: this.lastCpu.used,
      ramTotalMiB: total,
      ramUsedMiB: total - available,
    };
    await this.db.transaction(async (tx) => {
      const state = await tx.read(this.key);
      for (const [id, usage] of Object.entries(usages))
        if (state.sessions[id]) state.sessions[id].usage = usage;
      await tx.patch(this.key, { sample, sessions: state.sessions });
    });
    for (const s of await this.list()) {
      if (this.busy.has(s.id)) continue;
      if (
        s.status === "running" &&
        (usages[s.id]?.exited ||
          Date.now() - s.lastSeen >
            Number(process.env.IDLE_TIMEOUT_SECONDS || 120) * 1000)
      )
        await this.stop(s.id).catch((e) =>
          console.error("Session cleanup", s.id, e.message),
        );
      else if (
        s.status === "running" &&
        Date.now() - (this.lastSync.get(s.id) || s.createdAt) > 60000
      )
        await this.checkpoint(s);
    }
  }
}
