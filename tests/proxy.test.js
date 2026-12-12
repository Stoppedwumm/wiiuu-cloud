import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { trustProxy } from "../server/proxy.js";

test("proxy configuration supports explicit hops/subnets and rejects unconditional trust", () => {
  assert.equal(trustProxy("0"), false);
  assert.equal(trustProxy("false"), false);
  assert.equal(trustProxy("1"), 1);
  assert.equal(trustProxy("2"), 2);
  assert.deepEqual(trustProxy("loopback, 172.20.0.0/16"), [
    "loopback",
    "172.20.0.0/16",
  ]);
  for (const setting of ["true", "", "11"])
    assert.throws(() => trustProxy(setting), /TRUST_PROXY/);
});

test("Cloudflare forwarding separates client budgets and ignores spoofed leftmost addresses", async () => {
  const app = express();
  app.set("trust proxy", trustProxy("1"));
  app.use(rateLimit({ windowMs: 60000, limit: 1 }));
  app.get("/", (req, res) => res.json({ ip: req.ip }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const request = (forwarded) =>
    fetch(`http://127.0.0.1:${server.address().port}/`, {
      headers: { "X-Forwarded-For": forwarded },
    });
  try {
    const first = await request("198.51.100.10, 203.0.113.1");
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ip: "203.0.113.1" });
    assert.equal((await request("198.51.100.99, 203.0.113.1")).status, 429);
    assert.equal((await request("203.0.113.2")).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("direct deployments ignore forwarded headers when proxy trust is disabled", async () => {
  const app = express();
  app.set("trust proxy", trustProxy("0"));
  app.get("/", (req, res) => res.json({ ip: req.ip }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`, {
      headers: { "X-Forwarded-For": "203.0.113.1" },
    });
    assert.deepEqual(await response.json(), { ip: "127.0.0.1" });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
