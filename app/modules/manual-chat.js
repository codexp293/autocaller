export function canSpeakPaste(turn, text) {
  const normalize = value => String(value || "").trim().replace(/\s+/g, " ");
  const reply = normalize(text);
  return Boolean(turn && reply && reply !== normalize(turn.question) && reply !== normalize(turn.prompt));
}

export function createManualChat() {
  let pending;
  return {
    get current() { return pending?.view || null; },
    wait(id, instructions, messages, signal) {
      if (signal.aborted) return Promise.resolve("");
      if (pending) throw new Error("A reply is already pending.");
      const turns = messages.map(({ role, content }) =>
        (role === "user" ? "Caller: " : "Previous reply: ") + content);
      const prompt = [instructions, ...turns, "Reply to the last caller message with only the words to speak aloud."].join("\n\n");
      return new Promise(resolve => {
        const cancel = () => finish("");
        function finish(text) {
          signal.removeEventListener("abort", cancel);
          pending = null;
          resolve(text);
        }
        const question = messages.findLast(message => message.role === "user")?.content || "";
        pending = { view: { id, prompt, question }, finish };
        signal.addEventListener("abort", cancel, { once: true });
      });
    },
    submit(id, text) {
      if (!pending || pending.view.id !== id || typeof text !== "string" || !text.trim()) return;
      pending.finish(text.trim());
    },
  };
}
