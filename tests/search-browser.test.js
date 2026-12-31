import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import path from "node:path";
import {mockBuild,relay} from "./fixture.js";
const {chromium}=createRequire(import.meta.url)("playwright");

test("Chrome uses search results for short Qwen answers without submitting", {timeout:300000},async t=>{
  const live=process.env.QUIZ_SEARCH_LIVE==="1";
  const ctx=await chromium.launchPersistentContext("",{channel:"chrome",headless:true,
    ignoreDefaultArgs:["--disable-extensions"],args:["--enable-unsafe-extension-debugging"]});
  t.after(()=>ctx.close());
  const c=await ctx.browser().newBrowserCDPSession();
  const {id}=await c.send("Extensions.loadUnpacked",{path:live ? path.resolve("extension") : mockBuild(t)});
  const quiz=ctx.pages()[0];
  await quiz.route("https://quiz.test/**",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:"<body></body>"}));
  await quiz.goto("https://quiz.test/");
  const tab=(await c.send("Target.getTargets",{filter:[{type:"tab"}]})).targetInfos.find(t=>t.url===quiz.url());
  await c.send("Extensions.triggerAction",{id,targetId:tab.targetId});
  const panel=await ctx.newPage();
  await panel.goto("chrome-extension://"+id+"/options.html");
  await panel.waitForFunction(()=>document.querySelector("#mouse").checked);
  await panel.locator("#mouse").uncheck();
  await panel.locator("#searchScope").selectOption("all");
  await panel.waitForFunction(async()=>{const p=await chrome.storage.local.get(null);return !p.mouse && p.searchScope==="all"});
  if (!live) {
    await relay(panel);
    await ctx.route("https://ru.wikipedia.org/**",r=>r.fulfill({json:{query:{pages:[{title:"Материал",extract:"Фрагмент из сети"}]}}}));
    await ctx.route("http://127.0.0.1:11434/api/chat",r=>{
      const {messages}=r.request().postDataJSON();
      if (!messages.length) return r.fulfill({json:{done:true}});
      const math=messages[1].content.includes("250");
      if (!math) assert.match(messages[1].content,/Фрагмент из сети/);
      assert.equal(r.request().postDataJSON().model,math ? "qwen3:8b" : "qwen3-vl:4b-instruct");
      assert.equal(r.request().postDataJSON().think,math);
      const q1=math ? 101 : messages[1].content.includes("Фионы") ? "Шрек" : 38;
      return r.fulfill({json:{message:{content:JSON.stringify({q1})}}});
    });
  }
  await panel.goto("chrome-extension://"+id+"/panel.html");
  await panel.waitForSelector("#solve:enabled");
  await quiz.bringToFront();
  const answers=[];
  for (const [question,fields] of [
    ["Какой герой стал мужем принцессы Фионы?",["Король","Осёл","Шрек","Принц"].map(name=>
      '<label><input type="radio" name="a" value="'+name+'">'+name+'</label>').join("")],
    ["Сколько попугаев в удаве?",'<input type="number">'],
    ["Сколько целых чисел от 1 до 250 включительно делятся на 3 или на 5, но не на оба числа?",'<input type="number">']
  ]) {
    if (answers.length===2) await panel.evaluate(()=>chrome.storage.local.set({searchScope:"off"}));
    await quiz.setContent('<form onsubmit="document.title=1;return false"><fieldset><legend>'+question+
      '</legend>'+fields+'</fieldset><button type="submit">Завершить</button></form>');
    await panel.locator("#solve").evaluate(b=>b.click());
    await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить",null,{timeout:150000});
    const {view}=await panel.evaluate(()=>chrome.storage.session.get("view"));
    const answer=await quiz.evaluate(()=>document.querySelector("input:checked,input[type=number]")?.value);
    console.log(question,answer,view.text,"sources",view.sources);
    if (answers.length<2) assert.equal(view.sources,1);
    assert.match(view.text,/Готово/);
    assert.equal(await quiz.title(),"");
    answers.push(answer);
  }
  assert.deepEqual(answers,["Шрек","38","101"]);
});
