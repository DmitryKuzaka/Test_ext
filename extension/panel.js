const $ = id=>document.getElementById(id);
const button = $("solve");
const windowId = (await chrome.windows.getCurrent()).id;
const {provider,shot} = await chrome.storage.local.get({provider:"local",shot:false});
const model = (provider === "deepseek" ? "DeepSeek · API" : "Qwen · локально") + (shot ? " + снимок" : "");
let running = false;
function render(state={}) {
  if (state.windowId !== windowId && !state.running) state = {};
  running = !!state.running;
  button.textContent = running ? "Остановить" : "Запустить";
  button.setAttribute("aria-pressed",String(running));
  $("engine").textContent = state.fallback ? "Экранный курсор" : model;
  $("progress").hidden = !state.progress;
  if (state.progress) {
    $("progress").max = state.progress[1];
    $("progress").value = state.progress[0];
  }
  $("status").className = state.error ? "error" : "";
  $("status").textContent = state.text || "";
  $("hint").textContent = state.hint || "";
  button.disabled = false;
}
button.onclick = ()=>{
  const type = running ? "stop" : "start";
  if (!running) render({running:true,windowId});
  chrome.runtime.sendMessage({type,windowId}).catch(()=>render({windowId,error:true,text:"Откройте Квиз заново"}));
};
document.addEventListener("keydown",e=>{ if (e.key==="Escape" && running) button.click(); });
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area==="session" && changes.view) render(changes.view.newValue);
});
render(await chrome.runtime.sendMessage({type:"state"}));
