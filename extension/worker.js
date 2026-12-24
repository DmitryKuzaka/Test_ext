import {scanPage,useField,advanceQuiz} from "./page.js";
import {moveSystemCursor,defaultSpeed} from "./cursor.js";
import {onDevice} from "./ollama.js";
import {startOllama} from "./startup.js";

const store = chrome.storage.local;
const access = "Нажмите значок Квиза на вкладке теста.";
const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms));
let current, windowId;
const trusted = store.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"});
let view = {};

function update(changes) {
  view = {...view,...changes};
  chrome.storage.session.set({view});
}
function status(text="",error=false) {
  update({text,error});
}
function running(on) {
  update({running:on,progress:null});
  chrome.action.setBadgeText({text:on ? "▶" : ""});
}
async function preferences() {
  await trusted;
  return store.get({provider:"local",mouse:true,shot:false,speed:defaultSpeed});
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
  if (!run.mouse) return;
  await verify(run);
  if (!(await chrome.windows.get(windowId)).focused) throw Error("Верните окно Chrome на передний план");
  await moveSystemCursor(point,run.speed,run.signal);
}
async function fill(run,answers,completed) {
  const {token,target} = run.page;
  for (const [i,item] of answers.entries()) {
    if (answers.length>1) status("Заполняю " + (i+1) + " из " + answers.length);
    for (const action of item.actions) {
      await verify(run);
      const use = async prepare=>(await inject(target,useField,token,action,prepare,i<completed)).result;
      let res = await use(true);
      for (let step=0; step<2 && res.point; step++) {
        await move(run,res.point);
        await verify(run);
        res = await use(false);
        if (!res.opened || step) break;
        await delay(320);
        await verify(run);
        res = await use(true);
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
  const key = local ? null : (await store.get("key")).key;
  if (!local && !key) throw Error("Сохраните ключ в настройках Квиза");
  await verify(run);
  const image = run.shot ? await chrome.tabs.captureVisibleTab(windowId,{format:"jpeg",quality:90}) : null;
  await verify(run);
  // A slow local model must survive closing the toolbar popup and the
  // service worker's 30-second limit on pending fetch responses.
  const reason = "Запрос к модели в отдельном рабочем потоке";
  if (!await chrome.offscreen.hasDocument()) {
    await chrome.offscreen.createDocument({url:"inference.html",reasons:["WORKERS"],justification:reason});
  }
  signal.throwIfAborted();
  const cancel = ()=>chrome.runtime.sendMessage({type:"cancel"}).catch(()=>{});
  signal.addEventListener("abort",cancel,{once:true});
  try {
    const prepare = local && onDevice && !run.prepared;
    if (prepare) status("Готовлю ответы…");
    const request = {type:"ask",groups,image,key,local,prepare};
    let reply = await chrome.runtime.sendMessage(request);
    signal.throwIfAborted();
    if (prepare && reply?.offline) {
      status("Запускаю Ollama…");
      run.closeOllama = await startOllama(signal);
      await verify(run);
      status("Готовлю ответы…");
      reply = await chrome.runtime.sendMessage(request);
    }
    signal.throwIfAborted();
    if (reply?.offline) throw Error("Нет связи с Ollama");
    if (reply?.error) throw Error(reply.error);
    if (!reply?.answers) throw Error("Нет ответа модели");
    run.prepared = true;
    status("Заполняю…");
    return reply.answers;
  } finally { signal.removeEventListener("abort",cancel); }
}
async function answer(run) {
  const page = run.page;
  if (page.reviewed) return [];
  const saved = run.pages[page.fingerprint];
  const answers = saved ? saved.actions.map(actions=>({actions})) : await ask(run);
  await verify(run);
  const complete = answers.length === page.groups.length && answers.every(a=>a.actions.length);
  if (!complete) {
    update({hint:answers.map(a=>a.answer).join("\n")});
    status("Проверьте ответы вручную");
    return null;
  }
  await fill(run,answers,saved?.completed || 0);
  return answers.flatMap(a=>a.actions);
}

// The first question can appear long after the popup closes. Only accept
// a stable document in the original tab and origin, even across a reload.
async function waitForPage(run, initialTab) {
  const source = new URL((initialTab || run.page).url);
  let previous, failures=0;
  for (let retry=0; initialTab || retry<24; retry++) {
    if (retry || !initialTab) await delay(initialTab && !previous ? 800 : 300);
    run.signal.throwIfAborted();
    const tab = await active();
    if (tab.id !== run.id || new URL(tab.url).origin !== source.origin ||
        (source.protocol === "file:" && tab.url !== source.href)) throw Error("Вкладка изменилась");
    if (tab.status === "loading" && !initialTab) continue;
    let page;
    try {
      page = await scan(run,tab);
      failures=0;
    } catch (e) {
      if (e.message!==access || ++failures>3) throw e;
      previous=null;
      continue;
    }
    const ready = page.groups.length || page.reviewed || (initialTab && run.shot && page.visualQuestion);
    if (!ready || run.seen.has(page.fingerprint)) {
      if (initialTab) {
        const message = page.unsupported ? "Откройте варианты ответа или включите снимок вкладки" : "Жду вопросы…";
        if (view.text!==message) status(message);
      }
      previous = null;
      continue;
    }
    if (previous?.url === page.url && previous.fingerprint === page.fingerprint &&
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
async function start(commandId) {
  const controller = new AbortController();
  const run = {controller,signal:controller.signal,seen:new Set()};
  current = run;
  view = {windowId,commandId};
  running(true);
  status("Ищу вопросы…");
  try {
    Object.assign(run,await preferences());
    const tab = await active();
    run.id = tab.id;
    run.waiting = true;
    run.page = await waitForPage(run,tab);
    run.waiting = false;
    await verify(run);
    await openHistory(run);
    while (run.page) {
      run.signal.throwIfAborted();
      const {progress,fingerprint} = run.page;
      if (run.seen.size >= 100) return status("Пауза после 100 страниц");
      run.seen.add(fingerprint);
      update({progress});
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
    run.closeOllama?.();
    try { if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument(); } catch {}
    current = null;
    running(false);
  }
}

const stop = ()=>current?.controller.abort();
// The session store is private to extension contexts. Its change event wakes
// a suspended worker even if the popup is already closed.
chrome.storage.onChanged.addListener((changes,area)=>{
  if (current && area==="local") {
    if (changes.speed) current.speed = changes.speed.newValue;
    if (changes.mouse) stop();
  }
  if (area!=="session") return;
  const command = changes.command?.newValue;
  if (!command || !Number.isInteger(command.windowId) || Date.now()-command.at>5000) return;
  if (command.type==="start" && !current) {
    windowId = command.windowId;
    start(command.id);
    return;
  }
  if (command.type==="stop") stop();
  update({commandId:command.id,running:!!current});
});
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if (sender.url === chrome.runtime.getURL("inference.html") && msg.type==="working") respond(true);
});
chrome.storage.session.get("view").then(({view:previous})=>{
  if (!previous?.running || current || view.commandId) return;
  view = {windowId:previous.windowId,text:"Остановлено"};
  running(false);
});
chrome.tabs.onActivated.addListener(info=>{
  if (info.windowId !== windowId) return;
  if (current) stop();
  else update({text:"",hint:""});
});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if (current?.id===id && !current.waiting && !current.advancing && (change.status==="loading" || change.url)) stop();
});
chrome.tabs.onRemoved.addListener(id=>{ if (id===current?.id) stop(); });
