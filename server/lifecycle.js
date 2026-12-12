import { setTimeout as delay } from "node:timers/promises";

// A failed/expired shutdown leaves session records, local saves and account
// locks intact. Startup reconciliation retries them before admitting players.
export function createShutdown({
  server,
  wss,
  sessions,
  db,
  stopBackground,
  drain = async () => {},
  timeoutMs = 60000,
  exit = (code) => process.exit(code),
  logger = console,
}) {
  let pending;
  return () => {
    if (pending) return pending;
    sessions.closing = true;
    sessions.ready = false;
    stopBackground();
    const closed = new Promise((resolve) => server.close(resolve));
    for (const ws of wss.clients) ws.close(1001, "Host shutting down");
    const forceConnections = () => {
      server.closeAllConnections();
      for (const ws of wss.clients) ws.terminate();
    };
    const connectionTimer = setTimeout(forceConnections, 1000);
    const controller = new AbortController();
    let deadline;
    const expired = new Promise((_, reject) => {
      deadline = setTimeout(() => {
        controller.abort();
        reject(
          new Error(
            "Shutdown deadline exceeded; sessions retained for recovery",
          ),
        );
      }, timeoutMs);
    });
    const cleanup = async () => {
      await drain();
      while (sessions.busy.size)
        await delay(25, undefined, { signal: controller.signal });
      const results = await Promise.allSettled(
        (await sessions.list()).map((s) => sessions.stop(s.id)),
      );
      for (const result of results)
        if (result.status === "rejected")
          logger.error(
            "Shutdown retained session for recovery",
            result.reason.message,
          );
      await closed;
      await db.close();
      return results.some((result) => result.status === "rejected") ? 1 : 0;
    };
    pending = Promise.race([cleanup(), expired])
      .then(
        (code) => exit(code),
        (error) => {
          logger.error("API shutdown failed", error.message);
          exit(1);
        },
      )
      .finally(() => {
        clearTimeout(deadline);
        clearTimeout(connectionTimer);
        forceConnections();
      });
    return pending;
  };
}
