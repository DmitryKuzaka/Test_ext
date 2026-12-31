import test from "node:test";
import assert from "node:assert/strict";
import {research,searchMode} from "../extension/search.js";

test("search stays on the configured sites and never includes local files",()=>{
  assert.equal(searchMode("https://onlinetestpad.com/test","testpad",""),"wiki");
  assert.equal(searchMode("https://obrazovaka.ru/test/","supported",""),"wiki");
  assert.equal(searchMode("https://obrazovaka.ru/test/","testpad",""),"");
  assert.equal(searchMode("https://obrazovaka.ru.example/test/","supported",""),"");
  assert.equal(searchMode("https://www.onlinetestpad.com/test","testpad","secret"),"web");
  assert.equal(searchMode("https://onlinetestpad.com.example/test","testpad",""),"");
  assert.equal(searchMode("https://other.example/","all",""),"wiki");
  assert.equal(searchMode("file:///C:/test","all",""),"");
  assert.equal(searchMode("https://onlinetestpad.com/test","off","secret"),"");
});

test("search uses fixed origins, no cookies, no private fields, deduplicated and bounded text",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    calls.push({url,opts});
    return Response.json({query:{pages:[{title:"Заголовок",extract:"<b>Текст</b>"+"x".repeat(1500)}]},
      results:[{title:"Сайт",content:"Результат"}]});
  });
  const q={question:"Назовите столицу Италии",fields:[{label:"private"}],image:"private"};
  const groups=[q,q,{question:"Ваш пароль?"},{question:"Email user@example.org"},
    {question:"https://example.org/key"},{question:"Номер +7 123 456 78 90"},{question:"2+2?"}];
  const signal=new AbortController().signal;
  const tasks=await research(groups,"",signal);
  assert.equal(calls.length,1);
  assert.equal(new URL(calls[0].url).origin,"https://ru.wikipedia.org");
  assert.equal(calls[0].opts.headers.Authorization,undefined);
  assert.equal(tasks[0].sources,tasks[1].sources);
  assert.equal(tasks[0].sources.length,900);
  assert.doesNotMatch(tasks[0].sources,/</);
  assert.equal(q.sources,undefined);
  assert.deepEqual(tasks.slice(2),groups.slice(2));
  const web=await research(groups,"test-key",signal);
  assert.equal(calls.length,2);
  assert.equal(calls[1].url,"https://ollama.com/api/web_search");
  assert.deepEqual(JSON.parse(calls[1].opts.body),{query:q.question,max_results:3});
  assert.equal(calls[1].opts.headers.Authorization,"Bearer test-key");
  assert.match(web[0].sources,/Результат/);
  for (const {url,opts} of calls) {
    assert.equal(opts.credentials,"omit");
    assert.equal(opts.redirect,"error");
    assert.equal(opts.referrerPolicy,"no-referrer");
    assert.doesNotMatch(url+opts.body,/private/);
  }
});

test("network failure allows local solving, Stop aborts lookup",async t=>{
  const groups=[{question:"Кто написал Евгения Онегина?"}];
  const controller=new AbortController();
  const mock=t.mock.method(globalThis,"fetch",async()=>{throw new TypeError("offline")});
  assert.deepEqual(await research(groups,"",controller.signal),groups);
  mock.mock.mockImplementation(async()=>new Response("",{status:401}));
  assert.deepEqual(await research(groups,"bad-key",controller.signal),groups);
  mock.mock.mockImplementation(async(url,{signal})=>{
    controller.abort();
    signal.throwIfAborted();
  });
  await assert.rejects(research(groups,"",controller.signal),{name:"AbortError"});
});

test("a rate limit preserves earlier sources and stops further requests",async t=>{
  let count=0;
  t.mock.method(globalThis,"fetch",async()=>++count===1 ?
    Response.json({results:[{title:"Заголовок",content:"Факт"}]}) : new Response("",{status:429}));
  const groups=["Столица Италии","Столица Франции","Столица Германии"].map(question=>({question}));
  const warnings=[];
  const answers=await research(groups,"test-key",new AbortController().signal,w=>warnings.push(w));
  assert.deepEqual(warnings,["Лимит поиска"]);
  assert.equal(count,2);
  assert.match(answers[0].sources,/Факт/);
  assert.deepEqual(answers.slice(1),groups.slice(1));
});

test("search falls back to shorter terms and ranks a passage after the introductory text",async t=>{
  const queries=[];
  t.mock.method(globalThis,"fetch",async url=>{
    const params=new URL(url).searchParams;
    queries.push(params.get("gsrsearch"));
    if (queries.length===1) return Response.json({query:{search:[]}});
    const extract="Вступление к статье. "+"Совершенно постороннее предложение. ".repeat(120)+
      "Главный персонаж по имени ТайноеИмя отправился в путешествие.";
    return Response.json({query:{pages:[{title:"Пример",extract}],search:[
      {title:"Пример",snippet:"Дубликат"},{title:"Другая статья",snippet:"Другая версия"}]}});
  });
  const [task]=await research([{question:"Как зовут персонажа из мультфильма «Пример»?",
    fields:[{label:"ТайноеИмя"}]}],"",new AbortController().signal);
  assert.deepEqual(queries,["Пример мультфильм","Пример"]);
  assert.match(task.sources,/ТайноеИмя/);
  assert.match(task.sources,/Другая версия/);
  assert.doesNotMatch(task.sources,/Дубликат/);
});
