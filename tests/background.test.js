import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {writeFileSync} from "node:fs";
import path from "node:path";
import {mockBuild,relay} from "./fixture.js";
const {chromium}=createRequire(import.meta.url)("playwright");

test("wait for a question, solve in background and require ten uninterrupted foreground seconds", {timeout:65000},async t=>{
  const build=mockBuild(t);
  // Never touch the desktop mouse in a browser test.
  writeFileSync(path.join(build,"cursor.js"),`
    export const defaultSpeed=20;
    export async function moveSystemCursor(point,speed,signal) {
      signal.throwIfAborted();
      const {moves=[]}=await chrome.storage.session.get("moves");
      await chrome.storage.session.set({moves:[...moves,Date.now()]});
      if (moves.length) await new Promise((resolve,reject)=>{
        const cancel=()=>{
          chrome.storage.session.set({interrupted:true});
          reject(signal.reason);
        };
        if (signal.aborted) cancel();
        else signal.addEventListener("abort",cancel,{once:true});
      });
    }
  `);
  const ctx=await chromium.launchPersistentContext("",{channel:"chrome",headless:true,
    ignoreDefaultArgs:["--disable-extensions"],args:["--enable-unsafe-extension-debugging"]});
  t.after(()=>ctx.close());
  const c=await ctx.browser().newBrowserCDPSession();
  const {id}=await c.send("Extensions.loadUnpacked",{path:build});
  const quiz=ctx.pages()[0];
  await quiz.route("https://quiz.test/**",r=>r.fulfill({contentType:"text/html; charset=utf-8",
    body:r.request().url().endsWith("/start") ? "<h1>Инструкция</h1>" :
      '<form><fieldset><legend>2 + 2?</legend><input type="text"></fieldset></form>'}));
  await quiz.goto("https://quiz.test/start");
  const tab=(await c.send("Target.getTargets",{filter:[{type:"tab"}]})).targetInfos.find(t=>t.url===quiz.url());
  await c.send("Extensions.triggerAction",{id,targetId:tab.targetId});
  const panel=await ctx.newPage();
  await relay(panel);
  const other=await ctx.newPage();
  await other.setContent("<h1>Unrelated</h1><input>");
  let requests=0;
  await ctx.route("http://127.0.0.1:11434/api/chat",async route=>{
    const {messages,model}=route.request().postDataJSON();
    assert.equal(model,"qwen3-vl:4b-instruct");
    requests++;
    if (!messages.length) return route.fulfill({json:{done:true}});
    assert.match(messages[1].content,/2 \+ 2/);
    return route.fulfill({json:{message:{content:JSON.stringify({q1:"4"})}}});
  });
  await panel.goto("chrome-extension://"+id+"/panel.html");
  await panel.waitForSelector("#solve:enabled");
  const click=()=>panel.locator("#solve").evaluate(el=>el.click());
  const waitText=text=>panel.waitForFunction(s=>document.querySelector("#status").textContent.includes(s),text,{timeout:12000});
  const moves=()=>panel.evaluate(async()=> (await chrome.storage.session.get("moves")).moves||[]);
  async function waitForSession(predicate) {
    for (let i=0;i<100;i++) {
      const state=await panel.evaluate(()=>chrome.storage.session.get(["moves","interrupted","view"]));
      if (predicate(state)) return;
      if (i===99) assert.fail(JSON.stringify(state));
      await panel.waitForTimeout(90);
    }
  }
  await quiz.bringToFront();
  await click();
  await waitText("Жду вопросы");
  await click();
  await waitText("Остановлено");
  await click();
  await waitText("Жду вопросы");
  assert.equal(requests,0);
  await quiz.goto("https://quiz.test/question");
  await other.bringToFront();
  await waitText("Жду возврата");
  assert.equal(requests,2);
  assert.deepEqual(await moves(),[]);
  await quiz.bringToFront();
  await waitText("Продолжу через");
  await quiz.waitForTimeout(1400);
  await other.bringToFront();
  await waitText("Жду возврата");
  const back=Date.now();
  await quiz.bringToFront();
  await waitText("Продолжу через");
  await quiz.waitForTimeout(8300);
  assert.deepEqual(await moves(),[]);
  assert.equal(await quiz.locator("input").inputValue(),"");
  await waitText("Готово");
  const times=await moves();
  assert.equal(times.length,1);
  console.log("Return to first cursor command (ms)",times[0]-back);
  assert.ok(times[0]-back>=10000);
  assert.equal(await quiz.locator("input").inputValue(),"4");
  assert.equal(await other.locator("input").inputValue(),"");
  assert.equal(requests,2);
  // Replay the saved answer. Switching during a movement must cancel that
  // movement immediately, and manual stop must cancel the countdown.
  await quiz.reload();
  await click();
  await waitForSession(s=>s.moves.length===2);
  await other.bringToFront();
  await waitForSession(s=>s.interrupted);
  await waitText("Жду возврата");
  await quiz.bringToFront();
  await waitText("Продолжу через");
  await click();
  await waitText("Остановлено");
  assert.equal(await quiz.locator("input").inputValue(),"");
  assert.equal((await moves()).length,2);
  assert.equal(requests,2);
  for (const key of ["left","Escape"]) {
    const count=(await moves()).length;
    await click();
    await waitForSession(s=>s.moves.length>count);
    await quiz.mouse.move(90,90,{steps:5});
    await quiz.evaluate(()=>window.dispatchEvent(new MouseEvent("mousedown",{button:0})));
    assert.ok(await panel.evaluate(async()=>(await chrome.storage.session.get("view")).view.running));
    if (key==="left") await quiz.mouse.click(90,90);
    else await quiz.keyboard.press(key);
    await waitText("Остановлено");
    await waitForSession(s=>!s.view.running);
    assert.equal(await quiz.locator("input").inputValue(),"");
  }
});
