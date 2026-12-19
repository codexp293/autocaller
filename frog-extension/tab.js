(() => {
  if (globalThis.frogTabInstalled) return;
  globalThis.frogTabInstalled = true;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const normalize = text => String(text || "").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
  function composer() {
    const box = document.querySelector("#prompt-textarea");
    if (box && box.type !== "hidden" && !box.hidden && box.getAttribute?.("aria-hidden") !== "true" &&
        (!box.getClientRects || box.getClientRects().length)) return box;
    return [...document.querySelectorAll('form [contenteditable="true"].ProseMirror, form textarea[placeholder], [contenteditable="true"][role="textbox"]')]
      .find(node => node.getClientRects().length && !node.closest('[data-message-author-role]'));
  }
  const draft = box => normalize(box.value ?? box.innerText ?? box.textContent);
  const form = box => box.closest?.('form') || box.closest?.('[data-testid="composer"], #composer-background');
  function blocked(box) {
    if (!box) return "ChatGPT message box not found. Open the conversation and let it load.";
    if (busy()) return "ChatGPT is still generating. Wait for it to finish.";
    if (draft(box)) return "There is an unsent draft in ChatGPT. Clear or send it first.";
    if (form(box)?.querySelector('[data-testid="composer-attachment"],[data-testid="file-thumbnail"]'))
      return "An attachment is pending in the ChatGPT message box. Send or remove it first.";
    return "";
  }
  const turns = role => [...document.querySelectorAll('[data-message-author-role="' + role + '"]')];
  const busy = () => document.querySelector('[data-testid="stop-button"], button[aria-label="Stop streaming"], button[aria-label="Stop generating"]');
  const exchange = data => chrome.runtime.sendMessage(data);
  let connection;
  function valid(link) {
    return connection === link && location.pathname === link.path;
  }
  function start(job, link) {
    const box = composer();
    const reason = blocked(box);
    if (reason) throw Error(reason);
    const users = turns("user");
    job.lastUser = users.at(-1);
    job.lastAnswer = turns("assistant").at(-1);
    job.started = Date.now();
    box.focus();
    const data = new DataTransfer();
    data.setData("text/plain", job.question);
    const unhandled = box.dispatchEvent(new ClipboardEvent("paste", {bubbles:true, cancelable:true, clipboardData:data}));
    if (!draft(box) && unhandled) {
      if (box.isContentEditable) document.execCommand("insertText", false, job.question);
      else {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, job.question);
        box.dispatchEvent(new Event("input", {bubbles:true}));
      }
    }
  }
  function advance(job) {
    if (Date.now() - job.started > 100000) throw Error("ChatGPT did not finish a verifiable reply within 100 seconds.");
    if (!job.sent) {
      const box = composer();
      if (!box || !draft(box)) {
        if (Date.now() - job.started < 3000) return;
        throw Error("ChatGPT did not accept the question. Check the message box.");
      }
      if (draft(box) !== normalize(job.question)) throw Error("The ChatGPT draft changed. Nothing was sent.");
      const controls = '[data-testid="send-button"],button[aria-label="Send prompt"],button[aria-label="Send message"],button#composer-submit-button:not([aria-label*="voice" i])';
      const send = form(box)?.querySelector(controls) || document.querySelector(controls);
      if (busy() || !send || send.disabled || send.getAttribute?.("aria-disabled") === "true") {
        if (Date.now() - job.started > 8000) throw Error("ChatGPT Send button unavailable. Check the draft.");
        return;
      }
      job.sent = true;
      send.click();
      return;
    }
    const user = turns("user").at(-1);
    if (!user || user === job.lastUser) {
      if (Date.now() - job.started > 18000) throw Error("Could not confirm that ChatGPT received the question.");
      return;
    }
    const content = user.querySelector?.(".whitespace-pre-wrap, .user-message-bubble") || user;
    if (normalize(content.innerText) !== normalize(job.question)) {
      if (!job.mismatch) job.mismatch = Date.now();
      if (Date.now() - job.mismatch < 2000) return;
      throw Error("A different message appeared in ChatGPT. Check the paired conversation.");
    }
    const answer = turns("assistant").at(-1);
    if (busy() || !answer || answer === job.lastAnswer ||
        !(user.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    const article = answer.closest("[data-testid^='conversation-turn-']") || answer.closest("article,section") || answer;
    if (!article.querySelector('[data-testid="copy-turn-action-button"],button[aria-label="Copy"],button[aria-label="Copy response"]')) return;
    const text = (answer.querySelector(".markdown") || answer).innerText.trim();
    if (!text) return;
    if (job.candidate === text) return text;
    job.candidate = text;
  }
  async function run(link) {
    let job;
    while (valid(link)) {
      const result = await exchange({tab: link.tab, action: "poll"});
      if (!result || !valid(link)) break;
      if (job && result.active !== job.id && result.id !== job.id) job = null;
      try {
        if (result.id) {
          job = {id: result.id, question: result.question};
          start(job, link);
        } else if (job) {
          const text = advance(job);
          if (text && valid(link)) {
            await exchange({tab:link.tab, action:"reply", id:job.id, text});
            job = null;
          }
        }
      } catch (error) {
        // Report the failed turn but keep polling: leaving the loop let the helper drop
        // the pairing after 12 s, so every later question failed until re-pairing.
        if (job && valid(link)) await exchange({tab:link.tab, action:"reply", id:job.id, text:"", reason:error.message}).catch(() => {});
        job = null;
      }
      await pause(450);
    }
  }
  chrome.runtime.onMessage.addListener((request, sender, respond) => {
    if (request.check) {
      respond({reason:blocked(composer())});
      return;
    }
    if (!request.code || !/^\d{8}$/.test(request.code)) return;
    const path = location.pathname;
    exchange({action:"pair", code:request.code}).then(result => {
      if (!result?.tab || path !== location.pathname) return respond({ok:false});
      connection = {tab:result.tab, path};
      respond({ok:true});
      run(connection).catch(() => {});
    }, () => respond({ok:false}));
    return true;
  });
})();
