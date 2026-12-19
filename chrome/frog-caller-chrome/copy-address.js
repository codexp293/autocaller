const address=document.getElementById("address");
const result=document.getElementById("copy-result");
let reset;
document.getElementById("copy-address").onclick=async()=>{
  try {
    await navigator.clipboard.writeText(address.textContent);
    result.textContent="Copied";
  } catch {
    window.getSelection().selectAllChildren(address);
    result.textContent="Press Ctrl+C";
  }
  clearTimeout(reset);
  reset=setTimeout(()=>{result.textContent="Copy";},2500);
};
