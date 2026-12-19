async function connect(event) {
  event.preventDefault();
  const status = document.querySelector("#status");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = new URL(tab.url);
    if (url.origin !== "https://chatgpt.com" || !/\/c\/[\w-]+\/?$/.test(url.pathname)) throw Error("Open an existing chat on chatgpt.com first.");
    await chrome.scripting.executeScript({target: {tabId: tab.id}, files: ["tab.js"]});
    const check = await chrome.tabs.sendMessage(tab.id, {check:true});
    if (check?.reason || event.type === "click") {
      status.textContent = check?.reason || "Ready. The message box is empty. No message was sent.";
      return;
    }
    const result = await chrome.tabs.sendMessage(tab.id, {code: document.querySelector("input").value});
    status.textContent = result?.ok ? "Paired. Keep this conversation open." : "Pairing failed. Check the code and restart pairing.";
  } catch (error) { status.textContent = error.message; }
};
document.querySelector("form").onsubmit = connect;
document.querySelector("#check").onclick = connect;
