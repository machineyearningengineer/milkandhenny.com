// Nitro serves static files before the application response policy runs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const port = 39425;
const server = spawn(process.execPath, [".output/server/index.mjs"], {
  env: { HOST: "127.0.0.1", PORT: String(port), NODE_ENV: "production" },
  stdio: "inherit",
});
const get = (path) =>
  fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { Origin: "https://webmail.example" },
    signal: AbortSignal.timeout(3000),
  });

try {
  for (let i = 0; i < 60; i++) {
    assert.equal(server.exitCode, null, "Built server exited during startup");
    if (await get("/favicon.ico").catch(() => null)) break;
    await delay(250);
  }
  for (const [path, type, shared] of [
    ["/media/email/shiny-shokoto/ring.jpg", "image/jpeg", true],
    ["/fonts/geist-mono-latin-v6.woff2", "font/woff2", true],
    ["/media/events/after-school-club-2026-09-01/walking-poster.jpg", "image/jpeg", false],
  ]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("content-type")?.split(";")[0], type, path);
    assert.equal(
      response.headers.get("cross-origin-resource-policy"),
      shared ? "cross-origin" : "same-site",
      path,
    );
    assert.equal(response.headers.get("access-control-allow-origin"), shared ? "*" : null, path);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
    assert.match(response.headers.get("cache-control") ?? "", /public/, path);
    await response.body.cancel();
  }
} finally {
  server.kill();
}
