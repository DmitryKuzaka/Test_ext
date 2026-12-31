import {checkOllama,onDevice,ollama} from "./ollama.js";
import {durationFor,defaultSpeed} from "./cursor.js";
const $ = id=>document.getElementById(id);
const store = chrome.storage.local;
await store.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"});
function keyUI(exists) {
  $("key").value = "";
  $("key").placeholder = exists ? "Ключ сохранён в этом профиле" : "sk-…";
  $("forget").hidden = !exists;
  $("save").textContent = exists ? "Заменить" : "Сохранить";
}
function providerUI() {
  const local = $("provider").value === "local";
  $("local").hidden = !local;
  $("cloud").hidden = local;
  $("status").textContent = $("key").value = "";
}
const prefs = await store.get({provider:"local",mouse:true,shot:false,speed:defaultSpeed,searchScope:"supported",webKey:"",accurate:true});
$("thinking").hidden=$("modelHint").hidden=!onDevice;
$("searchScope").value=prefs.searchScope;
$("searchOptions").hidden=prefs.searchScope==="off";
$("searchScope").onchange=async()=>{
  const searchScope=$("searchScope").value;
  $("searchOptions").hidden=searchScope==="off";
  await store.set({searchScope});
};
function searchUI(enabled) {
  $("webKey").value="";
  $("webKey").placeholder=enabled ? "Ключ сохранён в этом профиле" : "Необязательно";
  $("removeWebKey").hidden=!enabled;
  $("privacy").textContent=enabled ? "Текст вопроса передаётся в Ollama Web Search." :
    "Ключевые слова вопроса передаются в Википедию. Ключ не нужен.";
}
searchUI(!!prefs.webKey);
$("web").onsubmit=async event=>{
  event.preventDefault();
  const webKey=$("webKey").value.trim();
  if (!/^[!-~]{8,512}$/.test(webKey)) return $("status").textContent="Проверьте ключ поиска";
  await store.set({webKey});
  searchUI(true);
  $("status").textContent="Ключ поиска сохранён";
};
$("removeWebKey").onclick=async()=>{
  await store.remove("webKey");
  searchUI(false);
  $("status").textContent="Ключ поиска удалён";
};
if (!onDevice) $("provider").options[0].textContent = "Сервер · " + new URL(ollama.endpoint).host;
$("provider").value = prefs.provider;
keyUI(!!(await store.get("key")).key);
providerUI();
$("provider").onchange = async () => {
  providerUI();
  await store.set({provider:$("provider").value});
};
for (const id of ["mouse","shot","accurate"]) {
  $(id).checked = prefs[id];
  $(id).onchange = ()=>{
    $("motion").hidden = !$("mouse").checked;
    return store.set({[id]:$(id).checked});
  };
}
$("motion").hidden = !prefs.mouse;
$("speed").value = prefs.speed;
function updateSpeed() {
  const seconds = (durationFor($("speed").valueAsNumber)/1000).toFixed(1).replace(".",",");
  $("duration").value = seconds + " с на переход";
  $("speed").setAttribute("aria-valuetext",$("duration").value);
}
updateSpeed();
$("speed").oninput = updateSpeed;
$("speed").onchange = ()=>store.set({speed:$("speed").valueAsNumber});
$("check").onclick = async () => {
  $("check").disabled = true;
  $("connection").textContent = "Проверяю…";
  try {
    const name=await checkOllama(AbortSignal.timeout(6000),$("accurate").checked,$("shot").checked);
    $("connection").textContent = "Модель доступна · "+name;
  } catch (e) {
    const unavailable = onDevice ? "Ollama выключена. Квиз попробует запустить её при решении." : "Нет связи с сервером";
    $("connection").textContent = e instanceof TypeError ? unavailable : e.message;
  } finally { $("check").disabled = false; }
};
$("cloud").onsubmit = async event => {
  event.preventDefault();
  const key = $("key").value.trim();
  if (!/^[!-~]{8,512}$/.test(key)) {
    $("status").textContent = "Проверьте ключ";
    return;
  }
  await store.set({key});
  keyUI(true);
  $("status").textContent = "Ключ сохранён";
};
$("forget").onclick = async () => {
  await store.remove("key");
  keyUI(false);
  $("status").textContent = "Ключ удалён";
};
$("reset").onclick = async () => {
  const keys = Object.keys(await store.get(null)).filter(key=>key.startsWith("quiz:"));
  await store.remove(keys);
  $("status").textContent = "Прогресс очищен";
};
