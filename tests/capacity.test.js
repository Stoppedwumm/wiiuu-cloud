import { test } from "node:test";
import assert from "node:assert/strict";
import { capacity } from "../server/capacity.js";
const policy = {
  cpu: 16,
  ramMiB: 32768,
  headroom: 0.125,
  maxSessions: 8,
  accepting: true,
};
const sample = {
  cpuTotal: 16,
  cpuUsed: 2,
  ramTotalMiB: 32768,
  ramUsedMiB: 2048,
};
const profile = { cpu: 4, ramMiB: 6144 };
test("idle host reports CPU-bound capacity", () =>
  assert.equal(capacity(policy, sample, [], profile).available, 3));
test("unused reserved cores are not oversold", () => {
  const s = [
    { profile, usage: { cpu: 1, ramMiB: 2048 } },
    { profile, usage: { cpu: 1, ramMiB: 2048 } },
  ];
  assert.equal(capacity(policy, sample, s, profile).available, 1);
});
test("external load consumes budget and actual use above reservation is respected", () => {
  const s = [{ profile, usage: { cpu: 5, ramMiB: 7000 } }];
  assert.equal(
    capacity(policy, { ...sample, cpuUsed: 12 }, s, profile).available,
    0,
  );
});
test("memory, max session count, and maintenance mode each block admission", () => {
  assert.equal(
    capacity(policy, { ...sample, ramUsedMiB: 30000 }, [], profile).available,
    0,
  );
  assert.equal(
    capacity({ ...policy, maxSessions: 1 }, sample, [{ profile }], profile)
      .available,
    0,
  );
  assert.equal(
    capacity({ ...policy, accepting: false }, sample, [], profile).available,
    0,
  );
});
test("physical host caps a larger configured budget and game profiles affect capacity", () => {
  assert.equal(
    capacity({ ...policy, cpu: 128 }, sample, [], { ...profile, cpu: 8 })
      .available,
    1,
  );
});
