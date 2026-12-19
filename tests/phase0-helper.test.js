import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createMemoryStore } from "../helper/lib/credential-store.js";
import { createHelperServer } from "../helper/server.js";

function request({ port, hostHeader, urlPath, method = "GET", headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: urlPath,
      method,
      headers: { Host: hostHeader, ...headers },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    if (body) req.end(body);
    else req.end();
  });
}

async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), "frogvoice-helper-"));
}

test("helper binds only to loopback and hides credentials", async () => {
  const dataDir = await tempDir();
  const store = createMemoryStore();
  const helper = await createHelperServer({
    port: 0,
    dataDir,
    store,
    openBrowser() {},
    tts: { async listVoices() { return []; }, async speak() { throw new Error("tts"); }, async stop() {} },
  });
  try {
    assert.equal(helper.address, "127.0.0.1");
    const host = `127.0.0.1:${helper.port}`;
    const health = await request({ port: helper.port, hostHeader: host, urlPath: "/health" });
    const prompt = await request({ port: helper.port, hostHeader: host, urlPath: "/default-prompt.txt" });
    assert.equal(prompt.status, 200);
    assert.equal(prompt.body, await fs.readFile(new URL("../default-prompt.txt", import.meta.url), "utf8"));
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).bind, "127.0.0.1");
    const foreign = await request({ port: helper.port, hostHeader: "evil.example", urlPath: "/health" });
    assert.equal(foreign.status, 403);

    const page = await request({ port: helper.port, hostHeader: host, urlPath: "/connect-chatgpt.html" });
    assert.equal(page.status, 200);
    const cookie = page.headers["set-cookie"][0];
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    const session = cookie.split(";")[0];

    await store.save({
      version: 1,
      activeProfileId: "p1",
      profiles: [{
        profileId: "p1",
        clientId: "SECRET_CLIENT",
        subject: "user",
        email: "user@example.com",
        accessToken: "SECRET_ACCESS",
        refreshToken: "SECRET_REFRESH",
        idToken: "SECRET_ID",
        scopes: "chatgpt.tokens.use.direct",
        planUsageGranted: true,
        expiresAt: Date.now() + 60_000,
      }],
    });
    const denied = await request({
      port: helper.port,
      hostHeader: host,
      urlPath: "/api/status",
      headers: { "X-Ethos-Request": "1" },
    });
    assert.equal(denied.status, 401);
    const status = await request({
      port: helper.port,
      hostHeader: host,
      urlPath: "/api/status",
      headers: { "X-Ethos-Request": "1", Cookie: session },
    });
    assert.equal(status.status, 200);
    const parsed = JSON.parse(status.body);
    assert.equal(parsed.signedIn, true);
    assert.equal(status.body.includes("SECRET_"), false);

    const paired = await request({
      port: helper.port,
      hostHeader: host,
      urlPath: "/api/status",
      headers: {
        Origin: `http://${host}`,
        "X-Ethos-Request": "1",
        Authorization: `Bearer ${helper.pairingToken}`,
      },
    });
    assert.equal(paired.status, 200);
    const wrongToken = await request({
      port: helper.port,
      hostHeader: host,
      urlPath: "/api/status",
      headers: {
        Origin: `http://${host}`,
        "X-Ethos-Request": "1",
        Authorization: "Bearer wrong-token",
      },
    });
    assert.equal(wrongToken.status, 401);
  } finally {
    await helper.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("local tab endpoint separates the panel, extension and normal web pages", async () => {
  const dataDir = await tempDir();
  const helper = await createHelperServer({ port: 0, dataDir, store: createMemoryStore(), tts: { async stop() {} } });
  try {
    const post = async (path, headers, body) => {
      const res = await request({port: helper.port, hostHeader: "127.0.0.1:" + helper.port, urlPath:"/api/tab/"+path,
        headers, method:"POST", body:JSON.stringify(body)});
      return {status:res.status, ...JSON.parse(res.body)};
    };
    const panel = {"X-Ethos-Request":"1", Authorization:"Bearer "+helper.pairingToken};
    const ext = {"X-Frog-Tab":"1",Origin:"chrome-extension://"+"a".repeat(32)};
    assert.equal((await post("control",ext,{start:true})).status,401);
    const {code,owner} = await post("control",panel,{start:true});
    assert.ok(code && owner);
    const pair = {action:"pair",code};
    assert.equal((await post("exchange",{...ext,Origin:"https://chatgpt.com"},pair)).status,403);
    const {tab} = await post("exchange",ext,pair);
    assert.ok(tab);
    const turn = {owner,id:"1",question:"Test"};
    await post("control",panel,turn);
    assert.equal((await post("exchange",ext,{tab,action:"poll"})).question,"Test");
    await post("exchange",ext,{tab,action:"reply",id:"1",text:"Done"});
    assert.equal((await post("control",panel,turn)).text,"Done");
  } finally {
    await helper.close();
    await fs.rm(dataDir,{recursive:true,force:true});
  }
});
