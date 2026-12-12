import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Catalog } from "../server/catalog.js";
import { game } from "../server/schema.js";

function store() {
  const records = new Map();
  const db = {
    records,
    list: async () =>
      [...records].map(([key, data]) => ({ id: key.slice(6), data })),
    create: async (key, data) => {
      assert.equal(records.has(key), false);
      records.set(key, data);
    },
    transaction: async (fn) => fn(db),
  };
  return db;
}

test("folder discovery publishes supported files globally, with stable IDs and clean titles", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wiiuu-catalog-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mario = "Mario Kart 8 Deluxe [0100152000022000][v0].nsp";
  for (const name of [
    mario,
    "Zelda.XCI",
    "Homebrew.nro",
    "Packed.nsz",
    "Partial.nsp.part",
    ".hidden.nsp",
  ])
    await writeFile(path.join(dir, name), "test");
  await mkdir(path.join(dir, "Directory.nsp"));
  await symlink(path.join(dir, mario), path.join(dir, "Link.nsp"));
  const db = store();
  const catalog = new Catalog(db, dir);
  await Promise.all([catalog.sync(), catalog.sync()]);
  const first = await catalog.available();
  assert.equal(first.length, 3);
  assert.equal(
    first.find(({ data }) => data.rom === mario).data.title,
    "Mario Kart 8 Deluxe",
  );
  const second = await new Catalog(db, dir).available();
  assert.deepEqual(second, first);
  // No UID is involved: every authenticated user reads this same catalog.
  assert.deepEqual(await catalog.available(), await catalog.available());
});

test("discovery preserves admin IDs, overrides and disabled games; missing files retain metadata", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wiiuu-catalog-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = store();
  const custom = game.parse({
    title: "Custom title",
    rom: "Game.nsp",
    overrides: { cpu: 8 },
  });
  const disabled = game.parse({
    title: "Disabled",
    rom: "Disabled.xci",
    enabled: false,
  });
  db.records.set("games/custom", custom);
  db.records.set("games/disabled", disabled);
  await writeFile(path.join(dir, "Game.nsp"), "test");
  await writeFile(path.join(dir, "Disabled.xci"), "test");
  assert.deepEqual(await new Catalog(db, dir).available(), [
    { id: "custom", data: custom },
  ]);
  assert.equal(db.records.size, 2);
  await rm(path.join(dir, "Game.nsp"));
  assert.deepEqual(await new Catalog(db, dir).available(), []);
  assert.deepEqual(db.records.get("games/custom"), custom);
  await writeFile(path.join(dir, "Game.nsp"), "test");
  assert.equal((await new Catalog(db, dir).available())[0].id, "custom");
});

test("failed scans can retry without publishing a partial catalog", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wiiuu-catalog-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "games");
  const db = store();
  const catalog = new Catalog(db, dir);
  await assert.rejects(catalog.available(), { code: "ENOENT" });
  await mkdir(dir);
  await writeFile(path.join(dir, "Game.nsp"), "test");
  assert.equal((await catalog.available()).length, 1);
});
