// Explicit live smoke test. No personal profile, no native cursor, no final submission.
import {createRequire} from "node:module";
import path from "node:path";
import assert from "node:assert/strict";
const {chromium}=createRequire(import.meta.url)("playwright");
const ctx=await chromium.launchPersistentContext("",{channel:"chrome",headless:true,
  serviceWorkers:"block",ignoreDefaultArgs:["--disable-extensions"],args:["--enable-unsafe-extension-debugging"]});
try {
  const c=await ctx.browser().newBrowserCDPSession();
  const {id}=await c.send("Extensions.loadUnpacked",{path:path.resolve("extension")});
  const quiz=ctx.pages()[0];
  await quiz.goto("https://obrazovaka.ru/test/yazyki-programmirovaniya-10-klass.html",{waitUntil:"domcontentloaded"});
  await quiz.locator(".question.active .checkAnswer").first().waitFor();
  await quiz.waitForTimeout(1400);
  await quiz.route("**/*",route=>route.abort());
  const questions=quiz.locator(".quizArea .questions > .question");
  assert.equal(await questions.count(),5);
  await quiz.evaluate(()=>{
    document.addEventListener("submit",e=>e.preventDefault(),true);
    document.addEventListener("click",e=>{
      if (e.target.closest(".checkAnswer,.nextQuestion") && e.target.closest(".question")===
          [...document.querySelectorAll(".quizArea .questions > .question")].at(-1)) {
        e.preventDefault();e.stopImmediatePropagation();
        document.body.dataset.finalAttempt="1";
      }
    },true);
  });
  const tab=(await c.send("Target.getTargets",{filter:[{type:"tab"}]})).targetInfos.find(t=>t.url===quiz.url());
  await c.send("Extensions.triggerAction",{id,targetId:tab.targetId});
  const panel=await ctx.newPage();
  await panel.goto("chrome-extension://"+id+"/panel.html");
  await panel.waitForSelector("#solve:enabled");
  await panel.evaluate(()=>chrome.storage.local.set({mouse:false}));
  await quiz.bringToFront();
  await panel.locator("#solve").evaluate(b=>b.click());
  let state,last="";
  for(let i=0;i<600;i++){
    await panel.waitForTimeout(500);
    state=await panel.evaluate(async()=>(await chrome.storage.session.get("view")).view);
    const status=JSON.stringify([state?.progress,state?.text,state?.sources,state?.searchWarning]);
    if (status!==last) console.log(last=status);
    if (state && !state.running) break;
  }
  console.log(await questions.evaluateAll(qs=>qs.map(q=>({
    answer:q.querySelector("input:checked")?.labels?.[0]?.innerText?.trim() || q.querySelector("input:checked")?.parentElement?.innerText?.trim(),
    status:q.className,review:q.innerText.split("\n").filter(l=>/правильный ответ/i.test(l))
  }))));
  assert.equal(await quiz.locator("[data-final-attempt]").count(),0);
  assert.equal(await quiz.locator(".question.active.complete.correctResponse").count(),4);
  assert.equal(await quiz.locator(".question.active:not(.complete) input:checked").count(),1);
  assert.match(await questions.last().locator("input:checked").evaluate(el=>el.labels[0].innerText),/Prolog/i);
  assert.match(state.text,/Готово/);
} finally { await ctx.close(); }
