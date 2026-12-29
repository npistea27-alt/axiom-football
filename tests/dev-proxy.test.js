import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOST = "127.0.0.1";
const PORT = 18100 + Math.floor(Math.random() * 800);

function request(path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port: PORT, path, method: "GET", timeout: 5000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout de red")));
    req.on("error", reject);
    req.end();
  });
}

async function waitForServer() {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const res = await request("/");
      if (res.status === 200) return;
    } catch {
      // El servidor todavía no acepta conexiones.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("dev-proxy no respondió a tiempo");
}

test("dev-proxy rechaza URIs malformadas sin caerse", { timeout: 25000 }, async (t) => {
  const child = spawn(process.execPath, ["dev-proxy.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.resume();
  child.stderr.resume();
  t.after(() => child.kill("SIGTERM"));

  await waitForServer();

  const malformed = await request("/%E0%A4%A");
  assert.equal(malformed.status, 400);
  assert.match(malformed.body, /Bad Request/);

  const traversal = await request("/../.git/config");
  assert.equal(traversal.status, 403);

  const root = await request("/");
  assert.equal(root.status, 200);
  assert.match(root.body, /AXIOM/);

  assert.equal(child.exitCode, null, "el proceso debe seguir vivo tras la URI inválida");
});
