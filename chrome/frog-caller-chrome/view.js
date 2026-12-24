// Presentation only: the call itself is in caller.js.
const $=id=>document.getElementById(id);
const phase=$("phase"), speaker=$("speaker"), turns=$("turns"), reply=$("reply");
const view=document.querySelector("main");
const choices=[...document.querySelectorAll("[data-speaker]")];
const watch=(node,run)=>new MutationObserver(run).observe(node,{childList:true,characterData:true,subtree:true});
// The color of the state follows its name.
const color=()=>{document.body.dataset.phase=phase.textContent.toLowerCase();};
watch(phase,color);
function show() {
  for (const button of choices) button.setAttribute("aria-pressed",String(button.dataset.speaker===speaker.value));
}
for (const button of choices) button.onclick=()=>{
  if (speaker.value===button.dataset.speaker) return;
  speaker.value=button.dataset.speaker;
  speaker.dispatchEvent(new Event("change"));
  show();
};
// Follow the newest words, unless the user scrolled up or is still reading a long answer.
let follow=true;
const toEnd=()=>{view.scrollTop=view.scrollHeight;};
view.addEventListener("scroll",()=>{
  if (!turns.hidden) follow=view.scrollHeight-view.clientHeight-view.scrollTop<24;
});
new MutationObserver(()=>{follow=true;if (turns.hidden) view.scrollTop=0;}).observe(turns,{attributeFilter:["hidden"]});
window.addEventListener("resize",()=>{if (follow && !turns.hidden) toEnd();});
watch($("heard"),()=>{if (follow) toEnd();});
watch(reply,()=>{
  if (!reply.textContent) return;
  toEnd();
  // A long answer starts at its first line, not its last.
  const hidden=view.getBoundingClientRect().top+12-reply.parentElement.getBoundingClientRect().top;
  if (hidden>0) view.scrollTop-=hidden;
  follow=hidden<=0;
});
color();
show();
