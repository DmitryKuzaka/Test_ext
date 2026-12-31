import {onDevice} from "./ollama.js";
import {searchMode} from "./search.js";

const $ = id=>document.getElementById(id);
const button = $("solve");
let windowId, model, popup;
let running = false;
let pending, watchdog;
function render(state={}) {
  if (state.windowId !== windowId && !state.running) state = {};
  running = !!state.running;
  button.textContent = running ? "Остановить" : "Запустить";
  button.setAttribute("aria-pressed",String(running));
  $("engine").textContent = state.searchWarning || (state.sources===0 && running ? "Без подсказок из сети" : model);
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
function unavailable() {
  clearTimeout(watchdog);
  pending = null;
  render({windowId,error:true,text:"Нет связи. Перезагрузите Квиз в chrome://extensions."});
}
button.onclick = async ()=>{
  if (pending) return;
  const type = running ? "stop" : "start";
  if (!running) render({running:true,windowId});
  pending = crypto.randomUUID();
  button.disabled = true;
  watchdog = setTimeout(unavailable,5000);
  try {
    const [tab] = await chrome.tabs.query({active:true,windowId});
    await chrome.storage.session.set({command:{type,windowId,tabId:tab?.id,id:pending,at:Date.now(),popup}});
    if (popup && type==="start") window.close();
  } catch { unavailable(); }
};
document.addEventListener("keydown",e=>{ if (e.key==="Escape" && running) button.click(); });
async function init() {
  popup = !await chrome.tabs.getCurrent();
  windowId = (await chrome.windows.getCurrent()).id;
  const {provider,shot,searchScope,webKey} = await chrome.storage.local.get({provider:"local",shot:false,searchScope:"supported",webKey:""});
  const [tab]=await chrome.tabs.query({active:true,windowId});
  const search=searchMode(tab?.url || "about:blank",searchScope,webKey);
  const qwen = onDevice ? "Qwen · локально" : "Qwen · сервер";
  model = (provider === "deepseek" ? "DeepSeek · API" : qwen) + (shot ? " + снимок" : "");
  if (search) model=(provider==="deepseek" ? "DeepSeek" : "Qwen")+(search==="wiki" ? " + Вики" : " + веб")+(shot ? " + снимок" : "");
  let updated = false;
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area!=="session" || !changes.view) return;
    const state = changes.view.newValue;
    if (pending && state?.commandId !== pending) return;
    clearTimeout(watchdog);
    pending = null;
    updated = true;
    render(state);
  });
  const {view} = await chrome.storage.session.get("view");
  if (!updated) render(view);
}
init().catch(unavailable);
