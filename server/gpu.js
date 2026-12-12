// Build options for the session containers, not the API container. NVIDIA driver
// libraries must be injected by the host toolkit to match the running kernel.
export function gpuConfig(env = process.env) {
  const backend = env.GPU_BACKEND || "dri";
  if (!["dri", "nvidia", "none"].includes(backend)) {
    throw new Error("GPU_BACKEND must be dri, nvidia, or none");
  }
  if (backend === "none")
    return { backend, env: [], hostConfig: { Devices: [], GroupAdd: [] } };
  if (backend === "nvidia") {
    const device = env.NVIDIA_GPU_ID || "0";
    if (
      !/^(\d+|GPU-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(
        device,
      )
    ) {
      throw new Error(
        "NVIDIA_GPU_ID must identify one GPU by numeric index or full GPU UUID",
      );
    }
    return {
      backend,
      env: [
        `NVIDIA_VISIBLE_DEVICES=${device}`,
        "NVIDIA_DRIVER_CAPABILITIES=compute,utility,graphics,display",
        "__NV_PRIME_RENDER_OFFLOAD=1",
        "__GLX_VENDOR_LIBRARY_NAME=nvidia",
        "__VK_LAYER_NV_optimus=NVIDIA_only",
      ],
      hostConfig: {
        Runtime: "nvidia",
        // Let the explicitly selected NVIDIA runtime inject this GPU via
        // NVIDIA_VISIBLE_DEVICES. Engine DeviceRequests/--gpus can route to
        // the wrong CDI provider on hosts with multiple GPU providers.
        Devices: [],
        GroupAdd: [],
      },
    };
  }
  const device = env.GPU_DEVICE;
  if (device && !/^\/dev\/dri\/renderD\d+$/.test(device))
    throw new Error("GPU_DEVICE must be a /dev/dri/renderD* device");
  const group = env.GPU_GID;
  if (device && group && !/^\d+$/.test(group))
    throw new Error("GPU_GID must be a numeric group ID");
  return {
    backend,
    env: [],
    hostConfig: {
      Devices: device
        ? [
            {
              PathOnHost: device,
              PathInContainer: "/dev/dri/renderD128",
              CgroupPermissions: "rwm",
            },
          ]
        : [],
      GroupAdd: device && group ? [group] : [],
    },
  };
}

export async function validateGpuRuntime(docker, config = gpuConfig()) {
  if (config.backend !== "nvidia") return;
  const info = await docker.info();
  if (!info.Runtimes?.nvidia) {
    throw new Error(
      "NVIDIA Docker runtime is not registered. Run scripts/setup-nvidia-toolkit.sh on the host, then verify docker info before starting the API.",
    );
  }
}
