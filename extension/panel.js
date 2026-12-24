import {solve} from "./api.js";
import {solveLocal} from "./ollama.js";
import {scanPage,useField,advanceQuiz,showPointer} from "./page.js";

const $ = id=>document.getElementById(id);
const store = chrome.storage.local;
const access = "Нажмите значок Квиза на вкладке теста.";
const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms));
let current;
await store.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"});
const windowId = (await chrome.windows.getCurrent()).id;

function status(text="",error=false) {
  $("status").className = error ? "error" : "";
  $("status").textContent = text;
}
function running(on) {
  $("solve").setAttribute("aria-pressed",String(on));
  $("solve").textContent = on ? "Остановить" : "Запустить";
  if (!on) $("progress").hidden = true;
}
function engine({provider,shot}) {
  $("engine").textContent = (provider === "deepseek" ? "DeepSeek · API" : "Qwen · локально") + (shot ? " + снимок" : "");
}
async function preferences() {
  const prefs = await store.get({provider:"local",mouse:true,shot:false});
  engine(prefs);
  return prefs;
}
async function active() {
  const [tab] = await chrome.tabs.query({active:true,windowId});
  if (!tab || !/^(https?|file):/.test(tab.url || "")) throw Error(access);
  return tab;
}
async function inject(target,func,...args) {
  try {
    const [frame] = await chrome.scripting.executeScript({target,func,args});
    if (frame?.result) return frame;
  } catch {}
  throw Error(access);
}
async function digest(text) {
  const data = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(data),x=>x.toString(16).padStart(2,"0")).join("");
}
async function verify(run) {
  run.signal.throwIfAborted();
  const tab = await active();
  run.signal.throwIfAborted();
  if (tab.id !== run.id || tab.url !== run.page.url) throw Error("Страница изменилась");
}
async function scan(run,tab) {
  run.signal.throwIfAborted();
  const token = crypto.randomUUID();
  const {documentId,result} = await inject({tabId:tab.id},scanPage,token);
  run.signal.throwIfAborted();
  if (result.error) throw Error(result.error);
  if (result.sensitive) throw Error("Обнаружено поле пароля или карты");
  const content = JSON.stringify([result.progress,result.groups]);
  if (content.length > 120000) throw Error("Слишком много текста");
  return {token,target:{tabId:tab.id,documentIds:[documentId]},url:tab.url,
    ...result,fingerprint:await digest(content)};
}

// Store the proposed actions together with the last completed group on this page.
async function openHistory(run) {
  const url = new URL(run.page.url);
  for (const param of ["page","question","step"]) url.searchParams.delete(param);
  const key = "quiz:" + await digest(url.origin+url.pathname+url.search+"|"+run.page.testId);
  const history = (await store.get(key))[key] || {pages:{}};
  run.pages = history.pages;
  run.historyKey = key;
}
async function remember(run,answers,completed) {
  run.pages[run.page.fingerprint] = {actions:answers.map(a=>a.actions),completed};
  const keys = Object.keys(run.pages);
  while (keys.length>100) delete run.pages[keys.shift()];
  await store.set({[run.historyKey]:{pages:run.pages,updated:Date.now()}});
}

async function move(run,point) {
  await verify(run);
  if (run.mouse) {
    try {
      const result = await chrome.runtime.sendNativeMessage("com.quiz.cursor",{point});
      if (result.ok) return;
    } catch {}
    run.mouse = false;
    $("engine").textContent = "Экранный курсор";
  }
  await verify(run);
  await inject(run.page.target,showPointer,point);
}
async function fill(run,answers,completed) {
  const {token,target} = run.page;
  for (const [i,item] of answers.entries()) {
    if (answers.length>1) status("Заполняю " + (i+1) + " из " + answers.length);
    for (const action of item.actions) {
      await verify(run);
      const use = async prepare=>(await inject(target,useField,token,action,prepare,i<completed)).result;
      let res = await use(true);
      if (res.point) {
        await move(run,res.point);
        await verify(run);
        res = await use(false);
      }
      if (!res.ok) throw Error("Проверьте изменённое поле");
    }
    if (i>=completed) await remember(run,answers,i+1);
  }
}

