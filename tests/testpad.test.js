import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {scanPage,useField,advanceQuiz} from "../extension/page.js";
const {chromium}=createRequire(import.meta.url)("playwright");

test("Online Test Pad recognises progress, choices and blanks, never submits the last question",async t=>{
  const browser=await chromium.launch({channel:"chrome",headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route("https://quiz.test/**",r=>r.fulfill({body:"<body></body>",contentType:"text/html"}));
  await page.goto("https://quiz.test/");
  async function load(content,count=1) {
    await page.setContent(`<form id="testform" onsubmit="return false">
      <div class="otp-item-view-page"><div class="otp-item-view-question">
        <div class="otp-item-view-prbar"><span class="text">${count} из 3</span></div>
        <div class="qcontainer">${content}</div>
      </div></div>
      <input type="submit" id="btnNext" value="Далее" onclick="document.title='next'">
      <input type="submit" id="btnFinish" value="Завершить" onclick="document.title='sent'">
    </form>`);
    await page.addScriptTag({content:"window.useQuiz="+useField.toString()+";window.nextQuiz="+advanceQuiz.toString()});
    return page.evaluate(scanPage,"token");
  }
  const use=(field,value,prepare)=>page.evaluate(([field,value,prepare])=>
    window.useQuiz("token",{field,value},prepare),[field,value,prepare]);
  const next=click=>page.evaluate(click=>window.nextQuiz("token",[{field:"f2",value:true}],click),click);
  const normal=await load(`<span class="qtext">Какой цвет?</span>
    <div><label class="otp-input"><input type="radio" name="ans">Красный</label>
    <label class="otp-input"><input type="radio" name="ans">Синий</label></div>`);
  assert.deepEqual(normal.progress,[1,3]);
  assert.equal(normal.groups[0].question,"Какой цвет?");
  assert.deepEqual(normal.groups[0].fields.map(f=>f.label),["Красный","Синий"]);
  const box=await page.locator("input[type=radio]").last().boundingBox();
  const [x,y]= (await use("f2",true,true)).point;
  assert.equal(x,Math.round(box.x+box.width+4));
  assert.ok(y>box.y && y<box.y+box.height);
  assert.ok((await use("f2",true,false)).ok);
  assert.equal((await next(false)).kind,"next");
  assert.equal((await next(true)).clicked,"next");
  assert.equal(await page.title(),"next");
  await load(`<span class="qtext">Выберите цвет</span>
    <label class="otp-input" style="display:block;width:500px">
    <input type="checkbox" hidden><i class="indicator" aria-hidden="true"
    style="display:inline-block;width:16px;height:16px"></i>Красный</label>`);
  const icon=await page.locator(".indicator").boundingBox();
  assert.equal((await use("f1",true,true)).point[0],Math.round(icon.x+icon.width+4));
  await page.locator(".indicator").evaluate(el=>el.style.marginLeft="40px");
  assert.ok((await use("f1",true,false)).skipped);
  const blanks=await load('<div class="fillinblank-contrainer">Назовите числа <input> и <input></div>',2);
  assert.equal(blanks.groups.length,2);
  assert.match(blanks.groups[1].question,/Назовите числа ___ и ___ .*2 из 2/);
  const menu=await load(`<div class="fillinblank-contrainer">Выберите число
    <span class="otp-inter-dict">
      <span class="container" style="display:none">
        <input type="radio" id="a" name="n"><label for="a">Один</label>
        <input type="radio" id="b" name="n"><label for="b">Два</label>
      </span>
      <span class="lbl" onclick="this.previousElementSibling.style.display='inline'">___</span>
    </span></div>`,3);
  assert.deepEqual(menu.groups[0].fields.map(f=>f.label),["Один","Два"]);
  assert.ok((await use("f2",true,true)).point);
  assert.ok((await use("f2",true,false)).opened);
  assert.ok((await use("f2",true,true)).point);
  assert.ok((await use("f2",true,false)).ok);
  assert.ok((await next(false)).last);
  assert.ok((await next(true)).last);
  assert.equal(await page.title(),"");
  const code=await load('<pre class="qtext">Что выведет программа?\nx = 5\nfor j in range(2):\n    x += 2\nprint(x)</pre><input type="text">');
  assert.match(code.groups[0].question,/\n    x \+= 2\nprint/);
});
