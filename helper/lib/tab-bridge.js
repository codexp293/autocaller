import { randomBytes, randomInt } from "node:crypto";

export function createTabBridge(now = Date.now) {
  let session;
  const secret = () => randomBytes(32).toString("hex");
  function start() {
    session = { owner: secret(), code: String(randomInt(10000000, 100000000)), attempts: 0,
      expires: now() + 120000, seen: 0, turn: null };
    return { owner: session.owner, code: session.code };
  }
  function exchange(body) {
    const s = session;
    if (!s || now() >= s.expires) return null;
    if (body.action === "pair") {
      if (s.tab || ++s.attempts > 6 || body.code !== s.code) return null;
      s.tab = secret();
      s.seen = now();
      s.expires = now() + 15000;
      return { tab: s.tab };
    }
    if (!s.tab || body.tab !== s.tab) return null;
    s.seen = now();
    const t = s.turn;
    if (body.action === "reply") {
      if (!t || !t.sent || t.id !== body.id || t.result) return null;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const reason = typeof body.reason === "string" ? body.reason.slice(0, 160) : "";
      t.result = text && text.length <= 12000 ? { text } : { error: true, reason };
    }
    if (t && !t.sent && !t.result) {
      t.sent = true;
      return { id: t.id, question: t.question };
    }
    return { active: t?.id || null };
  }
  function sync(body) {
    const s = session;
    if (!s || body.owner !== s.owner || now() >= s.expires) return null;
    if (body.stop) { session = null; return {}; }
    if (!s.tab) return { waiting: true };
    if (now() - s.seen > 12000) { session = null; return null; }
    s.expires = now() + 15000;
    if (!body.id) s.turn = null;
    else if (s.turn?.id !== body.id && typeof body.question === "string" && body.question.trim()) {
      s.turn = { id: body.id, question: body.question };
    }
    return { connected: Boolean(s.seen && now() - s.seen < 6000), id: s.turn?.id, ...s.turn?.result };
  }
  return { start, exchange, sync };
}
