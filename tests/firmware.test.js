import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { firmwareContents } from "../server/firmware.js";
const id = "a".repeat(32),
  second = "b".repeat(32);
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "wiiuu-firmware-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = path.join(root, "input"),
    state = path.join(root, "state");
  await mkdir(input);
  return { input, state };
}
async function archive(
  directory,
  name = `${id}.nca`,
  contents = "NCA fixture",
) {
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, name), contents);
}

test("firmware version wrappers normalize extracted NCAs once without changing original files", async (t) => {
  const { input, state } = await fixture(t);
  const version = path.join(input, "Firmware 23.0.1");
  await archive(version);
  await archive(version, `${second}.cnmt.nca`, "meta fixture");
  const [first, concurrent] = await Promise.all([
    firmwareContents(input, state),
    firmwareContents(input, state),
  ]);
  assert.equal(first, concurrent);
  assert.equal(
    await readFile(path.join(first, "registered", `${id}.nca`, "00"), "utf8"),
    "NCA fixture",
  );
  assert.equal(
    await readFile(
      path.join(first, "registered", `${second}.nca`, "00"),
      "utf8",
    ),
    "meta fixture",
  );
  assert.equal(
    await readFile(path.join(version, `${id}.nca`), "utf8"),
    "NCA fixture",
  );
  assert.equal(await firmwareContents(input, state), first);
  await archive(version, `${id}.nca`, "replacement NCA fixture");
  const updated = await firmwareContents(input, state);
  assert.notEqual(updated, first);
  assert.equal(
    await readFile(path.join(first, "registered", `${id}.nca`, "00"), "utf8"),
    "NCA fixture",
    "existing workers keep their immutable firmware version",
  );
  assert.equal(
    (await readdir(path.join(state, "firmware"))).some((name) =>
      name.startsWith(".prepare-"),
    ),
    false,
  );
});

test("installed Ryujinx system/Contents and data roots mount directly", async (t) => {
  const { input, state } = await fixture(t);
  const contents = path.join(input, "bis/system/Contents");
  await archive(path.join(contents, "registered", `${id}.nca`), "00");
  assert.equal(await firmwareContents(input, state), contents);
  assert.equal(
    await firmwareContents(path.join(input, "bis/system"), state),
    contents,
  );
  assert.equal(await firmwareContents(contents, state), contents);
});

test("flat registered files are normalized to the layout required by the pinned emulator", async (t) => {
  const { input, state } = await fixture(t);
  await archive(path.join(input, "Contents/registered"));
  const result = await firmwareContents(input, state);
  assert.equal(
    await readFile(path.join(result, "registered", `${id}.nca`, "00"), "utf8"),
    "NCA fixture",
  );
});

test("empty, ZIP-only, duplicate and ambiguous firmware fail before Docker mount creation", async (t) => {
  const { input, state } = await fixture(t);
  await assert.rejects(firmwareContents(input, state), /No usable firmware/);
  await archive(input, "firmware.zip", "ZIP fixture");
  await assert.rejects(firmwareContents(input, state), /ZIP alone/);
  await archive(path.join(input, "Firmware 1"));
  await archive(path.join(input, "Firmware 2"));
  await assert.rejects(
    firmwareContents(input, state),
    /Multiple firmware folders/,
  );
  await archive(input);
  await archive(input, `${id}.cnmt.nca`);
  await assert.rejects(firmwareContents(input, state), /duplicate NCA IDs/);
});

test("empty files, symlinks and unsupported split dumps are not treated as installed firmware", async (t) => {
  const { input, state } = await fixture(t);
  await archive(input, "not-an-nca", "test");
  await symlink(path.join(input, "not-an-nca"), path.join(input, `${id}.nca`));
  await assert.rejects(firmwareContents(input, state), /No usable firmware/);
  await archive(input, `${second}.nca`, "");
  await assert.rejects(firmwareContents(input, state), /empty, missing/);
  await rm(path.join(input, `${second}.nca`));
  await archive(path.join(input, `${second}.nca`), "00");
  await archive(path.join(input, `${second}.nca`), "01");
  await assert.rejects(firmwareContents(input, state), /Multi-part/);
});
