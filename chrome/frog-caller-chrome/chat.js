(() => {
  if (globalThis.frogCallerInstalled) return;
  globalThis.frogCallerInstalled = true;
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
  function sendButton(box) {
    const scope = form(box);
    const available = button => button && !button.disabled &&
      button.getAttribute("aria-disabled") !== "true" && button.getClientRects().length &&
      !button.closest('[inert],[aria-hidden="true"],[data-message-author-role]') &&
      !/voice|dictate|stop|cancel/i.test(button.getAttribute("aria-label") || "");
    const selector = 'button[aria-label="Send" i],button[aria-label="Send prompt" i],button[aria-label="Send message" i],button[data-testid="send-button"],button[data-testid="composer-submit-button"]';
    const local = scope && [...scope.querySelectorAll("button")].filter(available).filter(button =>
      button.matches(selector) || /^send( message| prompt)?$/i.test(normalize(button.getAttribute("title") || button.innerText || button.querySelector("svg title")?.textContent)));
    if (local?.length) return local.length === 1 ? local[0] : null;
    const candidates = [...document.querySelectorAll(selector)].filter(available);
    return candidates.length === 1 ? candidates[0] : null;
  }
  function blocked(box) {
    if (!box) return "ChatGPT message box not found. Open the conversation and let it load.";
    if (busy()) return "ChatGPT is still generating. Wait for it to finish.";
    if (draft(box)) return (sendButton(box) ? "Send detected. " : "") + "Clear or send the existing ChatGPT draft first.";
    if (form(box)?.querySelector('[data-testid="composer-attachment"],[data-testid="file-thumbnail"]'))
      return "An attachment is pending in the ChatGPT message box. Send or remove it first.";
    return "";
  }
  const readSelector = 'button[aria-label*="read aloud" i],button[aria-label="Listen"],button[data-testid="voice-play-turn-action-button"],button[aria-label="Stop reading"],button[aria-label="Stop playing"]';
  const userSelector = 'button[aria-label="Copy message" i],button[aria-label="Edit message" i]';
  const headingSelector='h1,h2,h3,h4,h5,h6,[role="heading"]';
  const headingText=h=>normalize(h.getAttribute?.("aria-label") || h.innerText || h.textContent).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,"");
  function actionAfter(node,selector) {
    if (!node.matches?.(headingSelector) || !document.createRange) return;
    const follows=(a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING;
    const next=messageHeadings(document).find(h=>follows(node,h));
    return [...document.querySelectorAll(selector)].find(b=>follows(node,b) && (!next || follows(b,next)));
  }
  function clean(body) {
    body.querySelectorAll('button,[role="button"],.sr-only,style,script,svg,[aria-hidden="true"]').forEach(n=>n.remove());
    // Range text has no line breaks, so "end.</p><p>Next" would be read as "end.Next".
    body.querySelectorAll("p,li,h1,h2,h3,h4,h5,h6,pre,tr,blockquote,br").forEach(n=>n.append("\n"));
    return body;
  }
  // The conversation as plain text, up to a node, without the message box.
  function conversation(end) {
    const main=document.querySelector("main");
    if (!main?.cloneNode) return "";
    const range=document.createRange();
    range.selectNodeContents(main);
    if (end) range.setEndBefore(end);
    const body=range.cloneContents();
    body.querySelectorAll('form,textarea,[contenteditable="true"],[data-testid="composer"],#composer-background').forEach(n=>n.remove());
    return clean(body).textContent;
  }
  function mentions(text,question) {
    const words=normalize(question).split(" ").map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
    return words[0] ? [...text.matchAll(RegExp(words.join("\\s+"),"g"))] : [];
  }
  // ChatGPT can show a message long before its Edit button, or without one. The words of the
  // question then confirm that it arrived, and the reply is the text between them and Read aloud.
  function replyByText(job) {
    const answer=turns("assistant").at(-1);
    if (!answer || answer===job.lastAnswer) return null;
    const text=conversation(answer.matches?.(readSelector) ? answer : actionAfter(answer,readSelector) || readControl(turnRoot(answer,"assistant")));
    const found=mentions(text,job.question);
    // Without a new mention before it, this is an older reply that was drawn again.
    if (found.length<=job.mentions) return null;
    const match=found[job.mentions];
    const reply=text.slice(match.index+match[0].length).replace(/^\s*ChatGPT said:\s*/i,"").trim();
    return {answer,article:answerRoot(answer),text:reply};
  }
  function between(start,end) {
    const range=document.createRange();
    range.setStartAfter(start);
    range.setEndBefore(end);
    const body=clean(range.cloneContents());
    return (body.querySelector(".markdown, .whitespace-pre-wrap, .user-message-bubble") || body).textContent.trim();
  }
  function messageHeadings(root) {
    return [...root.querySelectorAll(headingSelector)].filter(h=>/^(You|ChatGPT) said:?$/i.test(headingText(h)));
  }
  function turnRoot(node,role) {
    const action=role==="assistant"?readSelector:userSelector;
    let best=node;
    for(let parent=node;parent && parent!==document.body;parent=parent.parentElement) {
      if (parent.querySelectorAll && messageHeadings(parent).length>1) break;
      if (parent.querySelector?.(role==="assistant"?userSelector:readSelector)) break;
      if (parent!==node && normalize(parent.innerText)) best=parent;
      if (role==="assistant" && parent.querySelector && readControl(parent) && normalize(parent.innerText)) return parent;
      if(parent.querySelectorAll?.(action).length && normalize(parent.innerText) &&
          !parent.querySelector(role==="assistant"?userSelector:readSelector)) return parent;
      if(parent.matches?.('article, [data-testid^="conversation-turn-"], [data-turn]') && !parent.parentElement) return parent;
    }
    return best;
  }
  function turns(role) {
    const heading=role==="assistant"?/^ChatGPT said:?$/i:/^You said:?$/i;
    const scope=document.querySelector("main") || document;
    const labels=[...scope.querySelectorAll(headingSelector)]
      .filter(n=>heading.test(headingText(n)));
    if (labels.length) return labels;
    const marked=[...document.querySelectorAll('[data-message-author-role="' + role + '"], [data-turn="'+role+'"]')];
    if (marked.length) return marked;
    const all=[...scope.querySelectorAll(role==="assistant"?readSelector:userSelector)];
    if (role==="user") {
      // ChatGPT hides the Copy and Edit actions of user messages until hover,
      // so hidden buttons still mark each sent message.
      const edits=all.filter(b=>b.getAttribute?.("aria-label")==="Edit message");
      return edits.length ? edits : all;
    }
    return all.filter(b=>!b.getClientRects || b.getClientRects().length);
  }
  function turnText(node,role) {
    const action=actionAfter(node,role==="user"?userSelector:readSelector);
    if (action) {
      const value=between(node,action);
      if (value) return value;
    }
    node=turnRoot(node,role);
    const content=node.querySelector?.(role==="user"?".whitespace-pre-wrap, .user-message-bubble":".markdown, [data-message-author-role=assistant]") || node;
    let value=content.innerText || content.textContent || "";
    if (content===node && node.cloneNode) {
      const copy=node.cloneNode(true);
      copy.querySelectorAll('button,[role="button"],.sr-only,script,style').forEach(n=>n.remove());
      messageHeadings(copy).forEach(n=>n.remove());
      value=copy.textContent || value;
    }
    return value.replace(role==="user"?/^\s*You said:\s*/i:/^\s*ChatGPT said:\s*/i,"").trim();
  }
  // Short page summary for the confirmation error, so layout changes on ChatGPT can be diagnosed.
  function diagnose(job) {
    try {
      const scope=document.querySelector("main") || document;
      const headings=[...scope.querySelectorAll(headingSelector)].filter(n=>/^You said:?$/i.test(headingText(n))).length;
      const marked=document.querySelectorAll('[data-message-author-role="user"], [data-turn="user"]').length;
      const controls=scope.querySelectorAll(userSelector).length;
      const last=turns("user").at(-1);
      const text=last ? normalize(turnText(last,"user")).slice(0,40) : "none";
      return "[debug: headings "+headings+", marked "+marked+", buttons "+controls+", last \""+text+"\", seen "+job.mentions+" to "+mentions(conversation(),job.question).length+
        ", box "+(draft(composer() || {value:""}) ? "full" : "empty")+(busy() ? ", busy" : "")+
        ", replies "+turns("assistant").length+(turns("assistant").at(-1)===job.lastAnswer ? "" : " new")+"]";
    } catch (e) { return "[debug failed: "+e.message+"]"; }
  }
  function jobHeading(text) {
    for(const line of (text || "").split(/\r?\n/)){
      const match=normalize(line).replace(/^[#*\s]+|\*+$/g,"").match(/^(?:Expert Opportunity\s*[-–—:]\s*.+|Job title\s*:\s*(.+))$/i);
      if(!match)continue;
      const name=(match[1] || match[0]).replace(/\s+Begun(?:\s+svg.*)?$/i,"").trim();
      if(name && name.length<=200)return name;
    }
    return "";
  }
  function findJobTitle() {
    // Only inspect user messages, starting with the newest pasted description.
    const nodes=[...document.querySelectorAll('[data-message-author-role="user"], [data-turn="user"], .user-message-bubble')];
    for(const node of nodes.reverse()){
      const heading=[...(node.querySelectorAll?.("h1,h2,h3,h4,[role=heading]") || [])]
        .map(h=>jobHeading(h.textContent)).find(Boolean);
      const name=heading || jobHeading(node.innerText || node.textContent);
      if(name)return name;
    }
    if (!nodes.length) {
      for(const node of turns("user").reverse()){
        const name=jobHeading(turnText(node,"user"));
        if(name)return name;
      }
    }
    return "";
  }
  function answerRoot(answer) {
    const article = turnRoot(answer,"assistant");
    return actionAfter(answer,readSelector) || (answer.matches?.(readSelector) ? answer : readControl(article) ? article : answer.closest("[data-testid^='conversation-turn-']") || answer.closest("article,section") || article);
  }
  function latestPair() {
    const user=turns("user").at(-1),answer=turns("assistant").at(-1);
    if (!user || !answer || !(user.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
    const root = answerRoot(answer);
    let text=turnText(answer,"assistant");
    if (answer.matches?.(readSelector) && user.matches?.(userSelector)) {
      // In compact ChatGPT layouts the action buttons are siblings of the message.
      text=between(user,answer).replace(/^\s*ChatGPT said:\s*/i,"").trim();
    }
    return {user,answer,article:root,text};
  }
  const busy = () => document.querySelector('[data-testid="stop-button"], button[aria-label="Stop streaming"], button[aria-label="Stop generating"], form button[aria-label="Stop" i], #composer-background button[aria-label="Stop" i], button[data-testid="composer-submit-button"][aria-label="Stop" i]');

  let connection;
  function valid(link) {
    if (connection !== link) return false;
    if (location.pathname === link.path) return true;
    // A new branch may receive a permanent conversation ID on its first send.
    // Never submit a draft or speak on a new URL until the same question is visible.
    const job=link.job;
    if (!job?.sent || !/\/c\/local-chatgpt(?:%3a|:)/i.test(link.path) ||
        !/^\/c\/[\w-]+\/?$/.test(location.pathname)) return false;
    if (job.destination && job.destination!==location.pathname) return false;
    job.destination=location.pathname;
    const user=turns("user").at(-1);
    if (user && (user!==job.lastUser || turnText(user,"user")!==job.lastText) &&
        normalize(turnText(user,"user"))===normalize(job.question)) {
      link.path=location.pathname;
      link.saved(link.path);
    }
    return true;
  }
  function start(job, link) {
    const box = composer();
    const reason = blocked(box);
    if (reason) throw Error(reason);
    const users = turns("user");
    job.lastUser = users.at(-1);
    job.lastText=job.lastUser && turnText(job.lastUser,"user");
    job.lastAnswer = turns("assistant").at(-1);
    job.mentions = mentions(conversation(),job.question).length;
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
      const send = sendButton(box);
      if (busy() || !send) {
        if (Date.now() - job.started > 15000) throw Error("ChatGPT Send button unavailable. Check the draft.");
        return;
      }
      job.sent = true;
      send.click();
      return;
    }
    const user = turns("user").at(-1);
    const added = user && (user !== job.lastUser || turnText(user,"user")!==job.lastText);
    const matches = added && normalize(turnText(user,"user")) === normalize(job.question);
    if (!matches && !job.byText) job.byText = mentions(conversation(),job.question).length > job.mentions;
    if (!matches && !job.byText) {
      if (added) {
        if (!job.mismatch) job.mismatch = Date.now();
        if (Date.now() - job.mismatch < 2000) return;
        throw Error("A different message appeared in ChatGPT. Check the paired conversation.");
      }
      // A busy page or an uncleared message box means ChatGPT is still accepting the message.
      const box = composer();
      const limit = busy() || (box && draft(box)) ? 45000 : 18000;
      if (Date.now() - job.started > limit) throw Error("Could not confirm that ChatGPT received the question. " + diagnose(job));
      return;
    }
    if (matches) job.byText = false;
    const pair=job.byText ? replyByText(job) : latestPair();
    if (busy()) { job.awaitingVoice=null; job.candidate=null; return; }
    if (!pair || (!job.byText && pair.user!==user) || pair.answer===job.lastAnswer) return;
    const {answer,article,text}=pair;
    if (!text) return;
    if (job.silent) {
      // The user speaks this answer, so there is no need to wait for Read aloud.
      if (job.candidate === text) return {text};
      job.candidate = text;
      return;
    }
    const voice=readControl(article);
    if (!voice || voice.disabled || voice.getAttribute("aria-disabled")==="true") {
      // ChatGPT can mount the copy action several seconds before playback.
      if (job.awaitingVoice!==text) {
        job.awaitingVoice=text;
        job.voiceSince=Date.now();
      }
      if (Date.now()-job.voiceSince>=30000) throw Object.assign(Error("Read aloud is unavailable for this reply. Check the ChatGPT tab."),{reply:text});
      return;
    }
    if (job.candidate === text) return {text, article, answer, job:job.byText ? job : null};
    job.candidate = text;
  }

  function readControl(article) {
    if (article.matches?.(readSelector)) return article;
    const direct=article.querySelector(readSelector);
    if (direct) return direct;
    return [...(article.querySelectorAll?.('button,[role="button"]') || [])].find(b=>
      [b.getAttribute("aria-label"),b.title,b.textContent,b.querySelector("[aria-label]")?.getAttribute("aria-label"),
       document.getElementById?.(b.getAttribute("aria-labelledby"))?.textContent]
        .some(label=>/^(read aloud|listen|stop reading|stop reading aloud|pause reading|stop playing)$/i.test(normalize(label))));
  }
  function playing(button) {
    return button?.getAttribute("aria-pressed") === "true" || /stop|pause/i.test(button?.getAttribute("aria-label") || "");
  }
  function stop(link) {
    if (!link) return;
    if (connection === link) connection = null;
    const control = link.article && readControl(link.article);
    if (playing(control)) control.click();
    link.job = link.article = link.answer = link.turn = link.played = link.expected = link.byText = null;
  }
  async function ask(link, request) {
    if (link.job || link.article) throw Error("Another reply is in progress.");
    const job = {question:request.question,silent:!!request.silent};
    link.job = job;
    try {
      start(job,link);
      while (valid(link) && link.job === job) {
        await pause(300);
        if (!valid(link) || link.job !== job) break;
        const reply = advance(job);
        if (!reply) continue;
        if (job.silent) return reply.text;
        const button = readControl(reply.article);
        if (!button || button.disabled) throw Error("Read aloud is unavailable for this reply. Check the ChatGPT tab.");
        if (playing(button)) throw Error("Stop existing audio on the ChatGPT tab first.");
        link.article = reply.article;
        link.answer = reply.answer;
        link.byText = reply.job;
        link.expected = {question:normalize(job.question),text:normalize(reply.text)};
        link.turn = request.turn;
        return reply.text;
      }
      if (link.job !== job) return null;
      throw Error("ChatGPT conversation changed.");
    } finally { if (link.job === job) link.job = null; }
  }
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== "frog-caller" || port.sender?.id !== chrome.runtime.id) return;
    const link = {path:location.pathname,saved:path=>send({type:"saved-path",path})};
    const send = message => { try { port.postMessage(message); } catch { stop(link); } };
    port.onDisconnect.addListener(()=>stop(link));
    port.onMessage.addListener(async request => {
      try {
        if (request.type === "check") {
          if (request.path !== location.pathname || link.path !== request.path) throw Error("Reopen the caller from the intended ChatGPT conversation.");
          if (connection && connection !== link) throw Error("This tab is already in a call.");
          const problem = blocked(composer());
          if (problem) {
            send({type:"error",reason:problem,recheck:true});
            return;
          }
          connection = link;
          const pair=latestPair();
          send({type:"ready",title:document.title,jobTitle:findJobTitle(),replyReady:!!(pair?.text && readControl(pair.article)),
            detail:!pair?"No matching question and reply":!pair.text?"Reply text unavailable":"Read aloud unavailable",
            lastQuestion:pair && turnText(pair.user,"user").slice(0,220)});
          return;
        }
        if (request.type==="stop") { stop(link); return; }
        if (!valid(link)) throw Error("The selected conversation changed. Reopen the caller.");
        if (request.type==="ping") { send({type:"pong"}); return; }
        if (request.type==="preview") {
          const pair=latestPair();
          if (!pair?.text || !readControl(pair.article) || busy()) throw Error("No completed reply with Read aloud was found.");
          link.article=pair.article;
          link.answer=pair.answer;
          link.byText=null;
          link.expected={question:normalize(turnText(pair.user,"user")),text:normalize(pair.text)};
          link.turn=request.turn;
          send({type:"answer",turn:request.turn,text:pair.text});
        } else if (request.type==="question") {
          const text = await ask(link,request);
          if (text && valid(link)) send({type:"answer",turn:request.turn,text});
        } else if (request.type==="speak" && request.turn===link.turn && link.article) {
          if (link.played===link.turn) return;
          // The page can replace the message and its controls after rendering.
          // Reacquire the button only for the same completed exchange.
          let button;
          for(let attempt=0;attempt<10;attempt++){
            if (!valid(link) || link.turn!==request.turn || !link.article || link.played===link.turn) return;
            const pair=link.byText ? replyByText(link.byText) : latestPair();
            if (pair && (normalize(pair.text)!==link.expected.text ||
                (pair.user && normalize(turnText(pair.user,"user"))!==link.expected.question)))
              throw Error("A different reply appeared. Playback cancelled.");
            button=pair && readControl(pair.article);
            if(button && button.isConnected!==false && !button.disabled && button.getAttribute("aria-disabled")!=="true"){
              link.article=pair.article;
              link.answer=pair.answer;
              break;
            }
            button=null;
            await pause(250);
          }
          if (!button || playing(button)) throw Error("Read aloud is unavailable or already playing.");
          link.played = link.turn;
          button.click();
        } else if (request.type==="done" && request.turn===link.turn) {
          const button = link.article && readControl(link.article);
          if (playing(button)) button.click();
          link.article = null;
          link.answer = null;
        }
      } catch (e) { send({type:"error",reason:e.message,turn:request.turn,reply:e.reply,fatal:!valid(link)}); }
    });
  });
})();
