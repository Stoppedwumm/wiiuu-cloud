import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test(
  "API entrypoint makes Node the signal recipient while holding the controller lock",
  {
    skip: process.platform !== "linux",
    timeout: 10000,
  },
  async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "wiiuu-entrypoint-"));
    const env = { ...process.env, STATE_DIR: dir };
    const launch = (code) =>
      spawn("sh", ["scripts/api-entrypoint.sh", process.execPath, "-e", code], {
        env,
      });
    const child = launch(
      'process.on("SIGTERM", () => { console.log("STOPPED"); process.exit(0); }); console.log(process.pid); setInterval(() => {}, 1000);',
    );
    t.after(async () => {
      child.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    await once(child.stdout, "data");
    assert.equal(
      Number(output.trim()),
      child.pid,
      "Node must replace flock, not become its child",
    );
    const blocked = launch("process.exit(0)");
    assert.equal(
      (await once(blocked, "exit"))[0],
      1,
      "second controller must fail to acquire lock",
    );
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null]);
    assert.match(output, /STOPPED/);
    const next = launch("process.exit(0)");
    assert.equal(
      (await once(next, "exit"))[0],
      0,
      "lock must be released after shutdown",
    );
  },
);
