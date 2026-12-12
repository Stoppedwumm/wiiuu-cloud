import "dotenv/config";
import express from "express";
import helmet from "helmet";
import { securityOptions } from "./security.js";
import { trustProxy } from "./proxy.js";
import { rateLimit } from "express-rate-limit";
import { WebSocketServer, WebSocket } from "ws";
import { createServer } from "node:http";
import path from "node:path";
import { authenticate, admin, identity } from "./firebase.js";
import { Sessions } from "./sessions.js";
import { Store } from "./store.js";
import { Catalog } from "./catalog.js";
import { createShutdown } from "./lifecycle.js";
import {
  game,
  hostPolicy,
  id,
  userSettings,
  HttpError,
  input,
} from "./schema.js";
import { capacity } from "./capacity.js";
import { workerURL } from "./runtime.js";
const db = new Store();
const app = express(),
  server = createServer(app),
  sessions = new Sessions(db),
  catalog = new Catalog(db);
app.use((_req, res, next) => {
  if (sessions.closing) {
    res.set("Connection", "close");
    return res.status(503).json({ error: "Host is shutting down" });
  }
  next();
});
app.set("trust proxy", trustProxy());
app.disable("x-powered-by");
app.use(helmet(securityOptions));
app.use(express.json({ limit: "64kb" }));
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.use(
  "/api",
  rateLimit({
    windowMs: 60000,
    limit: 300,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  }),
);
app.get("/api/config", (_req, res) =>
  res.json({
    apiKey: process.env.FIREBASE_API_KEY,
    authDomain: process.env.FIREBASE_AUTH_DOMAIN,
    projectId: process.env.GOOGLE_CLOUD_PROJECT,
  }),
);
app.get("/api/health", (_req, res) =>
  res.status(sessions.ready ? 200 : 503).json({ ready: sessions.ready }),
);
app.use("/api", authenticate);
app.get("/api/me", async (req, res) => {
  res.json({
    uid: req.user.uid,
    email: req.user.email,
    admin: req.user.admin === true,
    settings: userSettings.parse(
      (await db.read(`users/${req.user.uid}`))?.settings || {},
    ),
    session: sessions.public(await sessions.own(req.user.uid)),
  });
});
app.put("/api/settings", async (req, res) => {
  const settings = userSettings.parse(req.body);
  await db.write(`users/${req.user.uid}`, { settings });
  res.json(settings);
});
app.get("/api/games", async (_req, res) => {
  const [snapshot, h] = await Promise.all([
    catalog.available(),
    sessions.state(),
  ]);
  res.json(
    snapshot.map((d) => {
      const g = d.data;
      return {
        id: d.id,
        title: g.title,
        description: g.description,
        accent: g.accent,
        capacity: capacity(h.policy, h.sample, Object.values(h.sessions), {
          ...h.policy.defaults,
          ...g.overrides,
        }).available,
      };
    }),
  );
});
app.post(
  "/api/sessions",
  rateLimit({ windowMs: 60000, limit: 10 }),
  async (req, res) => {
    const gameId = id.parse(req.body.gameId);
    if (!(await catalog.available()).some((g) => g.id === gameId))
      throw new HttpError(404, "Game unavailable");
    res.status(201).json(await sessions.start(req.user.uid, gameId));
  },
);
app.delete("/api/sessions/current", async (req, res) => {
  const s = await sessions.own(req.user.uid);
  if (s) await sessions.stop(s.id);
  res.json({ ok: true });
});
app.get("/api/saves", async (req, res) => {
  res.json(await db.listSaves(req.user.uid));
});
app.use("/api/admin", admin);
app.get("/api/admin/host", async (_req, res) => {
  const h = await sessions.state();
  res.json({
    policy: h.policy,
    sample: h.sample,
    capacity: capacity(
      h.policy,
      h.sample,
      Object.values(h.sessions),
      h.policy.defaults,
    ),
    sessions: Object.values(h.sessions).map((s) => ({
      ...sessions.public(s),
      uid: s.uid,
      profile: s.profile,
    })),
  });
});
app.put("/api/admin/policy", async (req, res) => {
  const policy = hostPolicy.parse(req.body);
  await db.patch(sessions.key, { policy });
  res.json(policy);
});
app.get("/api/admin/games", async (_req, res) => {
  await catalog.sync();
  const docs = await db.list("games");
  res.json(docs.map((d) => ({ id: d.id, ...d.data })));
});
app.put("/api/admin/games/:id", async (req, res) => {
  const key = id.parse(req.params.id),
    data = game.parse(req.body);
  await db.write(`games/${key}`, data);
  res.json({ id: key, ...data });
});
app.delete("/api/admin/sessions/:id", async (req, res) => {
  await sessions.stop(id.parse(req.params.id));
  res.json({ ok: true });
});
app.use("/api", (_req, res) =>
  res.status(404).json({ error: "Unknown API route" }),
);
app.use(express.static(path.resolve("dist")));
app.get("/{*path}", (_req, res) =>
  res.sendFile(path.resolve("dist/index.html")),
);
app.use((err, _req, res, _next) => {
  console.error(
    err.status ? "Request rejected:" : "Request failed:",
    err.message,
  );
  res.status(err.status || (err.name === "ZodError" ? 400 : 500)).json({
    error:
      err.status || err.name === "ZodError"
        ? err.message
        : "Operation failed; check server logs",
  });
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 16384 });
server.on("upgrade", (req, socket, head) => {
  // Never put Firebase credentials in URLs. Authenticate in first websocket frame.
  if (
    req.url !== "/api/play" ||
    req.headers.origin !== process.env.PUBLIC_ORIGIN ||
    !sessions.ready
  ) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});
