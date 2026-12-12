// Compose has one origin-facing proxy (cloudflared). Standalone Node defaults
// to direct connections; deployments may explicitly trust named proxy subnets.
export function trustProxy(value = process.env.TRUST_PROXY ?? "0") {
  const setting = String(value).trim();
  if (setting === "false" || setting === "0") return false;
  if (/^\d+$/.test(setting)) {
    const hops = Number(setting);
    if (hops >= 1 && hops <= 10) return hops;
    throw new Error("TRUST_PROXY hop count must be between 0 and 10");
  }
  if (!setting || setting === "true")
    throw new Error(
      "Set TRUST_PROXY to a hop count or explicit proxy IP/subnet list, not true",
    );
  return setting.split(",").map((part) => part.trim());
}
