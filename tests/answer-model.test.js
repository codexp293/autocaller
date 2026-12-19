import test from "node:test";
import assert from "node:assert/strict";
import { chooseAnswerModel } from "../app/modules/assistant-client.js";

test("answers use the latest fast everyday model, not the most capable one", () => {
  const slug = chooseAnswerModel([
    { slug: "gpt-6.2-astra", description: "Our most capable model for complex coding and professional work." },
    { slug: "gpt-6.2-sol", description: "Fast, go-to model for coding and everyday work." },
    { slug: "gpt-6.1-sol", description: "Previous generation model for coding and everyday work." },
    { slug: "gpt-6-luna", description: "Fast and affordable model for easier tasks." },
  ]);
  assert.equal(slug, "gpt-6.2-sol");
});

test("a plan without the everyday line uses the newest fast model", () => {
  const slug = chooseAnswerModel([
    { slug: "gpt-6.2-astra", description: "Our most capable model." },
    { slug: "gpt-6-luna", description: "Fast and affordable model for easier tasks." },
    { slug: "gpt-5.6-luna", description: "Legacy fast model for simpler tasks." },
  ]);
  assert.equal(slug, "gpt-6-luna");
});

test("an empty catalog selects nothing", () => {
  assert.equal(chooseAnswerModel([]), "");
});

import { createAssistantClient } from "../app/modules/assistant-client.js";
import { createAccountService } from "../helper/lib/account-service.js";

for (const answerMode of [undefined, "auto", "chat", "api"]) {
  test(`spoken answer request in ${answerMode || "default"} mode`, async () => {
    const automatic = !answerMode || answerMode === "auto";
    const client = createAssistantClient({ answerMode, async fetchImpl(url, options) {
      if (url.endsWith("/models")) {
        assert.ok(automatic);
        return Response.json({ models: [{ slug: "gpt-6.2-sol" }] });
      }
      const body = JSON.parse(options.body);
      assert.equal(body.model, automatic ? "gpt-6.2-sol" : "chat-latest");
      assert.equal(body.reasoningEffort, automatic ? "low" : undefined);
      assert.equal(body.useApiKey, answerMode === "api" ? true : undefined);
      return new Response('data: {"type":"delta","text":"Hello"}\n\n');
    } });
    assert.equal(await client.streamAnswer({ messages: "Hi", instructions: "Speak", onDelta() {} }), "Hello");
  });
}

test("a rejected plan chat request never retries with another model or a paid key", async () => {
  let calls = 0;
  const client = createAssistantClient({ answerMode: "chat", async fetchImpl() {
    calls++;
    return new Response('data: {"type":"failed","code":"model_not_found"}\n\n');
  } });
  await assert.rejects(client.streamAnswer({ messages: "Hi", instructions: "Speak" }), /cannot use chat-latest/);
  assert.equal(calls, 1);
});

test("paid chat mode requires a dedicated key and sends it only to Responses", async () => {
  const original = process.env.FROGVOICE_OPENAI_API_KEY;
  try {
    delete process.env.FROGVOICE_OPENAI_API_KEY;
    const service = createAccountService({ async fetchImpl(url, options) {
      assert.equal(url, "https://api.openai.com/v1/responses");
      assert.equal(options.headers.Authorization, "Bearer test-key");
      assert.equal(JSON.parse(options.body).model, "chat-latest");
      return new Response('data: {"type":"response.completed","response":{}}\n\n', {headers: {"Content-Type":"text/event-stream"}});
    } });
    const request = { model: "chat-latest", useApiKey: true, input: "Hi", onEvent() {} };
    await assert.rejects(service.streamResponse(request), /FROGVOICE_OPENAI_API_KEY/);
    process.env.FROGVOICE_OPENAI_API_KEY = "test-key";
    assert.equal((await service.streamResponse(request)).completed, true);
  } finally {
    if (original === undefined) delete process.env.FROGVOICE_OPENAI_API_KEY;
    else process.env.FROGVOICE_OPENAI_API_KEY = original;
  }
});
