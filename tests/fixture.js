import {cpSync, mkdtempDisposableSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

// Playwright routes tab requests but not workers in offscreen extension documents.
// In a disposable build relay model fetches to the test tab for interception.
export function mockBuild(t) {
  const tmp = mkdtempDisposableSync(path.join(tmpdir(),"quiz-extension-"));
  t.after(()=>tmp.remove());
  cpSync("extension",tmp.path,{recursive:true});
  const script=path.join(tmp.path,"model.js");
  writeFileSync(script,`
    self.fetch = (url, opts) => new Promise(resolve=>{
      const channel = new BroadcastChannel("quiz-test");
      channel.onmessage = ({data})=>{
        channel.close();
        resolve(new Response(data.body,{status:data.status}));
      };
      channel.postMessage({url,method:opts.method,headers:opts.headers,body:opts.body});
    });
  ` + readFileSync(script,"utf8"));
  return tmp.path;
}

export async function relay(panel) {
  await panel.addInitScript(()=>{
    if (!location.pathname.endsWith("/panel.html")) return;
    const channel=new BroadcastChannel("quiz-test");
    channel.onmessage=async({data})=>{
      if (!data.url) return;
      const response=await fetch(data.url,data);
      channel.postMessage({body:await response.text(),status:response.status});
    };
  });
}
