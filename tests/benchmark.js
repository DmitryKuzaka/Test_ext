// Opt-in live evaluation. Only public trivia goes to the search provider.
import {createRequire} from "node:module";
import path from "node:path";
import {solveLocal,configureModel} from "../extension/ollama.js";

const examples=process.argv.includes("--logic") ? [
  ["У Пети вдвое больше яблок, чем у Оли. Вместе у них 27 яблок. Сколько яблок у Пети?","18"],
  ["Какое число НЕ является простым?","91","89","91","97"],
  ["Сколько минут пройдёт от 23:47 до 00:16 следующих суток?","29"],
  ["Число увеличили на 20 процентов, а затем уменьшили на 20 процентов. Какая доля исходного числа осталась?","96%","100%","104%","96%"],
  ["За пять минут пять станков делают пять деталей. За сколько минут сто таких станков сделают сто деталей?","5"],
  ["Сколько нулей в конце десятичной записи факториала 25?","6"],
  ["Сколько целых чисел от 1 до 250 включительно делятся на 3 или на 5, но не на оба числа?","101"],
  ["Улитка поднимается по столбу высотой 22 метра. Днём она поднимается на 5 метров, ночью сползает на 3. На какой день она впервые достигнет вершины?","10"],
  ["Сколько существует трёхзначных чисел с различными цифрами, если можно использовать только цифры 0, 1, 2, 3, 4?","48"],
  ["В классе 12 девочек и 8 мальчиков. Сколькими способами можно выбрать тройку, в которой ровно две девочки?","528"]
] : process.argv.includes("--general") ? [
  ["В каком году произошла Куликовская битва?","1380"],
  ["Какая планета имеет самую высокую температуру поверхности в Солнечной системе?","Венера","Меркурий","Венера","Марс"],
  ["Какой химический элемент обозначается символом W?","Вольфрам"],
  ["Кто написал роман «Отцы и дети»?","Тургенев"],
  ["Какая столица Австралии?","Канберра","Сидней","Канберра","Мельбурн"],
  ["Как называется самая глубокая точка Мирового океана?","Бездна Челленджера","Бездна Челленджера","Жёлоб Тонга","Байкал"],
  ["Сколько рёбер у куба?","12"],
  ["Какой газ составляет основную часть атмосферы Марса?","Углекислый газ","Кислород","Азот","Углекислый газ"]
] : [
  ["Как звали крысу старухи Шапокляк?","Лариска"],
  ["Как звали попугая из мультфильма «Возвращение блудного попугая»?","Кеша", "Пушок","Кеша","Матроскин"],
  ["В каком году вышел первый выпуск мультсериала «Ну, погоди!»?","1969"],
  ["Как звали мамонта из мультфильма «Ледниковый период»?","Мэнни","Диего","Сид","Мэнни"],
  ["Как звали друга Чипа и Дейла, который любил сыр?","Рокфор","Вжик","Рокфор","Гайка"],
  ["Кто написал книгу «Приключения Незнайки и его друзей»?","Носов"],
  ["Какой герой стал мужем принцессы Фионы?","Шрек","Король","Осёл","Шрек","Принц"],
  ["Сколько попугаев в удаве?","38"]
];
let score=0;
const started=Date.now();
let ctx,panel;
if (process.argv.includes("--search")) {
  const {chromium}=createRequire(import.meta.url)("playwright");
  ctx=await chromium.launchPersistentContext("",{channel:"chrome",headless:true,
    ignoreDefaultArgs:["--disable-extensions"],args:["--enable-unsafe-extension-debugging"]});
  const c=await ctx.browser().newBrowserCDPSession();
  const {id}=await c.send("Extensions.loadUnpacked",{path:path.resolve("extension")});
  panel=ctx.pages()[0];
  await panel.goto("chrome-extension://"+id+"/options.html");
}
const think=process.argv.includes("--think");
if (think && !(await (await fetch("http://127.0.0.1:11434/api/tags")).json()).models.some(m=>m.name==="qwen3:8b"))
  throw Error("Install qwen3:8b before comparing models");
configureModel(think,false);
for (const [question,expected,...labels] of examples) {
  const fields=labels.length ? labels.map((label,i)=>({id:"f"+i,type:"radio",label,set:1})) :
    [{id:"f0",type:isNaN(+expected)?"text":"number",label:""}];
  const signal=AbortSignal.timeout(100000);
  const start=Date.now();
  const raw=[{id:"q1",question,fields}];
  const groups=panel ? await panel.evaluate(async raw=>
    (await import("./search.js")).research(raw,"",AbortSignal.timeout(20000)),raw) : raw;
  try {
    const [item]=await solveLocal(groups,null,signal,()=>{});
    const ok=labels.length ? item.actions[0]?.field==="f"+labels.indexOf(expected) : !isNaN(+expected) ? Number(item.answer)===Number(expected) :
      item.answer.toLowerCase().includes(expected.toLowerCase());
    score+=Number(ok);
    console.log(expected,item.answer,ok,groups[0].sources?.length || 0,Date.now()-start);
  } catch(e) { console.log(expected,e.message); }
}
console.log("Score",score,examples.length,"elapsed (ms)",Date.now()-started);
await ctx?.close();
