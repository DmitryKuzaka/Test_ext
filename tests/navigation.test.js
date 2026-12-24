import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mockBuild,relay} from "./fixture.js";
const {chromium} = createRequire(import.meta.url)("playwright");

const publicDemo = process.env.QUIZ_NAV_DEMO === "1";
const fixture = `<form class="quiz">
  <fieldset><legend>Первый вопрос</legend><label><input type="radio" name="a">Да</label></fieldset>
  <button type="button" onclick="this.form.innerHTML=document.querySelector('template').innerHTML">Далее</button>
  </form>
  <template><fieldset><legend>Второй вопрос</legend><label><input type="radio" name="b">Нет</label></fieldset>
  <button type="button" onclick="document.title='submitted'">Завершить тест</button></template>`;

test("Auto advance and stop before completion", {timeout:90000}, async t=>{
  const ctx=await chromium.launchPersistentContext("",{
    channel:"chrome", headless:true, ignoreDefaultArgs:["--disable-extensions"],
    args:["--enable-unsafe-extension-debugging"],serviceWorkers:"allow"
  });
  t.after(()=>ctx.close());
  const c=await ctx.browser().newBrowserCDPSession();
  const {id}=await c.send("Extensions.loadUnpacked",{path:mockBuild(t)});
  const quiz=ctx.pages()[0];
  if (publicDemo) {
    await quiz.goto("https://obrazovaka.ru/test/po-geografii-5-klass-solnechnaya-sistema.html",{waitUntil:"domcontentloaded"});
    await quiz.locator(".question.active .checkAnswer").first().waitFor();
    await quiz.waitForTimeout(1400);
    await quiz.route("**/*",route=>route.abort());
  } else {
    await quiz.route("https://quiz.test/**",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:fixture}));
    await quiz.goto("https://quiz.test/");
  }
  const tab=(await c.send("Target.getTargets",{filter:[{type:"tab"}]})).targetInfos.find(t=>t.type==="tab" && t.url===quiz.url());
  await c.send("Extensions.triggerAction",{id,targetId:tab.targetId});
  const panel=await ctx.newPage();
  const errors=[];
  panel.on("pageerror",error=>errors.push(error.message));
  await relay(panel);
  let calls=0;
  await ctx.route("http://127.0.0.1:11434/api/chat",async r=>{
    if (!r.request().postDataJSON().messages.length) {
      return r.fulfill({json:{done:true,done_reason:"load"}});
    }
    ++calls;
    const groups=JSON.parse(r.request().postDataJSON().messages[1].content);
    console.log("Step",calls,groups.map(g=>g.type));
    const answers=groups.map(g=>({id:g.id,answer:"1",choices:Object.keys(g.options||{}).slice(0,1)}));
    await r.fulfill({json:{message:{content:JSON.stringify({answers})}}});
  });
  await panel.goto("chrome-extension://"+id+"/panel.html"); await panel.waitForSelector("#solve:enabled",{timeout:5000});
  if (process.env.QUIZ_HOST_PING === "1") {
    const pong=await panel.evaluate(()=>chrome.runtime.sendNativeMessage("com.quiz.cursor",{ping:true}));
    assert.equal(pong.ok,true);
    console.log("Windows host connected");
  }
  await panel.setViewportSize({width:350,height:570});
  await panel.evaluate(()=>chrome.storage.local.set({mouse:false}));
  await quiz.bringToFront();
  if (!publicDemo) {
    // Test the first click with no running receiver in this isolated Chrome profile.
    const debug=await ctx.newCDPSession(panel);
    await debug.send("ServiceWorker.enable");
    const stopped=new Promise(resolve=>{
      debug.on("ServiceWorker.workerVersionUpdated",({versions})=>{
        if (versions.some(v=>v.scriptURL==="chrome-extension://"+id+"/worker.js" && v.runningStatus==="stopped")) resolve();
      });
    });
    await debug.send("ServiceWorker.stopAllWorkers");
    await stopped;
    await debug.detach();
    await panel.reload();
    await panel.waitForSelector("#solve:enabled",{timeout:5000});
  }
  const click=selector=>panel.locator(selector).evaluate(el=>el.click());
  assert.equal(await panel.locator("button").count(),1);
  const box=await panel.locator("body").boundingBox();
  assert.ok(box.width<=240 && box.height<110);
  if (process.env.PREVIEW) await panel.locator("body").screenshot({path:"tests/nav.png"});
  await click("#solve");
  if (!publicDemo) {
    await quiz.waitForFunction(()=>document.querySelector("input[name=a]")?.checked,null,{timeout:10000});
    await panel.reload();
    await panel.waitForSelector("#solve:enabled");
    assert.equal(await panel.locator("#solve").textContent(),"Остановить");
  }
  if (publicDemo) {
    await quiz.locator(".question.complete .nextQuestion").first().waitFor({state:"visible",timeout:10000});
    await click("#solve");
    await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить");
    assert.equal(calls,1);
    await click("#solve");
  }
  await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить",null,{timeout:65000});
  const message=await panel.locator("#status").textContent();
  console.log(message);
  assert.equal(calls,publicDemo ? 10 : 2);
  assert.notEqual(await quiz.title(),"submitted");
  if (publicDemo) {
    assert.match(message,/Готово/);
    assert.equal(await quiz.locator(".question.active:not(.complete) input:checked").count(),1);
    assert.equal(await quiz.locator(".question.active.complete").count(),9);
  } else {
    assert.equal(await quiz.locator("input[name=b]").isChecked(),true);
    await quiz.reload();
    await click("#solve");
    await quiz.waitForFunction(()=>document.querySelector("input[name=a]")?.checked,null,{timeout:10000});
    await click("#solve");
    await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить");
    assert.equal(await quiz.locator("input[name=b]").count(),0);
    assert.equal(calls,2);
    await click("#solve");
    await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить");
    assert.equal(await quiz.locator("input[name=b]").isChecked(),true);
    assert.equal(calls,2);
    assert.notEqual(await quiz.title(),"submitted");
    // A final step can still have a button labelled "Next". It must stay untouched.
    await quiz.setContent(`<form class="quiz">
      <div class="counter">Вопрос 3 из 3</div>
      <fieldset><legend>Последний вопрос</legend><label><input type="radio" name="last">Да</label></fieldset>
      <button type="button" onclick="document.title='submitted'">Далее</button>
      </form>`);
    await click("#solve");
    await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить");
    assert.equal(await quiz.locator("input[name=last]").isChecked(),true);
    assert.notEqual(await quiz.title(),"submitted");
    assert.equal(calls,3);
  }
  assert.deepEqual(errors,[]);
});

