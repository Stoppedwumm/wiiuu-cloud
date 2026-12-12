import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Saves, safeEntry } from "../server/saves.js";
function memoryDB() {
  const snapshots = new Map();
  let failing = false;
  return {
    async save(uid, gameId, archive, sha256, version) {
      if (failing) throw Error("Database unavailable");
      const key = uid + "/" + gameId,
        prior = snapshots.get(key);
      if (prior?.sha256 === sha256) return prior;
      const next = {
        archive,
        sha256,
        version,
        bytes: archive.length,
        updatedAt: Date.now(),
      };
      snapshots.set(key, next);
      return next;
    },
    async loadSave(uid, gameId) {
      return snapshots.get(uid + "/" + gameId) || null;
    },
    fail() {
      failing = true;
    },
  };
}

test("save round trip excludes symlinks, preserves bytes, and deduplicates unchanged snapshots", async () => {
  const db = memoryDB(),
    s = new Saves(db),
    dir = await mkdtemp(path.join(os.tmpdir(), "wiiuu-save-"));
  try {
    const from = path.join(dir, "from"),
      to = path.join(dir, "to");
    await mkdir(path.join(from, "bis/user/save"), { recursive: true });
    await writeFile(
      path.join(from, "bis/user/save/data"),
      "real saved progress",
    );
    await symlink("/etc/passwd", path.join(from, "bis/user/save/link"));
    await mkdir(path.join(from, "system"), { recursive: true });
    await writeFile(path.join(from, "system/Profiles.json"), '{"Profiles":[]}');
    await writeFile(
      path.join(from, "system/prod.keys"),
      "must never be synchronized",
    );
    const first = await s.upload("u", "g", from),
      second = await s.upload("u", "g", from);
    assert.equal(first.sha256, second.sha256);
    assert.equal(first.version, second.version);
    await s.restore("u", "g", to);
    assert.equal(
      await readFile(path.join(to, "bis/user/save/data"), "utf8"),
      "real saved progress",
    );
    await assert.rejects(readFile(path.join(to, "bis/user/save/link")));
    assert.equal(
      await readFile(path.join(to, "system/Profiles.json"), "utf8"),
      '{"Profiles":[]}',
    );
    await assert.rejects(readFile(path.join(to, "system/prod.keys")));
    await writeFile(path.join(from, "bis/user/save/data"), "new progress");
    db.fail();
    await assert.rejects(s.upload("u", "g", from));
    assert.equal((await db.loadSave("u", "g")).version, first.version);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("archive entry validation rejects traversal, links, device nodes and other roots", () => {
  for (const entry of [
    { path: "../bis/user/a", type: "File" },
    { path: "/bis/user/a", type: "File" },
    { path: "bis/user/a", type: "SymbolicLink" },
    { path: "bis/user/a", type: "Link" },
    { path: "bis/system/keys", type: "File" },
    { path: "bis/user/../system/a", type: "File" },
  ])
    assert.equal(safeEntry(entry), false);
  assert.equal(safeEntry({ path: "bis/user/save/data", type: "File" }), true);
});
