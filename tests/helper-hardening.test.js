import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFileStore, createMemoryStore } from "../helper/lib/credential-store.js";
import { createHelperServer } from "../helper/server.js";

const noTts = { async listVoices() { return []; }, async speak() { throw new Error("tts"); }, async stop() {} };

async function startHelper(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "frogvoice-hardening-"));
  const helper = await createHelperServer({ port: 0, dataDir, store: createMemoryStore(), openBrowser() {}, tts: noTts });
  t.after(async () => {
    await helper.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  return helper;
}

function request(helper, urlPath, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port: helper.port,
      path: urlPath,
      method,
      headers: { Host: `127.0.0.1:${helper.port}`, ...headers },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function authHeaders(helper) {
  return {
    "Content-Type": "application/json",
    "X-Ethos-Request": "1",
    Authorization: `Bearer ${helper.pairingToken}`,
  };
}

// Sends a raw websocket upgrade and resolves with the first response line, or "closed".
function upgrade(helper, headers) {
  return new Promise((resolve) => {
    const socket = net.connect(helper.port, "127.0.0.1");
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
      if (data.includes("\r\n")) {
        socket.destroy();
        resolve(data.split("\r\n")[0]);
      }
    });
    socket.on("close", () => resolve(data ? data.split("\r\n")[0] : "closed"));
    socket.on("error", () => {});
    const lines = [
      "GET /desktop/speech HTTP/1.1",
      `Host: 127.0.0.1:${helper.port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Version: 13",
      ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    ];
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
  });
}

test("oversized bodies get a delivered 413 and a JSON null body gets 400", async (t) => {
  const helper = await startHelper(t);
  const big = await request(helper, "/api/tab/control", {
    method: "POST",
    headers: authHeaders(helper),
    body: JSON.stringify({ padding: "x".repeat(300 * 1024) }),
  });
  assert.equal(big.status, 413);
  assert.equal(JSON.parse(big.body).error.code, "payload_too_large");

  for (const body of ["null", "[]", "7"]) {
    const response = await request(helper, "/api/auth/start", { method: "POST", headers: authHeaders(helper), body });
    assert.equal(response.status, 400, body);
    assert.equal(JSON.parse(response.body).error.code, "invalid_json");
  }
});

test("a malformed session cookie is unauthorized, not a server error", async (t) => {
  const helper = await startHelper(t);
  const response = await request(helper, "/api/status", {
    headers: { "X-Ethos-Request": "1", Cookie: "ethos_session=%E0%A4%A" },
  });
  assert.equal(response.status, 401);
});

test("script requests cannot evict the connect page session", async (t) => {
  const helper = await startHelper(t);
  const page = await request(helper, "/connect-chatgpt.html");
  const session = page.headers["set-cookie"][0].split(";")[0];
  for (let index = 0; index < 30; index += 1) {
    const script = await request(helper, "/connect-chatgpt.js");
    assert.equal(script.headers["set-cookie"], undefined);
  }
  const status = await request(helper, "/api/status", { headers: { "X-Ethos-Request": "1", Cookie: session } });
  assert.equal(status.status, 200);
});

test("speech websocket requires the desktop page origin and a valid key", async (t) => {
  const helper = await startHelper(t);
  const key = "dGhlIHNhbXBsZSBub25jZQ==";
  assert.equal(await upgrade(helper, { "Sec-WebSocket-Key": key }), "closed");
  assert.equal(await upgrade(helper, { "Sec-WebSocket-Key": key, Origin: "https://evil.example" }), "closed");
  assert.equal(await upgrade(helper, { "Sec-WebSocket-Key": "short", Origin: helper.baseUrl }), "closed");
  assert.equal(await upgrade(helper, { "Sec-WebSocket-Key": key, Origin: helper.baseUrl }), "HTTP/1.1 101 Switching Protocols");
});

test("helper.close finishes while a speech socket is open", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "frogvoice-hardening-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const helper = await createHelperServer({ port: 0, dataDir, store: createMemoryStore(), openBrowser() {}, tts: noTts });
  const socket = net.connect(helper.port, "127.0.0.1");
  socket.on("error", () => {});
  await new Promise((resolve) => {
    socket.once("data", resolve);
    socket.write([
      "GET /desktop/speech HTTP/1.1",
      `Host: 127.0.0.1:${helper.port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      `Origin: ${helper.baseUrl}`,
    ].join("\r\n") + "\r\n\r\n");
  });
  await Promise.race([
    helper.close(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("close() hung")), 3000)),
  ]);
});

test("concurrent credential saves never lose the file", { skip: process.platform !== "win32" }, async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "frogvoice-store-race-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createFileStore(dataDir);
  const state = (id) => ({ version: 1, activeProfileId: id, profiles: [{ profileId: id }] });
  await store.save(state("first"));
  const saves = ["a", "b", "c"].map((id) => store.save(state(id)));
  const reads = Array.from({ length: 3 }, () => store.load());
  await Promise.all(saves);
  for (const loaded of await Promise.all(reads)) assert.equal(loaded.profiles.length, 1);
  assert.equal((await store.load()).activeProfileId, "c");
});
