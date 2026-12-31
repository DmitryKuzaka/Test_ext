import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import path from "node:path";
import {writeFileSync,readFileSync} from "node:fs";
import {mockBuild,relay} from "./fixture.js";
const {chromium} = createRequire(import.meta.url)("playwright");

test("Local Ollama in Chrome", {timeout:540000}, async t=>{
  const live = process.env.QUIZ_LIVE === "1";
  const ctx=await chromium.launchPersistentContext("",{
    channel:"chrome", headless:true, ignoreDefaultArgs:["--disable-extensions"],
    args:["--enable-unsafe-extension-debugging"]
  });
  t.after(()=>ctx.close());
  const c=await ctx.browser().newBrowserCDPSession();
  const build=live ? path.resolve("extension") : mockBuild(t);
  if (!live) {
    // Simulate an offline first preload in the disposable build, then reuse the
    // regular fake Ollama. A failed preload must never include quiz data.
    const script=path.join(build,"model.js");
    writeFileSync(script,readFileSync(script,"utf8")+ `
      const request=self.fetch;
      self.fetch=async (url,opts)=>{
        const response=await request(url,opts);
        if (response.status===599) throw new TypeError("offline");
        return response;
      };
    `);
    writeFileSync(path.join(build,"startup.js"),`
      export async function startOllama(){
        await chrome.storage.session.set({launched:true});
        return ()=>chrome.storage.session.set({released:true});
      }
    `);
  }
  const {id}=await c.send("Extensions.loadUnpacked",{path:build});
  const quiz=ctx.pages()[0];
  await quiz.route("https://quiz.test/**",r=>r.fulfill({path:"demo.html"}));
  await quiz.goto("https://quiz.test/");
  const tab=(await c.send("Target.getTargets",{filter:[{type:"tab"}]})).targetInfos.find(t=>t.type==="tab");
  await c.send("Extensions.triggerAction",{id,targetId:tab.targetId});
  const panel=await ctx.newPage();
  let cloud=0, loads=0, offline=true;
  await ctx.route("https://api.deepseek.com/**",r=>{cloud++;return r.abort()});
  if (!live) {
    await relay(panel);
    await ctx.route("http://127.0.0.1:11434/api/show",r=>r.fulfill({json:{capabilities:["vision"]}}));
    await ctx.route("http://127.0.0.1:11434/api/chat",async r=>{
      assert.equal(await r.request().headerValue("authorization"),null);
      const {model,messages}=r.request().postDataJSON();
      if (model==="qwen3:8b" || model==="qwen3-vl:4b-instruct") return r.fulfill({status:404,body:"not installed"});
      assert.equal(model,"qwen3-vl:4b");
      if (offline) {
        assert.deepEqual(messages,[]);
        offline=false;
        return r.fulfill({status:599,body:"offline"});
      }
      if (!messages.length) {
        loads++;
        return r.fulfill({json:{done:true,done_reason:"load"}});
      }
      const screen=messages[1].images;
      if (screen) assert.match(screen[0],/^\/9j/);
      const answers=screen ? [{id:"screen",answer:"42",choices:[]}] :
        [["Меркурий","f2"],["2,17","f4","f6"],["Рим"],["96"],["Азот","o2"],["apple"]]
          .map(([answer,...choices],i)=>({id:"q"+(i+1),answer,choices}));
      return r.fulfill({json:{message:{content:JSON.stringify({answers})}}});
    });
  }
  await panel.goto("chrome-extension://"+id+"/panel.html"); await panel.waitForSelector("#solve:enabled",{timeout:5000});
  await panel.evaluate(()=>chrome.storage.local.set({mouse:false}));
  await quiz.bringToFront();
  const click=selector=>panel.locator(selector).evaluate(el=>el.click());
  await panel.goto("chrome-extension://"+id+"/options.html");
  await click("#check");
  await panel.waitForFunction(()=>!document.querySelector("#check").disabled);
  assert.match(await panel.locator("#connection").textContent(),/доступна/);
  await panel.goto("chrome-extension://"+id+"/panel.html"); await panel.waitForSelector("#solve:enabled",{timeout:5000});
  async function run(){
    await click("#solve");
    await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить", null,{timeout:250000});
    const status=await panel.locator("#status").textContent();
    console.log(status,await panel.locator("#hint").allTextContents());
    assert.equal(await panel.locator("#status").getAttribute("class"),"",status);
    assert.equal(cloud,0);
  }
  await run();
  if (!live) {
    assert.deepEqual(await panel.evaluate(()=>chrome.storage.session.get(["launched","released"])),
      {launched:true,released:true});
  }
  await quiz.locator("button").click();
  const score=await quiz.locator("output").textContent();
  console.log(score);
  await quiz.setContent('<h1 style="padding:80px">Сколько будет 6 × 7? Ответь цифрами.</h1>');
  await panel.evaluate(()=>chrome.storage.local.set({shot:true}));
  await run();
  assert.equal(await panel.locator("#hint").first().textContent(),"42");
  assert.equal(score,"Верно 6 из 6");
  if (!live) assert.equal(loads,2);
});

