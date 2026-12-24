import test from "node:test";
import assert from "node:assert/strict";
import {durationFor, moveSystemCursor} from "../extension/cursor.js";

test("speed stays in range and defaults to two seconds",()=>{
  assert.equal(durationFor(),2000);
  assert.equal(durationFor(-1),4000);
  assert.equal(durationFor(37),400);
  for (let i=0;i<=36;i++) assert.equal(durationFor(i),4000-i*100);
});

test("cursor waits for Windows, rejects old helpers and disconnects on stop",async t=>{
  let reply, disconnected, request, closed=0;
  globalThis.chrome={runtime:{connectNative(name){
    assert.equal(name,"com.quiz.cursor");
    return {
      onMessage:{addListener:fn=>{reply=fn;}},
      onDisconnect:{addListener:fn=>{disconnected=fn;}},
      postMessage:data=>{request=data;},
      disconnect:()=>{closed++;}
    };
  }}};
  t.after(()=>{delete globalThis.chrome;});
  const control=new AbortController();
  const point=[120,80,900,700];
  const move=()=>moveSystemCursor(point,5,control.signal);
  const first=move();
  assert.deepEqual(request,{target:point,durationMs:3500,background:true});
  reply({ok:true,version:2});
  await first;
  const outdated=move();
  reply({ok:true});
  await assert.rejects(outdated,/Install.cmd/);
  const interrupted=move();
  reply({ok:false,reason:"interrupted",version:2});
  await assert.rejects(interrupted,/остановлено/);
  const lost=move();
  disconnected();
  await assert.rejects(lost,/отключился/);
  const pending=move();
  control.abort();
  await assert.rejects(pending,{name:"AbortError"});
  reply({ok:true,version:2});
  assert.equal(closed,5);
  assert.throws(move,{name:"AbortError"});
});
