import test from "node:test";
import assert from "node:assert/strict";
import {solveLocal,configureModel,needsReasoning} from "../extension/ollama.js";

const groups=[
  {id:"q1",question:"Столица Италии?",fields:[
    {id:"f1",type:"radio",label:"Милан",set:1},
    {id:"f2",type:"radio",label:"Рим",set:1}]},
  {id:"q2",question:"6 × 7?",fields:[{id:"f3",type:"number",label:""}]}
];

test("use reasoning when evidence is missing or the question involves calculations or negation",()=>{
  assert.equal(needsReasoning(groups),true);
  const fact={question:"Столица Италии?",sources:"Рим — столица Италии."};
  assert.equal(needsReasoning([fact]),false);
  for (const question of ["Какой ответ НЕ подходит?","Сколько будет 12 × 6?","Вычислите площадь круга"]) {
    assert.ok(needsReasoning([fact,{...fact,question}]));
  }
});

test("never fill from truncated reasoning or silently retry without reasoning",async t=>{
  configureModel(true,false);
  t.after(()=>configureModel(false,false));
  const calls=mock(t,()=>({done_reason:"length",message:{content:'{"q1":"Рим"}'}}));
  await assert.rejects(solveLocal(groups,null,new AbortController().signal,()=>{}),/не закончила/);
  assert.equal(calls.length,1);
});

test("reasoning only for text, fall back to vision Instruct when 8B is absent",async t=>{
  t.after(()=>configureModel(false,false));
  const calls=mock(t,n=>n===2 ? new Response("",{status:404}) : {message:{content:'{"q1":"Рим"}'}});
  for (const image of [null,null,"data:image/jpeg;base64,AAAA"]) {
    configureModel(true,image);
    await solveLocal([groups[0]],image,new AbortController().signal,()=>{});
  }
  assert.deepEqual(calls.map(c=>[c.model,c.think]),[
    ["qwen3:8b",true],["qwen3:8b",true],["qwen3-vl:4b-instruct",false],["qwen3-vl:4b-instruct",false]]);
});

function mock(t,respond) {
  const saved=globalThis.fetch;
  t.after(()=>{globalThis.fetch=saved;});
  const calls=[];
  globalThis.fetch=async (url,options)=>{
    assert.ok(url.startsWith("http://127.0.0.1:11434/"));
    const body=JSON.parse(options.body);
    calls.push(body);
    const result=respond(calls.length);
    return result instanceof Response ? result : Response.json(result);
  };
  return calls;
}

test("incomplete output is discarded and the retry is checked against the original fields",async t=>{
  const calls=mock(t,n=> n===1 ?
    {done_reason:"length",message:{content:'{"q1":["f1"],"q2":"12"}'}} :
    {done_reason:"stop",message:{content:'{"answers":[{"id":"q1","answer":"Рим","choices":["f2"]},{"id":"q2","answer":"42","choices":[]}]}'}} );
  const answers=await solveLocal(groups,null,new AbortController().signal,()=>{});
  assert.equal(calls.length,2);
  assert.equal(calls[0].think,false);
  assert.deepEqual(calls[0].format.properties.q1.items.enum,["f1","f2"]);
  assert.notDeepEqual(calls[0].format,calls[1].format);
  assert.deepEqual(answers.map(a=>a.actions),[[{field:"f2",value:true}],[{field:"f3",value:"42"}]]);
});

test("the original model can retry a truncated chat with the option label",async t=>{
  const legacy=await import("../extension/ollama.js?legacy");
  const calls=mock(t,n=>n===1 ? new Response(null,{status:404}) :
    n===2 ? {done:true} : n===3 ? {done_reason:"length"} : {message:{content:'{"q1":"Рим"}'}});
  const {signal}=new AbortController();
  await legacy.preload(signal);
  const answers=await legacy.solveLocal(groups.slice(0,1),null,signal,()=>{});
  assert.equal(calls[1].model,"qwen3-vl:4b");
  assert.deepEqual(calls[3].format.properties.q1.enum,["Милан","Рим"]);
  assert.equal(answers[0].actions[0].field,"f2");
});

test("a malformed number retries only that question and retains the valid choice",async t=>{
  const calls=mock(t,n=>({message:{content:n===1 ? '{"q1":["f2"],"q2":"].(42"}' :
    '{"answers":[{"id":"q2","answer":"42","choices":[]}]}'}}));
  const answers=await solveLocal(groups,null,new AbortController().signal,()=>{});
  assert.equal(calls[0].format.properties.q2.type,"number");
  assert.deepEqual(JSON.parse(calls[1].messages[1].content).map(q=>q.id),["q2"]);
  assert.deepEqual(answers.map(a=>a.answer),["Рим","42"]);
});

test("a copy of the question is never entered as a text answer",async t=>{
  const calls=mock(t,n=>({message:{content:n===1 ? '{"q1":"Столица Италии?"}' :
    '{"answers":[{"id":"q1","answer":"Рим","choices":[]}]}'}}));
  const [answer]=await solveLocal([{...groups[0],fields:[{type:"text",id:"a"}]}],null,new AbortController().signal,()=>{});
  assert.equal(calls.length,2);
  assert.equal(answer.actions[0].value,"Рим");
});

test("invalid answers never trigger more than one retry or a foreign click",async t=>{
  const calls=mock(t,n=>({message:{content:n===1 ? "{" : '{"q1":["#submit"],"q2":"42"}'}}));
  await assert.rejects(solveLocal(groups,null,new AbortController().signal,()=>{}),/двух попыток/);
  assert.equal(calls.length,2);
});

test("manual cancellation during generation prevents retries",async t=>{
  const abort=new AbortController();
  const calls=mock(t,()=>{abort.abort();return {done_reason:"length"};});
  await assert.rejects(solveLocal(groups,null,abort.signal,()=>{}),{name:"AbortError"});
  assert.equal(calls.length,1);
});

test("Ollama access problems do not trigger another model request",async t=>{
  const calls=mock(t,()=>new Response(null,{status:403}));
  await assert.rejects(solveLocal(groups,null,new AbortController().signal,()=>{}),/запретила доступ/);
  assert.equal(calls.length,1);
});
