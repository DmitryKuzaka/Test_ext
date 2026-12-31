import test from "node:test";
import assert from "node:assert/strict";
import {loopOutput} from "../extension/loops.js";
import {solveLocal} from "../extension/ollama.js";

const sample=code=>({id:"q1",fields:[{id:"f1",type:"text"}],question:"Что выведет программа?\n"+code});
test("evaluate limited loop output and reject unsupported code",async()=>{
  const group=sample("z = 3\nfor j in range(2, 8, 2):\n    z = z + j\nprint(z)");
  assert.equal(loopOutput(group),"15");
  assert.equal((await solveLocal([group],null,new AbortController().signal))[0].actions[0].value,"15");
  assert.equal(loopOutput(sample("n=1\nfor j in range(5,1,-1):\nn*=j\nprint(n)")),"120");
  for (const s of ["  print(n)","  n=foo()","  n=window.test","  n=1/0"]) {
    assert.equal(loopOutput(sample("n=1\nfor j in range(3):\n"+s+"\nprint(n)")),undefined);
  }
  assert.equal(loopOutput(sample("n=1\nfor j in range(2):\n  n+=1\n  print(n)")),undefined);
  assert.equal(loopOutput(sample("n=1\nfor j in range(99999999):\n  n+=1\nprint(n)")),undefined);
});
