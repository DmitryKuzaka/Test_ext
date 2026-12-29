import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import path from "node:path";
import {mkdtempDisposableSync} from "node:fs";
import {tmpdir} from "node:os";
import {scanPage,useField} from "../extension/page.js";
import {mockBuild,relay} from "./fixture.js";
const {chromium} = createRequire(import.meta.url)("playwright");

const answers = [
  ["Меркурий", [2,true]],
  ["2 и 17", [4,true], [5,false], [6,true]],
  ["Рим", [7,"Рим"]],
  ["96", [8,"96"]],
  ["Азот", [9,2]],
  ["apple", [10,"apple"]]
].map(([answer,...actions],i)=>({
  id:"q"+(i+1), answer, why:"Проверочный ответ",
  actions:actions.map(([id,value])=>({field:"f"+id,value}))
}));

test("Chrome extension against a local quiz and mocked API", {timeout:45000}, async t=>{
  const profile=mkdtempDisposableSync(path.join(tmpdir(),"quiz-browser-"));
  const build=mockBuild(t);
  const launch=()=>chromium.launchPersistentContext(profile.path,{
    channel:"chrome", headless:true, ignoreDefaultArgs:["--disable-extensions"],
    args:["--enable-unsafe-extension-debugging"]
  });
  let ctx;
  t.after(async()=>{ await ctx?.close(); profile.remove(); });
  ctx=await launch();
  const first=await ctx.browser().newBrowserCDPSession();
  const extension=await first.send("Extensions.loadUnpacked",{path:build});
  const setup=ctx.pages()[0];
  await setup.goto("chrome-extension://"+extension.id+"/options.html");
  await setup.waitForFunction(()=>!!document.querySelector("#duration").value);

  assert.equal(await setup.locator("#duration").textContent(),"2,0 с на переход");
  await setup.locator("#speed").press("Home");
  assert.equal(await setup.locator("#duration").textContent(),"4,0 с на переход");
  await setup.locator("#speed").press("End");
  assert.equal(await setup.locator("#duration").textContent(),"0,4 с на переход");
  await setup.locator("#speed").press("Home");
  if (process.env.PREVIEW) await setup.locator("main").screenshot({path:"tests/settings.png"});
  assert.equal(await setup.locator("#provider").inputValue(),"local");
  await setup.locator("#provider").selectOption("deepseek");
  await setup.locator("#key").fill("sk-fake-key-for-local-test");
  await setup.locator("#save").click();
  await setup.locator("#forget").waitFor();
  assert.equal(await setup.locator("#key").inputValue(),"");
  assert.deepEqual(await setup.evaluate(()=>chrome.storage.session.get("key")),{});
  await ctx.close();
  ctx=await launch();
  const c=await ctx.browser().newBrowserCDPSession();
  const {id}=await c.send("Extensions.loadUnpacked",{path:build});
  assert.equal(id,"bhhlhoabkoepfkfjkmnnmfdbjpeombkk");
  const quiz=ctx.pages()[0];
  await quiz.route("https://quiz.test/**",r=>r.fulfill({path:"demo.html"}));
  await quiz.goto("https://quiz.test/");
  const tab=(await c.send("Target.getTargets",{filter:[{type:"tab"}]})).targetInfos.find(t=>t.type==="tab");
  await c.send("Extensions.triggerAction",{id,targetId:tab.targetId});
  // Headless Chrome has no visible side bar. Open its extension document in a background tab.
  const panel=await ctx.newPage();
  await relay(panel);
  const errors=[];
  panel.on("pageerror",err=>errors.push(err.message));
  let calls=0, parts, authorization, mode="normal";
  await ctx.route("https://api.deepseek.com/**", async route=>{
    calls++;
    const req=route.request();
    authorization=await req.headerValue("authorization");
    parts=req.postDataJSON().messages[1].content;
    if (mode==="401") return route.fulfill({status:401,body:""});
    const output=mode==="screen" ? [{id:"screen",question:"2+2",answer:"4",actions:[]}] : answers;
    await route.fulfill({json:{choices:[{message:{content:JSON.stringify({answers:output})}}]}});
  });
  await panel.goto("chrome-extension://"+id+"/panel.html"); await panel.waitForSelector("#solve:enabled",{timeout:5000});
  await panel.setViewportSize({width:365,height:810});
  await panel.evaluate(()=>chrome.storage.local.set({mouse:false}));
  await quiz.bringToFront();
  panel.setDefaultTimeout(12000);
  const click=selector=>panel.locator(selector).evaluate(el=>el.click());
  const run=async selector=>{
    await click(selector);
    await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить");
    assert.deepEqual(errors,[]);
    const status=await panel.locator("#status").innerText();
    if (mode!=="401") assert.equal(await panel.locator("#status").getAttribute("class"),"",status);
    return status;
  };
  if (process.env.PREVIEW) await panel.screenshot({path:"tests/setup.png"});
  assert.equal(await panel.locator("button").count(),1);
  await panel.evaluate(()=>chrome.storage.local.set({mouse:false}));
  await quiz.bringToFront();
  await run("#solve");
  assert.equal(calls,1);
  assert.equal(authorization,"Bearer sk-fake-key-for-local-test");
  assert.equal(parts.length,1);
  const {groups}=JSON.parse(parts[0].text);
  assert.equal(groups.length,6);
  assert.deepEqual(groups[0].fields.map(f=>f.label),["Венера","Меркурий","Марс"]);
  assert.deepEqual(groups[4].fields[0].options,[{index:1,label:"Кислород"},{index:2,label:"Азот"}]);
  assert.equal(await quiz.locator("input:checked").count(),3);
  assert.equal(await quiz.locator("output").textContent(),"");
  await quiz.locator("input[type=text]").fill("Вручную");
  await click("#solve");
  await panel.waitForFunction(()=>document.querySelector("#solve").textContent==="Запустить");
  assert.equal(await quiz.locator("input[type=text]").inputValue(),"Вручную");
  assert.equal(calls,1);
  await panel.evaluate(async()=>{
    const store=chrome.storage.local;
    await store.remove(Object.keys(await store.get(null)).filter(k=>k.startsWith("quiz:")));
    await store.set({shot:true});
  });
  await quiz.reload();
  const result=await run("#solve");
  assert.match(result,/Готово/);
  assert.match(parts[1].image_url.url,/^data:image\/jpeg;base64,/);
  assert.equal(await quiz.locator("output").textContent(),"");
  await quiz.locator("button").click();
  assert.equal(await quiz.locator("output").textContent(),"Верно 6 из 6");
  await quiz.locator("legend").first().evaluate(el=>el.textContent="Другое задание");
  mode="401";
  assert.match(await run("#solve"),/Проверьте API-ключ/);
  mode="screen";
  await quiz.setContent("<h1>2+2</h1>");
  await run("#solve");
  assert.equal(await panel.locator("#hint").textContent(),"4");

  assert.equal(calls,4);
  await panel.goto("chrome-extension://"+id+"/options.html");
  await panel.waitForFunction(()=>!!document.querySelector("#duration").value);
  assert.equal(await panel.locator("#duration").textContent(),"4,0 с на переход");
  await click("#forget");
  await panel.locator("#forget").waitFor({state:"hidden"});
  assert.deepEqual(await panel.evaluate(()=>chrome.storage.local.get("key")),{});
  await panel.goto("chrome-extension://"+id+"/panel.html"); await panel.waitForSelector("#solve:enabled",{timeout:5000});
  await click("#solve");
  await panel.waitForFunction(()=>document.querySelector("#status").textContent.includes("Сохраните ключ"));
  assert.equal(calls,4);
  await quiz.setContent(`
    <div class="formulation"><div class="qtext">Сколько будет 3 + 3?</div>
      <fieldset><legend>Выберите один вариант</legend>
      <input type="radio" name="a"> 6<br><input type="radio" name="a"> 7</fieldset>
    </div>
    <div role="listitem"><div role="heading">Цвет неба?</div>
      <div role="radiogroup"><div role="radio" aria-checked="false" onclick="this.setAttribute('aria-checked','true')">Синий</div>
      <div role="radio" aria-checked="false">Красный</div></div>
    </div>
    <div class="question"><h2>Планета?</h2>
      <label><input hidden type="checkbox">Марс</label>
      <label><input type="checkbox">Юпитер</label>
    </div>
    <input type="password"><input type="text" name="username">
    <label><input type="checkbox">Даю согласие на обработку данных</label>
    <input disabled type="text"><input type="hidden" value="hidden">
  `);
  const scan=await quiz.evaluate(scanPage,"token");
  assert.equal(scan.groups.length,3);
  assert.equal(scan.sensitive,true);
  assert.equal(scan.groups[0].question,"Сколько будет 3 + 3?");
  assert.deepEqual(scan.groups[0].fields.map(f=>f.label),["6","7"]);
  assert.equal(scan.groups[1].question,"Цвет неба?");
  const use=field=>quiz.evaluate(([fn,field])=>window[fn]("token",{field,value:true},false),["quizUse",field]);
  await quiz.addScriptTag({content:"window.quizUse="+useField.toString()});
  assert.equal((await use("f3")).ok,true);
  assert.equal((await use("f5")).ok,true);
  assert.equal((await use("f6")).ok,true);
  await quiz.locator(".qtext").evaluate(el=>el.textContent="Другое задание");
  assert.equal((await use("f1")).skipped,true);
  assert.deepEqual(errors,[]);
});


