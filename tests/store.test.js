import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { Store } from "../server/store.js";
const enabled = !!process.env.TEST_DATABASE_URL;
const db = enabled ? new Store(process.env.TEST_DATABASE_URL) : null;
if (db) await db.init();
after(async () => {
  if (db) await db.close();
});
test(
  "PostgreSQL rolls back account and capacity records together",
  { skip: !enabled },
  async () => {
    const key = `tests/${randomUUID()}`;
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.write(key, { reserved: true });
        throw Error("Interrupted reservation");
      }),
    );
    assert.equal(await db.read(key), null);
  },
);
test(
  "PostgreSQL scoped lists exclude nested or unrelated records",
  { skip: !enabled },
  async () => {
    const prefix = `tests/${randomUUID()}`;
    try {
      await db.write(prefix + "/one", { value: 1 });
      await db.write(prefix + "/one/nested", { value: 2 });
      assert.deepEqual(await db.list(prefix), [
        { id: "one", data: { value: 1 } },
      ]);
    } finally {
      await db.remove(prefix + "/one");
      await db.remove(prefix + "/one/nested");
    }
  },
);
test(
  "PostgreSQL stores binary saves atomically and unchanged saves retain their version",
  { skip: !enabled },
  async () => {
    const uid = randomUUID(),
      gameId = randomUUID(),
      bytes = Buffer.from("Saved progress\0\xff", "latin1"),
      hash = createHash("sha256").update(bytes).digest("hex"),
      version = randomUUID();
    try {
      await db.save(uid, gameId, bytes, hash, version);
      assert.deepEqual((await db.loadSave(uid, gameId)).archive, bytes);
      await db.save(uid, gameId, bytes, hash, randomUUID());
      assert.equal((await db.saveInfo(uid, gameId)).version, version);
      await assert.rejects(
        db.save(uid, gameId, Buffer.from("bad"), "bad", "not-a-uuid"),
      );
      assert.equal((await db.saveInfo(uid, gameId)).version, version);
      assert.equal((await db.listSaves(uid))[0].gameId, gameId);
    } finally {
      await db.pool.query("DELETE FROM saves WHERE uid=$1", [uid]);
    }
  },
);

test(
  "transactional catalog lists see writes before commit and roll back together",
  { skip: !enabled },
  async () => {
    const prefix = `tests/${randomUUID()}`;
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.create(`${prefix}/game`, { rom: "Game.nsp" });
        assert.deepEqual(await tx.list(prefix), [
          { id: "game", data: { rom: "Game.nsp" } },
        ]);
        throw new Error("rollback import");
      }),
      /rollback import/,
    );
    assert.deepEqual(await db.list(prefix), []);
  },
);