async function ask(run) {
  const {groups} = run.page;
  const {signal} = run;
  const local = run.provider !== "deepseek";
  if (!groups.length && !run.shot) throw Error("Поля не найдены");
  const key = local ? null : (await store.get("key")).key;
  if (!local && !key) throw Error("Сохраните ключ в настройках Квиза");
  await verify(run);
  const image = run.shot ? await chrome.tabs.captureVisibleTab(windowId,{format:"jpeg",quality:90}) : null;
  await verify(run);
  let timer;
  function timeout() {
    clearTimeout(timer);
    timer = setTimeout(()=>run.controller.abort("timeout"),local ? 240000 : 120000);
  }
  try {
    timeout();
    return local ? await solveLocal(groups,image,signal,timeout) : await solve(groups,image,key,signal);
  } finally { clearTimeout(timer); }
}
async function answer(run) {
  const page = run.page;
  if (page.reviewed) return [];
  const saved = run.pages[page.fingerprint];
  const answers = saved ? saved.actions.map(actions=>({actions})) : await ask(run);
  await verify(run);
  const complete = answers.length === page.groups.length && answers.every(a=>a.actions.length);
  if (!complete) {
    $("hint").textContent = answers.map(a=>a.answer).join("\n");
    status("Проверьте ответы вручную");
    return null;
  }
  await fill(run,answers,saved?.completed || 0);
  return answers.flatMap(a=>a.actions);
}

async function waitForPage(run) {
  const source = new URL(run.page.url);
  let previous;
  for (let retry=0; retry<24; retry++) {
    await delay(300);
    run.signal.throwIfAborted();
    const tab = await active();
    if (tab.id !== run.id || new URL(tab.url).origin !== source.origin ||
        (source.protocol === "file:" && tab.url !== source.href)) throw Error("Вкладка изменилась");
    if (tab.status === "loading") continue;
    const page = await scan(run,tab);
    if (!page.groups.length || run.seen.has(page.fingerprint)) {
      previous = null;
      continue;
    }
    if (previous?.fingerprint === page.fingerprint &&
        previous.target.documentIds[0] === page.target.documentIds[0]) return page;
    previous = page;
  }
  status("Переход остановлен");
}
async function advance(run,actions) {
  const {target,token,progress} = run.page;
  if (progress && progress[0]>=progress[1]) return status("Готово · тест не отправлен");
  const button = async click=>(await inject(target,advanceQuiz,token,actions,click)).result;
  for (let step=0; step<2; step++) {
    let control;
    for (let retry=0; retry<(step ? 14 : 5); retry++) {
      await delay(180);
      await verify(run);
      control = await button(false);
      if (control.switched) return waitForPage(run);
      if (control.point || control.last || control.changed) break;
    }
    if (!control.point) {
      if (control.changed) return status("Ответ изменился");
      return status(progress && progress[0]<progress[1] ? "Проверьте переход вручную" : "Готово · тест не отправлен");
    }
    await move(run,control.point);
    await verify(run);
    run.advancing = control.kind === "next";
    const result = await button(true);
    if (!result.clicked) return status("Переход остановлен");
    if (result.clicked === "next") {
      const next = await waitForPage(run);
      run.advancing = false;
      return next;
    }
  }
}
async function start() {
  const controller = new AbortController();
  const run = {controller,signal:controller.signal,seen:new Set()};
  current = run;
  running(true);
  $("hint").textContent = "";
  status("Ищу вопросы…");
  try {
    Object.assign(run,await preferences());
    const tab = await active();
    run.id = tab.id;
    run.page = await scan(run,tab);
    await openHistory(run);
    while (run.page) {
      run.signal.throwIfAborted();
      const {progress,fingerprint} = run.page;
      if (run.seen.size >= 100) return status("Пауза после 100 страниц");
      run.seen.add(fingerprint);
      $("progress").hidden = !progress;
      if (progress) {
        $("progress").max = progress[1];
        $("progress").value = progress[0];
      }
      status(progress ? "Вопрос " + progress.join(" из ") : "Решаю…");
      const actions = await answer(run);
      if (!actions) return;
      run.page = await advance(run,actions);
      if (run.page) await openHistory(run);
    }
  } catch (e) {
    if (run.signal.aborted) {
      status(run.signal.reason === "timeout" ? "Время ожидания истекло" : "Остановлено");
    } else {
      status(e instanceof TypeError ? (run.provider==="deepseek" ? "Нет связи с DeepSeek" : "Проверьте Ollama") : e.message,true);
    }
  } finally {
    current = null;
    running(false);
  }
}
const stop = ()=>current?.controller.abort();
$("solve").onclick = ()=>current ? stop() : start();
document.addEventListener("keydown",e=>{ if(e.key==="Escape") stop(); });
chrome.tabs.onActivated.addListener(info=>{
  if (info.windowId !== windowId) return;
  stop();
  status();
  $("hint").textContent = "";
});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if (current?.id===id && !current.advancing && (change.status==="loading" || change.url)) stop();
});
chrome.storage.onChanged.addListener(changes=>{
  if (!current && (changes.provider || changes.shot)) preferences();
});
await preferences();
$("solve").disabled = false;
