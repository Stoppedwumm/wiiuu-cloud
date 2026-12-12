import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { createShutdown } from "../server/lifecycle.js";

async function fixture(t, options = {}) {
  const events = [];
  const server = createServer((_req, res) => res.end("ok"));
  const wss = new WebSocketServer({ server });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });
  const sessions = {
    ready: true,
    closing: false,
    busy: new Set(),
    list: async () => [{ id: "one" }, { id: "two" }],
    stop: async (id) => {
      events.push(`save:${id}`);
    },
  };
  const db = {
    close: async () => {
      events.push("db-close");
    },
  };
  const shutdown = createShutdown({
    server,
    wss,
    sessions,
    db,
    stopBackground: () => {
      events.push("stop-background");
    },
    exit: (code) => {
      events.push(`exit:${code}`);
    },
    logger: {
      error: (...args) => {
        events.push(args.join(" "));
      },
    },
    ...options,
  });
  return { server, wss, sessions, db, shutdown, events };
}

test("shutdown rejects admission, drains operations, saves sessions and closes DB exactly once", async (t) => {
  let finishBoot;
  const f = await fixture(t, {
    drain: () =>
      new Promise((resolve) => {
        finishBoot = resolve;
      }),
  });
  const ws = new WebSocket(`ws://127.0.0.1:${f.server.address().port}`);
  await once(ws, "open");
  const wsClosed = once(ws, "close");
  const first = f.shutdown();
  assert.equal(f.shutdown(), first);
  assert.equal(f.sessions.ready, false);
  assert.equal(f.sessions.closing, true);
  assert.deepEqual(f.events, ["stop-background"]);
  f.sessions.busy.add("starting");
  finishBoot();
  setTimeout(() => {
    f.sessions.busy.clear();
  }, 40);
  await first;
  await wsClosed;
  assert.deepEqual(f.events, [
    "stop-background",
    "save:one",
    "save:two",
    "db-close",
    "exit:0",
  ]);
});

test("shutdown is bounded when cleanup hangs and does not close the DB underneath active work", async (t) => {
  const f = await fixture(t, { timeoutMs: 80 });
  f.sessions.busy.add("stuck-operation");
  await f.shutdown();
  assert.equal(f.sessions.busy.has("stuck-operation"), true);
  assert.equal(f.events.includes("db-close"), false);
  assert.equal(f.events.at(-1), "exit:1");
  assert.ok(f.events.some((event) => event.includes("deadline exceeded")));
});

test("failed save cleanup is reported without releasing retained session state", async (t) => {
  const f = await fixture(t);
  f.sessions.stop = async (id) => {
    if (id === "one") throw new Error("save sync failed");
    f.events.push(`save:${id}`);
  };
  await f.shutdown();
  assert.ok(f.events.some((event) => event.includes("save sync failed")));
  assert.equal(f.events.at(-1), "exit:1");
  assert.equal(f.events.filter((event) => event === "db-close").length, 1);
});
