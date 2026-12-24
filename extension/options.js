import {checkOllama} from "./ollama.js";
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
const prefs = await store.get({provider:"local",mouse:true,shot:false});
$("provider").value = prefs.provider;
keyUI(!!(await store.get("key")).key);
providerUI();
$("provider").onchange = async () => {
  providerUI();
  await store.set({provider:$("provider").value});
};
for (const id of ["mouse","shot"]) {
  $(id).checked = prefs[id];
  $(id).onchange = ()=>store.set({[id]:$(id).checked});
}
$("check").onclick = async () => {
  $("check").disabled = true;
  $("connection").textContent = "Проверяю…";
  try {
    await checkOllama(AbortSignal.timeout(6000));
    $("connection").textContent = "Модель доступна";
  } catch (e) {
    $("connection").textContent = e instanceof TypeError ? "Запустите Ollama" : e.message;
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
