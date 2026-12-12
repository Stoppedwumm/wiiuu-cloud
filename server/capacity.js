// CPU is in cores, RAM in MiB. Never sell the unused part of a reservation.
export function capacity(policy, sample, sessions, requested) {
  const reservedCpu = sessions.reduce((n, s) => n + s.profile.cpu, 0);
  const reservedRam = sessions.reduce((n, s) => n + s.profile.ramMiB, 0);
  const liveCpu = sessions.reduce((n, s) => n + (s.usage?.cpu || 0), 0);
  const liveRam = sessions.reduce((n, s) => n + (s.usage?.ramMiB || 0), 0);
  const externalCpu = Math.max(0, sample.cpuUsed - liveCpu);
  const externalRam = Math.max(0, sample.ramUsedMiB - liveRam);
  const freeCpu = Math.max(
    0,
    Math.min(policy.cpu, sample.cpuTotal) * (1 - policy.headroom) -
      externalCpu -
      Math.max(reservedCpu, liveCpu),
  );
  const freeRam = Math.max(
    0,
    Math.min(policy.ramMiB, sample.ramTotalMiB) * (1 - policy.headroom) -
      externalRam -
      Math.max(reservedRam, liveRam),
  );
  const available = Math.max(
    0,
    Math.min(
      policy.maxSessions - sessions.length,
      Math.floor(freeCpu / requested.cpu),
      Math.floor(freeRam / requested.ramMiB),
    ),
  );
  return {
    available: policy.accepting ? available : 0,
    freeCpu,
    freeRamMiB: freeRam,
    reservedCpu,
    reservedRamMiB: reservedRam,
    liveCpu,
    liveRamMiB: liveRam,
  };
}
export function cpuDelta(now, before) {
  const total = now.reduce(
    (n, c) => n + Object.values(c.times).reduce((a, b) => a + b, 0),
    0,
  );
  const idle = now.reduce((n, c) => n + c.times.idle, 0);
  if (!before) return { total, idle, used: 0 };
  return {
    total,
    idle,
    used: Math.max(
      0,
      (1 - (idle - before.idle) / Math.max(1, total - before.total)) *
        now.length,
    ),
  };
}
