// Moves the finished question and its answer up into the conversation, so new words get their own bubble.
export function keepTurn($) {
  for (const [id,kind] of [["heard","asked"],["reply","answered"]]) {
    if ($(id).textContent) {
      const bubble=document.createElement("p");
      bubble.className="bubble "+kind;
      bubble.textContent=$(id).textContent;
      $("past").append(bubble);
    }
    $(id).textContent="";
  }
}
export function addNotice($,text) {
  const note=document.createElement("p");
  note.className="notice";
  note.textContent=text;
  $("past").append(note);
}
export function clearTurns($) {
  $("past").replaceChildren();
  $("heard").textContent="";
  $("reply").textContent="";
}
