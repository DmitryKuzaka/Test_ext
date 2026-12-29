import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import path from "node:path";
const {chromium}=createRequire(import.meta.url)("playwright");

// Explicit opt-in only. This test moves the Windows cursor in a disposable
// Chrome profile. Both pages are local fixtures, never a live quiz submission.
if (process.platform==="win32" && process.env.QUIZ_DESKTOP==="1") {
  test("Real Chrome, Ollama and Windows pointer across two pages",{timeout:125000},async t=>{
    const ctx=await chromium.launchPersistentContext("",{
      channel:"chrome",headless:false,viewport:null,ignoreDefaultArgs:["--disable-extensions"],
      args:["--enable-unsafe-extension-debugging","--start-maximized","--no-first-run"]
    });
    t.after(()=>ctx.close());
    const c=await ctx.browser().newBrowserCDPSession();
    const {id}=await c.send("Extensions.loadUnpacked",{path:path.resolve("extension")});
    const quiz=ctx.pages()[0];
    const pages=[
      '<h2>Проверка расширения</h2><p>Ожидание первого вопроса…</p>',
      `<fieldset><legend>Какая планета ближе всего к Солнцу?</legend>
      <label><input type="radio" name="p"> Венера</label>
      <label><input type="radio" name="p" id="correct"> Меркурий</label>
      <label><input type="radio" name="p"> Марс</label></fieldset>
      <button type="button" onclick="if(document.querySelector('#correct').checked) location.href='/2'">Далее</button>`,
      `<fieldset><legend>Сколько будет 6 × 7? Ответь цифрами.</legend><input type="number"></fieldset>
       <button type="button" onclick="document.title='submitted'">Завершить</button>`
    ];
    await quiz.route("https://quiz.test/**",r=>{
      const step=Number(new URL(r.request().url()).pathname.slice(1));
      if (!pages[step]) return r.abort();
      return r.fulfill({contentType:"text/html; charset=utf-8",body:`<!doctype html>
        <title>Квиз · Проверка на ноутбуке</title>
        <style>body{font:20px/1.6 Segoe UI;background:#f4f8f6;color:#163b34;max-width:680px;margin:12vh auto}
        fieldset{background:white;border:1px solid #ccdcd5;padding:20px;border-radius:12px}
        label{display:block;padding:8px}button,input{font:inherit}button{margin-top:24px;padding:8px 26px;background:#006f5e;color:white;border:0;border-radius:12px}</style>
        <form><div class="counter">${step ? step+" из 2" : ""}</div>${pages[step]}</form>
        <script>document.addEventListener("pointermove",e=>{if(e.isTrusted) document.body.dataset.moves=Number(document.body.dataset.moves||0)+1})</script>`});
    });
    await quiz.goto("https://quiz.test/0");
    const tab=(await c.send("Target.getTargets",{filter:[{type:"tab"}]})).targetInfos.find(t=>t.url===quiz.url());
    await c.send("Extensions.triggerAction",{id,targetId:tab.targetId});
    const panel=await ctx.newPage();
    await panel.goto("chrome-extension://"+id+"/panel.html");
    await panel.waitForSelector("#solve:enabled");
    await quiz.bringToFront();
    await panel.locator("#solve").evaluate(el=>el.click());
    const view=()=>panel.evaluate(async()=> (await chrome.storage.session.get("view")).view);
    await panel.waitForFunction(()=>document.querySelector("#status").textContent.includes("Жду вопросы"),null,{timeout:6000});
    await quiz.goto("https://quiz.test/1");
    const start=Date.now();
    let last="",state;
    do {
      state=await view();
      if (state.text!==last) console.log(Math.round((Date.now()-start)/100)/10,state.text);
      last=state.text;
      if (!state.running) break;
      await new Promise(resolve=>setTimeout(resolve,200));
    } while (Date.now()-start<100000);
    assert.equal(state.text,"Готово · тест не отправлен");
    assert.equal(quiz.url(),"https://quiz.test/2");
    assert.equal(await quiz.locator("input").inputValue(),"42");
    assert.notEqual(await quiz.title(),"submitted");
    const moves=Number(await quiz.locator("body").getAttribute("data-moves"));
    console.log("Trusted pointer events on page 2",moves);
    assert.ok(moves>3);
  });
}
