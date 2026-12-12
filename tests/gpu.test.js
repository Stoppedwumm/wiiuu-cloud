import { test } from "node:test";
import assert from "node:assert/strict";
import { gpuConfig, validateGpuRuntime } from "../server/gpu.js";

test("existing DRI settings retain the selected device and numeric supplementary group", () => {
  const c = gpuConfig({ GPU_DEVICE: "/dev/dri/renderD129", GPU_GID: "107" });
  assert.equal(c.backend, "dri");
  assert.deepEqual(c.hostConfig.Devices, [
    {
      PathOnHost: "/dev/dri/renderD129",
      PathInContainer: "/dev/dri/renderD128",
      CgroupPermissions: "rwm",
    },
  ]);
  assert.deepEqual(c.hostConfig.GroupAdd, ["107"]);
  assert.equal(c.hostConfig.Runtime, undefined);
});
test("NVIDIA requests exactly the configured GPU and never mounts the hybrid AMD device", () => {
  const device = "GPU-12345678-1234-1234-abcd-123456789abc";
  const c = gpuConfig({
    GPU_BACKEND: "nvidia",
    NVIDIA_GPU_ID: device,
    GPU_DEVICE: "/dev/dri/renderD128",
    GPU_GID: "107",
  });
  assert.deepEqual(c.hostConfig.DeviceRequests, [
    { Driver: "nvidia", DeviceIDs: [device], Capabilities: [["gpu"]] },
  ]);
  assert.equal(c.hostConfig.Runtime, "nvidia");
  assert.deepEqual(c.hostConfig.Devices, []);
  assert.deepEqual(c.hostConfig.GroupAdd, []);
  assert.ok(c.env.includes(`NVIDIA_VISIBLE_DEVICES=${device}`));
  assert.ok(
    c.env.includes(
      "NVIDIA_DRIVER_CAPABILITIES=compute,utility,graphics,display",
    ),
  );
  assert.ok(c.env.includes("__VK_LAYER_NV_optimus=NVIDIA_only"));
});
test("NVIDIA defaults to one GPU and rejects all-GPU or multiple-GPU requests", () => {
  assert.deepEqual(
    gpuConfig({ GPU_BACKEND: "nvidia" }).hostConfig.DeviceRequests[0].DeviceIDs,
    ["0"],
  );
  for (const value of ["all", "0,1", "GPU-invalid", "../0"])
    assert.throws(() =>
      gpuConfig({ GPU_BACKEND: "nvidia", NVIDIA_GPU_ID: value }),
    );
});
test("invalid backend, render path and group fail before container creation", () => {
  assert.throws(() => gpuConfig({ GPU_BACKEND: "unknown" }));
  assert.throws(() => gpuConfig({ GPU_DEVICE: "/dev/mem" }));
  assert.throws(() =>
    gpuConfig({ GPU_DEVICE: "/dev/dri/renderD128", GPU_GID: "root" }),
  );
});
test("disabled GPU mode ignores stale device settings and needs no GPU runtime", async () => {
  const c = gpuConfig({
    GPU_BACKEND: "none",
    GPU_DEVICE: "/dev/dri/renderD128",
    GPU_GID: "107",
  });
  assert.deepEqual(c.hostConfig, { Devices: [], GroupAdd: [] });
  await validateGpuRuntime(
    { info: () => assert.fail("Must not contact Docker info") },
    c,
  );
});
test("NVIDIA admission preflight reports missing runtime and accepts a registered runtime", async () => {
  const c = gpuConfig({ GPU_BACKEND: "nvidia" });
  await assert.rejects(
    validateGpuRuntime({ info: async () => ({ Runtimes: { runc: {} } }) }, c),
    /not registered/,
  );
  await validateGpuRuntime(
    { info: async () => ({ Runtimes: { runc: {}, nvidia: {} } }) },
    c,
  );
});