wss.on("connection", (ws) => {
  let upstream,
    s,
    sessionToken,
    validatedAt = 0,
    authed = false,
    count = 0,
    lastInput = 0,
    heartbeat = 0;
  const timer = setTimeout(
    () => ws.close(1008, "Authentication timeout"),
    10000,
  );
  ws.on("error", () => {});
  ws.on("close", () => {
    clearTimeout(timer);
    upstream?.close();
    if (s && sessions.viewers.get(s.id) === ws) sessions.viewers.delete(s.id);
  });
  ws.on("message", async (data, binary) => {
    try {
      if (binary || data.length > 8192)
        throw new HttpError(400, "Invalid control frame");
      const msg = JSON.parse(data.toString());
      if (!authed) {
        if (++count !== 1 || msg.type !== "auth")
          throw new HttpError(401, "Authentication required");
        const user = await identity(msg.token);
        sessionToken = msg.token;
        validatedAt = Date.now();
        s = await sessions.own(user.uid);
        if (!s || s.status !== "running")
          throw new HttpError(409, "No running session");
        if (ws.readyState !== WebSocket.OPEN) return;
        if (sessions.viewers.has(s.id))
          throw new HttpError(409, "Stream is already open in another tab");
        // Set synchronously after async lookups: exactly one socket wins.
        sessions.viewers.set(s.id, ws);
        authed = true;
        clearTimeout(timer);
        const expires = Math.min(user.exp * 1000 - Date.now(), 3600000);
        const expiry = setTimeout(
          () => ws.close(1008, "Reconnect to refresh your account token"),
          Math.max(1, expires),
        );
        ws.once("close", () => clearTimeout(expiry));
        upstream = new WebSocket(
          workerURL(s.id).replace("http:", "ws:") + "/play",
          {
            headers: { authorization: `Bearer ${s.secret}` },
            maxPayload: 4 * 1024 * 1024,
          },
        );
        upstream.on("error", () => ws.close(1011, "Worker connection failed"));
        upstream.on("open", () =>
          ws.send(
            JSON.stringify({
              type: "ready",
              codec: 'video/mp4; codecs="avc1.42C02A, mp4a.40.2"',
            }),
          ),
        );
        upstream.on("message", (chunk, isBinary) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (ws.bufferedAmount > 4 * 1024 * 1024) {
            ws.close(1013, "Connection is too slow. Reconnect to resume.");
            return;
          }
          ws.send(chunk, { binary: isBinary });
        });
        upstream.on("close", () => ws.close(1000, "Stream ended"));
        return;
      }
      if (msg.type === "ping") {
        if (Date.now() - validatedAt > 60000) {
          validatedAt = Date.now();
          await identity(sessionToken);
        }
        if (Date.now() - heartbeat > 10000) {
          heartbeat = Date.now();
          await sessions.update(s.id, { lastSeen: heartbeat });
        }
        return;
      }
      if (msg.type === "input" && Date.now() - lastInput >= 12) {
        lastInput = Date.now();
        const packet = input.parse(msg.state);
        if (upstream?.readyState === WebSocket.OPEN)
          upstream.send(JSON.stringify({ type: "input", state: packet }));
      }
    } catch (e) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "error",
            message: e.status ? e.message : "Stream error",
          }),
        );
        ws.close(1008, "Stream rejected");
      }
    }
  });
});
if (
  !process.env.PUBLIC_ORIGIN ||
  !process.env.GOOGLE_CLOUD_PROJECT ||
  !process.env.FIREBASE_API_KEY ||
  !process.env.FIREBASE_AUTH_DOMAIN
)
  throw new Error(
    "PUBLIC_ORIGIN, GOOGLE_CLOUD_PROJECT, FIREBASE_API_KEY and FIREBASE_AUTH_DOMAIN must be configured",
  );
let interval;
let sampling;
let boot;
const shutdown = createShutdown({
  server,
  wss,
  sessions,
  db,
  exit: (code) => process.exit(process.exitCode || code),
  stopBackground: () => clearInterval(interval),
  drain: async () => {
    await boot?.catch(() => {});
    await sampling;
    await catalog.pending;
  },
});
// Register before database initialization and worker recovery, too.
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
boot = (async () => {
  await db.init();
  if (sessions.closing) return;
  await catalog.sync();
  if (sessions.closing) return;
  await sessions.init();
  if (sessions.closing) return;
  interval = setInterval(() => {
    if (sampling) return;
    sampling = sessions
      .sample()
      .catch((e) => {
        console.error(
          "Telemetry failed; stale samples block admission",
          e.message,
        );
      })
      .finally(() => {
        sampling = null;
      });
  }, 5000);
  server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () =>
    console.log("WiiUU Cloud listening"),
  );
})();
boot.catch((error) => {
  process.exitCode = 1;
  console.error("API startup failed", error.message);
  shutdown();
});
