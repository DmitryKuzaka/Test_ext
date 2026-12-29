import test from "node:test";
import assert from "node:assert/strict";
import {spawn,spawnSync} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:net";
import {readFileSync,writeFileSync,mkdtempDisposableSync,existsSync,copyFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {startOllama} from "../extension/startup.js";

function installPort(t,port) {
  const savedFetch=globalThis.fetch;
  t.after(()=>{delete globalThis.chrome; globalThis.fetch=savedFetch;});
  globalThis.chrome={runtime:{connectNative(name){
    assert.equal(name,"com.quiz.cursor");
    return port;
  }}};
  return savedFetch;
}

test("launch is fixed, waits for readiness, and releases only its own port",async t=>{
  let closed=0,send,tries=0;
  const port={
    onMessage:{addListener:fn=>{send=fn;}},
    onDisconnect:{addListener:()=>{}},
    postMessage:msg=>{assert.deepEqual(msg,{startOllama:true}); send({started:true});},
    disconnect:()=>{closed++;}
  };
  installPort(t,port);
  globalThis.fetch=async (url,opts)=>{
    assert.equal(url,"http://127.0.0.1:11434/api/show");
    assert.deepEqual(JSON.parse(opts.body),{model:"qwen3-vl:4b-instruct"});
    if (++tries===1) throw new TypeError("starting");
    return Response.json({capabilities:["vision"]});
  };
  const stop=await startOllama(new AbortController().signal);
  assert.equal(tries,2);
  assert.equal(closed,0);
  stop();
  assert.equal(closed,1);
  port.postMessage=()=>send({started:false,reason:"missing"});
  await assert.rejects(startOllama(new AbortController().signal),/Установите Ollama/);
  assert.equal(closed,2);
  port.postMessage=()=>{};
  const control=new AbortController();
  const pending=startOllama(control.signal);
  control.abort();
  await assert.rejects(pending,{name:"AbortError"});
  assert.equal(closed,3);
});

// Use a disposable build with a separate port. Never stop the user's Ollama.
if (process.env.QUIZ_LIVE==="1" && process.platform==="win32") {
  test("Windows starts a private Ollama on demand and releases it", {timeout:35000}, async t=>{
    const probe=createServer().listen(0,"127.0.0.1");
    await once(probe,"listening");
    const address="127.0.0.1:"+probe.address().port;
    probe.close();
    const dir=mkdtempDisposableSync(path.join(tmpdir(),"quiz-start-"));
    t.after(()=>dir.remove());
    const source=path.join(dir.path,"Host.cs"), exe=path.join(dir.path,"Host.exe");
    if (existsSync("native/models.txt")) copyFileSync("native/models.txt",path.join(dir.path,"models.txt"));
    const code=readFileSync("native/CursorHost.cs","utf8");
    assert.ok(code.includes("127.0.0.1:11434"));
    writeFileSync(source,code.replace("127.0.0.1:11434",address));
    const build=spawnSync(path.join(process.env.SystemRoot,"Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
      ["/nologo","/target:exe","/reference:System.Web.Extensions.dll","/out:"+exe,source]);
    assert.equal(build.status,0,build.stdout.toString());
    const {allowed_origins:[origin]}=JSON.parse(readFileSync("native/com.quiz.cursor.json","utf8"));
    const host=spawn(exe,[origin],{windowsHide:true});
    const exit=once(host,"close");
    let data=Buffer.alloc(0);
    const saved=installPort(t,{
      onMessage:{addListener:fn=>host.stdout.on("data",chunk=>{
        data=Buffer.concat([data,chunk]);
        if (data.length>=4 && data.length===data.readUInt32LE()+4) fn(JSON.parse(data.subarray(4)));
      })},
      onDisconnect:{addListener:fn=>host.on("close",fn)},
      postMessage:msg=>{
        const body=Buffer.from(JSON.stringify(msg)), size=Buffer.alloc(4);
        size.writeUInt32LE(body.length);
        host.stdin.write(Buffer.concat([size,body]));
      },
      disconnect:()=>host.stdin.end()
    });
    globalThis.fetch=(url,opts)=>saved(url.replace("127.0.0.1:11434",address),
      {...opts,headers:{...opts.headers,Origin:origin.slice(0,-1)}});
    try {
      const stop=await startOllama(new AbortController().signal);
      stop();
    } finally {
      host.stdin.end();
      await exit;
    }
    await assert.rejects(saved("http://"+address+"/api/version"),TypeError);
  });
}
