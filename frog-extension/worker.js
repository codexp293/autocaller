chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.origin !== "https://chatgpt.com" || sender.frameId !== 0) return;
  fetch("http://127.0.0.1:8765/api/tab/exchange", {
    method: "POST", headers: {"Content-Type":"application/json","X-Frog-Tab":"1"},
    body: JSON.stringify(message), credentials: "omit", redirect: "error",
    signal: AbortSignal.timeout(4000)
  }).then(r => r.ok ? r.json() : null).then(respond, () => respond(null));
  return true;
});
