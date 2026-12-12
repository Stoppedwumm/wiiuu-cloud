import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import helmet from "helmet";
import { securityOptions } from "../server/security.js";

test("OAuth helpers and popup communication work without opening arbitrary script origins", async () => {
  const app = express();
  app.use(helmet(securityOptions));
  app.get("/", (_req, res) => res.send("ok"));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(
      response.headers.get("cross-origin-opener-policy"),
      "same-origin-allow-popups",
    );
    const csp = response.headers.get("content-security-policy");
    const script = csp.split(";").find((d) => d.startsWith("script-src "));
    assert.ok(script.includes("'self'"));
    assert.ok(script.includes("https://apis.google.com"));
    assert.ok(!script.includes("'unsafe-inline'"));
    assert.ok(!script.includes("'unsafe-eval'"));
    assert.ok(!script.split(" ").includes("*"));
    assert.ok(csp.includes("frame-src https://*.firebaseapp.com"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
