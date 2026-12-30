import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync, mkdtempSync, unlinkSync, rmdirSync, writeFileSync} from "node:fs";
import path from "node:path";
import {tmpdir} from "node:os";

test("Windows helper accepts ping, refuses unknown clients and missing window", {skip:process.platform!=="win32"},t=>{
  const dir=mkdtempSync(path.join(tmpdir(),"quiz-host-"));
  const exe=path.join(dir,"QuizCursor.exe");
  const result=spawnSync(path.join(process.env.SystemRoot,"Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    ["/nologo","/target:exe","/reference:System.Web.Extensions.dll","/out:"+exe,path.resolve("native/CursorHost.cs")]);
  assert.equal(result.status,0,result.stdout?.toString());
  t.after(()=>{ unlinkSync(exe); rmdirSync(dir); });
  const {allowed_origins:[origin]}=JSON.parse(readFileSync("native/com.quiz.cursor.json","utf8"));
  function request(client,data) {
    const message=Buffer.from(JSON.stringify(data));
    const size=Buffer.alloc(4);
    size.writeUInt32LE(message.length);
    return spawnSync(exe,[client,"--parent-window=0"],{input:Buffer.concat([size,message])});
  }
  assert.equal(request("chrome-extension://other/",{ping:true}).status,1);
  for(const [data,reason] of [
    [{ping:true},null],
    [{target:[60,30,800,600],durationMs:2000},"focus"],
    [{target:[-1,2,5,5],durationMs:2000},"outside"],
    [{target:[60,30,800,600],durationMs:0},"outside"],
    [{target:[60,30,800,600],durationMs:5000},"outside"]
  ]) {
    const r=request(origin,data);
    assert.equal(r.status,0);
    assert.equal(r.stdout.readUInt32LE(),r.stdout.length-4);
    assert.deepEqual(JSON.parse(r.stdout.subarray(4).toString()),{ok:reason===null,reason,version:2});
  }
  const harness=path.join(dir,"Timing.cs");
  writeFileSync(harness,`
    using System;
    using System.Diagnostics;
    class Timing {
      static void Main() {
        if (CursorHost.StopRequested(0,0) || !CursorHost.StopRequested(-32768,0) ||
            !CursorHost.StopRequested(0,-32768)) throw new Exception();
        foreach (var ms in new int[]{400,2000,4000}) {
          int steps=0, x=1000, y=0;
          var clock=Stopwatch.StartNew();
          var result=CursorHost.Glide(x,y,0,500,ms,(prevX,prevY,nextX,nextY)=>{
            if (prevX!=x || prevY!=y || nextX>x || nextY<y) throw new Exception();
            steps++; x=nextX; y=nextY;
            return null;
          });
          if (result!=null || x!=0 || y!=500 || steps<5) throw new Exception();
          Console.WriteLine(clock.ElapsedMilliseconds);
        }
        int n=0;
        var reason=CursorHost.Glide(0,0,250,10,2000,(a,b,c,d)=>++n==3 ? "stop" : null);
        if (reason!="stop" || n!=3) throw new Exception();
      }
    }`);
  // The timing harness records coordinates only.
  const build=spawnSync(path.join(process.env.SystemRoot,"Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    ["/nologo","/target:exe","/main:Timing","/reference:System.Web.Extensions.dll","/out:"+exe,path.resolve("native/CursorHost.cs"),harness]);
  unlinkSync(harness);
  assert.equal(build.status,0,build.stdout.toString());
  const timed=spawnSync(exe,[],{timeout:15000});
  assert.equal(timed.status,0);
  const times=timed.stdout.toString().trim().split(/\s+/).map(Number);
  console.log("Cursor timings (ms)",times);
  for (const [i,ms] of [400,2000,4000].entries()) assert.ok(times[i]>=ms && times[i]<ms+700);
});
