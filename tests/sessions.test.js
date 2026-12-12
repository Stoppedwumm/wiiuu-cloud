import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Store } from "../server/store.js";
import { Sessions } from "../server/sessions.js";
import { hostPolicy } from "../server/schema.js";
const enabled = !!process.env.TEST_DATABASE_URL;
const db = enabled ? new Store(process.env.TEST_DATABASE_URL) : null;
if (db) await db.init();
after(async () => {
  if (db) await db.close();
});
async function fixture({
  cpu = 16,
  haltFails = false,
  saveFails = false,
} = {}) {
  const key = randomUUID(),
    dir = await mkdtemp(path.join(os.tmpdir(), "wiiuu-sessions-"));
  process.env.HOST_ID = key;
  const live = new Set();
  const adapter = {
    dataDir: (s) => path.join(dir, s.id),
    create: async (s) => {
      live.add(s.id);
    },
    halt: async (s) => {
      if (haltFails) throw Error("Docker unavailable");
      live.delete(s.id);
    },
  };
  const manager = new Sessions(db, adapter);
  manager.ready = true;
  manager.saves = {
    restore: async () => {},
    upload: async () => {
      if (saveFails) throw Error("PostgreSQL unavailable");
    },
  };
  await db.write(manager.key, {
    policy: hostPolicy.parse({
      cpu,
      ramMiB: 65536,
      headroom: 0.1,
      maxSessions: 8,
    }),
    sessions: {},
    sample: {
      at: Date.now(),
      cpuTotal: 16,
      cpuUsed: 0,
      ramTotalMiB: 65536,
      ramUsedMiB: 0,
    },
  });
  await db.write(`games/${key}`, {
    title: "Test",
    rom: "test.nro",
    enabled: true,
    overrides: { cpu: 4, ramMiB: 4096 },
  });
  return {
    manager,
    key,
    live,
    close: async () => {
      for (const s of await manager.list())
        await db.remove(`activeUsers/${s.uid}`);
      await db.remove(manager.key);
      await db.remove(`games/${key}`);
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test(
  "transaction: concurrent starts for same user create exactly one stream",
  { skip: !enabled },
  async () => {
    const f = await fixture();
    try {
      const uid = randomUUID(),
        results = await Promise.allSettled(
          Array.from({ length: 5 }, () => f.manager.start(uid, f.key)),
        );
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(f.live.size, 1);
      assert.equal((await f.manager.list()).length, 1);
      assert.ok(
        results
          .filter((r) => r.status === "rejected")
          .every((r) => r.reason.status === 409),
      );
    } finally {
      await f.close();
    }
  },
);
test(
  "transaction: simultaneous users cannot overbook final capacity slot",
  { skip: !enabled },
  async () => {
    const f = await fixture({ cpu: 5 });
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => f.manager.start(randomUUID(), f.key)),
      );
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(f.live.size, 1);
    } finally {
      await f.close();
    }
  },
);
test(
  "stale telemetry rejects new games before creating a container",
  { skip: !enabled },
  async () => {
    const f = await fixture();
    try {
      await db.patch(f.manager.key, { "sample.at": 0 });
      await assert.rejects(
        f.manager.start(randomUUID(), f.key),
        (e) => e.status === 503,
      );
      assert.equal(f.live.size, 0);
    } finally {
      await f.close();
    }
  },
);
test(
  "failed Docker cleanup keeps account locked; successful stop releases it",
  { skip: !enabled },
  async () => {
    const f = await fixture({ haltFails: true });
    try {
      const uid = randomUUID(),
        s = await f.manager.start(uid, f.key);
      await assert.rejects(f.manager.stop(s.id));
      assert.equal((await f.manager.own(uid)).id, s.id);
      assert.equal(f.live.size, 1);
      await assert.rejects(
        f.manager.start(uid, f.key),
        (e) => e.status === 409,
      );
    } finally {
      await f.close();
    }
  },
);
test(
  "failed save sync retains lock for retry after container removal",
  { skip: !enabled },
  async () => {
    const f = await fixture({ saveFails: true });
    try {
      const uid = randomUUID(),
        s = await f.manager.start(uid, f.key);
      await assert.rejects(f.manager.stop(s.id), (e) => e.status === 503);
      assert.equal(f.live.size, 0);
      assert.equal((await f.manager.own(uid)).status, "sync_failed");
      f.manager.saves.upload = async () => {};
      await f.manager.stop(s.id);
      assert.equal(await f.manager.own(uid), null);
    } finally {
      await f.close();
    }
  },
);

test(
  "shutdown blocks an admission that was already waiting for database reads",
  { skip: !enabled },
  async () => {
    const f = await fixture();
    const read = db.read.bind(db);
    let signalRead, resumeRead;
    const reading = new Promise((resolve) => {
      signalRead = resolve;
    });
    const resume = new Promise((resolve) => {
      resumeRead = resolve;
    });
    db.read = async (key, client) => {
      if (key === `games/${f.key}`) {
        signalRead();
        await resume;
      }
      return read(key, client);
    };
    try {
      const starting = f.manager.start(randomUUID(), f.key);
      await reading;
      f.manager.closing = true;
      f.manager.ready = false;
      resumeRead();
      await assert.rejects(starting, (error) => error.status === 503);
      assert.equal(f.live.size, 0);
      assert.equal((await f.manager.list()).length, 0);
    } finally {
      resumeRead();
      db.read = read;
      await f.close();
    }
  },
);
