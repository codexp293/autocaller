import test from "node:test";
import assert from "node:assert/strict";
import { createManualChat } from "../app/modules/manual-chat.js";

const turns = [{role:"assistant",content:"Previous."},{role:"user",content:"What next?"}];
test("manual chat separates context from the question and waits for a reviewed reply", async () => {
  const chat = createManualChat();
  const reply = chat.wait("a", "Private instructions", turns, new AbortController().signal);
  assert.equal(chat.current.question, "What next?");
  assert.match(chat.current.prompt, /Private instructions[\s\S]*Previous\.[\s\S]*What next\?/);
  chat.submit("a", " ");
  assert.ok(chat.current);
  chat.submit("a", "  Reviewed. ");
  assert.equal(await reply, "Reviewed.");
  assert.equal(chat.current, null);
});

test("stop cancels a pending turn and late replies cannot cross turns", async () => {
  const chat = createManualChat();
  const controller = new AbortController();
  const reply = chat.wait("a", "Instructions", turns, controller.signal);
  controller.abort();
  assert.equal(await reply, "");
  assert.equal(chat.current, null);
  const next = chat.wait("b", "Instructions", turns, new AbortController().signal);
  chat.submit("a", "stale");
  assert.equal(chat.current.id, "b");
  chat.submit("b", "new");
  assert.equal(await next, "new");
});

import { canSpeakPaste } from "../app/modules/manual-chat.js";
test("paste shortcut rejects blanks, the caller question and full context across Windows line endings", () => {
  const turn = { question: "Tell me more", prompt: "Private details\n\nTell me more" };
  assert.equal(canSpeakPaste(null, "Hello"), false);
  assert.equal(canSpeakPaste(turn, " "), false);
  assert.equal(canSpeakPaste(turn, " Tell me more "), false);
  assert.equal(canSpeakPaste(turn, "Private details\r\n\r\nTell me more"), false);
  assert.equal(canSpeakPaste(turn, "My current role involves..."), true);
});
