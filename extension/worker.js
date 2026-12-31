import {scanPage,useField,advanceQuiz,watchStop} from "./page.js";
import {moveSystemCursor,defaultSpeed} from "./cursor.js";
import {onDevice} from "./ollama.js";
import {startOllama} from "./startup.js";
import {searchMode} from "./search.js";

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
  chrome.action.setBadgeText({text:on ? "▶" : view.error ? "!" : view.hint ? "?" : ""});
}
async function preferences() {
  await trusted;
  return store.get({provider:"local",mouse:true,shot:false,speed:defaultSpeed,searchScope:"supported",webKey:"",accurate:true});
}
async function sourceTab(run) {
  run.signal.throwIfAborted();
  const tab = await chrome.tabs.get(run.id);
  if (tab.windowId !== windowId || !/^(https?|file):/.test(tab.url || "")) throw Error(access);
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
  const tab = await sourceTab(run);
  run.signal.throwIfAborted();
  if (tab.id !== run.id || tab.url !== run.page.url) throw Error("Страница изменилась");
  return tab;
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
    ...result,fingerprint:await digest(JSON.stringify(["1.8",run.provider,run.search,run.accurate,run.shot,content]))};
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

// Leaving the tab cancels only the current movement, never the model request.
function away(run) {
  if (run.away) return;
  run.away = true;
  run.epoch++;
  run.motion?.abort();
}
async function focused(run) {
  const epoch = run.epoch;
  const [tab,win] = await Promise.all([sourceTab(run),chrome.windows.get(windowId)]);
  run.signal.throwIfAborted();
  if (epoch !== run.epoch) return false;
  if (!tab.active || !win.focused || win.state==="minimized") {
    away(run);
    return false;
  }
  if (run.away) {
    run.away = false;
    run.resumeAt = performance.now()+10000;
  }
  return true;
}
async function foreground(run) {
  const original = view.text;
  let paused = false;
  for (;;) {
    await verify(run);
    const ready = await focused(run);
    const seconds = Math.ceil((run.resumeAt-performance.now())/1000);
    if (ready && seconds<=0) {
      if (paused) status(original);
      return run.epoch;
    }
    const message = ready ? "Продолжу через "+seconds+" с" : "Жду возврата к тесту…";
    if (view.text!==message) status(message);
    paused = true;
    await delay(ready ? 200 : 450);
  }
}
async function interact(run,prepare,apply) {
  for (;;) {
    const epoch = await foreground(run);
    const item = await prepare();
    if (item.paused) { away(run); continue; }
    if (!item.point) return item;
    if (epoch!==run.epoch || !(await focused(run))) continue;
    if (run.mouse) {
      run.motion = new AbortController();
      try {
        await moveSystemCursor(item.point,run.speed,AbortSignal.any([run.signal,run.motion.signal]));
      } catch (e) {
        run.signal.throwIfAborted();
        if (epoch!==run.epoch) continue;
        if (e.cause==="interrupted") run.controller.abort();
        if (e.cause==="focus" || !(await focused(run))) { away(run); continue; }
        throw e;
      } finally { run.motion = null; }
    }
    await verify(run);
    if (!(await focused(run)) || epoch!==run.epoch) continue;
    const result = await apply(item);
    if (!result.paused) return result;
    away(run);
  }
}
async function fill(run,answers,completed) {
  const {token,target} = run.page;
  for (const [i,item] of answers.entries()) {
    if (answers.length>1) status("Заполняю " + (i+1) + " из " + answers.length);
    for (const action of item.actions) {
      await verify(run);
      const use = async prepare=>(await inject(target,useField,token,action,prepare,i<completed)).result;
      const apply = ()=>interact(run,()=>use(true),()=>use(false));
      let res = await apply();
      if (res.opened) {
        await delay(320);
        res = await apply();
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
  let image = null;
  if (run.shot) {
    // Never send a screenshot of a different tab, even on a mid-capture switch.
    for (;;) {
      const epoch = await foreground(run);
      try {
        image = await chrome.tabs.captureVisibleTab(windowId,{format:"jpeg",quality:90});
      } catch (e) {
        if (epoch===run.epoch && await focused(run)) throw e;
      }
      if (epoch===run.epoch && await focused(run) && image) break;
      image = null;
    }
  }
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
    if (prepare) status("Загружаю Qwen…");
    const request = {type:"ask",groups,image,key,local,prepare,search:run.search,accurate:run.accurate,
      webKey:run.search==="web" ? run.webKey : ""};
    let reply = await chrome.runtime.sendMessage(request);
    signal.throwIfAborted();
    if (prepare && reply?.offline) {
      status("Запускаю Ollama…");
      run.closeOllama = await startOllama(signal);
      await verify(run);
      status("Загружаю Qwen…");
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
    const tab = await sourceTab(run);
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
    const result = await interact(run,async ()=>{
      for (let retry=0; retry<(step ? 14 : 5); retry++) {
        await delay(180);
        await verify(run);
        if (run.away || run.resumeAt>performance.now()) return {paused:true};
        const control = await button(false);
        if (Object.keys(control).length) return control;
      }
      return {};
    },async control=>{
      run.advancing = control.kind === "next";
      const clicked = await button(true);
      if (!clicked.clicked) run.advancing = false;
      return clicked;
    });
    if (result.switched) return waitForPage(run);
    if (!result.clicked) {
      if (result.changed) return status("Ответ изменился");
      return status(progress && progress[0]<progress[1] ? "Проверьте переход вручную" : "Готово · тест не отправлен");
    }
    if (result.clicked === "next") {
      const next = await waitForPage(run);
      run.advancing = false;
      return next;
    }
  }
}
async function start(commandId,tabId,popup) {
  const controller = new AbortController();
  const run = {id:tabId,controller,signal:controller.signal,seen:new Set(),epoch:0,resumeAt:0,waiting:true};
  current = run;
  view = {windowId,commandId};
  running(true);
  status("Ищу вопросы…");
  try {
    Object.assign(run,await preferences());
    // Let Chrome return focus from the toolbar popup before checking the tab.
    if (popup) await delay(250);
    const tab = await sourceTab(run);
    run.search=searchMode(tab.url,run.searchScope,run.webKey);
    await focused(run);
    run.page = await waitForPage(run,tab);
    run.waiting = false;
    await verify(run);
    await openHistory(run);
    while (run.page) {
      run.signal.throwIfAborted();
      const {progress,fingerprint} = run.page;
      if (run.seen.size >= 100) return status("Пауза после 100 страниц");
      run.seen.add(fingerprint);
      if (run.mouse) {
        run.watched = run.page;
        await inject(run.page.target,watchStop,run.page.token,true);
        run.signal.throwIfAborted();
      }
      update({progress,sources:null});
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
    if (run.watched) await inject(run.watched.target,watchStop,run.watched.token,false).catch(()=>{});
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
    if (changes.shot && current.waiting) current.shot = !!changes.shot.newValue;
    if (changes.mouse || changes.searchScope || changes.webKey || changes.accurate) stop();
  }
  if (area!=="session") return;
  const command = changes.command?.newValue;
  if (!command || !Number.isInteger(command.windowId) || Date.now()-command.at>5000) return;
  if (command.type==="start" && !current) {
    windowId = command.windowId;
    if (!Number.isInteger(command.tabId)) return update({windowId,commandId:command.id,running:false,error:true,text:access});
    start(command.id,command.tabId,command.popup);
    return;
  }
  if (command.type==="stop") stop();
  update({commandId:command.id,running:!!current});
});
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if (msg.type==="manualStop" && current?.watched && sender.tab?.id===current.id &&
      sender.documentId===current.watched.target.documentIds[0] && msg.token===current.watched.token) {
    stop();
    respond(true);
    return;
  }
  if (sender.url !== chrome.runtime.getURL("inference.html") || msg.type!=="working") return;
  if (current && !current.signal.aborted) {
    if (msg.stage==="search") status(current.search==="web" ? "Ищу в интернете…" : "Ищу в Википедии…");
    if (msg.stage==="sources") update({sources:msg.count,searchWarning:msg.warning});
    if (msg.stage==="thinking") status("Обдумываю ответ…");
    if (msg.stage==="retry") status("Повторяю запрос…");
    if (msg.stage==="solve") status(msg.total>1 ? "Решаю "+msg.batch+" из "+msg.total : "Готовлю ответы…");
  }
  respond(true);
});
chrome.storage.session.get("view").then(({view:previous})=>{
  if (!previous?.running || current || view.commandId) return;
  view = {windowId:previous.windowId,text:"Остановлено"};
  running(false);
});
function refreshFocus(run) {
  focused(run).catch(()=>{ if (run===current) away(run); });
}
chrome.windows.onFocusChanged.addListener(id=>{
  if (!current) return;
  if (id!==windowId) away(current);
  else refreshFocus(current);
});
chrome.tabs.onActivated.addListener(info=>{
  if (info.windowId !== windowId) return;
  if (current && current.id!==info.tabId) away(current);
  else if (current) refreshFocus(current);
  else {
    update({text:"",hint:"",error:false,searchWarning:"",sources:null});
    chrome.action.setBadgeText({text:""});
  }
});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if (current?.id===id && !current.waiting && !current.advancing && (change.status==="loading" || change.url)) stop();
});
chrome.tabs.onRemoved.addListener(id=>{ if (id===current?.id) stop(); });
