import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync, mkdtempSync, unlinkSync, rmdirSync} from "node:fs";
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
  for(const [data,ok] of [[{ping:true},true],[{point:[60,30,800,600]},false],[{point:[-1,2,5,5]},false]]) {
    const r=request(origin,data);
    assert.equal(r.status,0);
    assert.equal(r.stdout.readUInt32LE(),r.stdout.length-4);
    assert.deepEqual(JSON.parse(r.stdout.subarray(4).toString()),{ok});
  }
});
