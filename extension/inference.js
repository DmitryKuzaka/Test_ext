// Run only while a model is answering. Closing the popup does not close this document.
let worker;
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if (sender.url !== chrome.runtime.getURL("worker.js")) return;
  if (message.type==="cancel") {
    worker?.postMessage({type:"cancel"});
    return;
  }
  if (message.type!=="ask") return;
  worker = new Worker("model.js",{type:"module"});
  const keepAlive = setInterval(()=>chrome.runtime.sendMessage({type:"working"}).catch(()=>{}),15000);
  function finish(data) {
    clearInterval(keepAlive);
    worker.terminate();
    worker = null;
    reply(data);
  }
  worker.onmessage = ({data})=>{
    if (data.stage) {
      chrome.runtime.sendMessage({type:"working",...data}).catch(()=>{});
      return;
    }
    finish(data);
  };
  worker.onerror = ()=>finish({error:"Ошибка запуска модели"});
  worker.postMessage(message);
  return true;
});
