import {solve} from "./api.js";
import {solveLocal,preload,onDevice,configureModel,needsReasoning} from "./ollama.js";
import {research} from "./search.js";

const controller = new AbortController();
self.onmessage = async ({data})=>{
  if (data.type==="cancel") return controller.abort();
  const {groups,image,key,local} = data;
  let timer;
  function timeout() {
    clearTimeout(timer);
    timer = setTimeout(()=>controller.abort("timeout"),local ? 240000 : 120000);
  }
  try {
    timeout();
    if (local) configureModel(data.accurate && (!data.search ||
      needsReasoning(groups.map(q=>({question:q.question,sources:true})))),image);
    if (local && onDevice && data.prepare) {
      try { await preload(controller.signal); }
      catch (e) {
        if (!(e instanceof TypeError) || controller.signal.aborted) throw e;
        // Only a failed connection before any quiz data was sent can start Ollama.
        return self.postMessage({offline:true});
      }
    }
    function progress(batch,total,retry,thinking) {
      timeout();
      self.postMessage({stage:retry ? "retry" : thinking ? "thinking" : "solve",batch,total});
    }
    let tasks=groups;
    if (data.search && groups.length) {
      self.postMessage({stage:"search"});
      let warning="";
      tasks=await research(groups,data.webKey,controller.signal,message=>{warning=message;});
      self.postMessage({stage:"sources",count:tasks.filter(q=>q.sources).length,warning});
      if (local) configureModel(data.accurate && needsReasoning(tasks),image);
    }
    const answers = local ? await solveLocal(tasks,image,controller.signal,progress) :
      await solve(tasks,image,key,controller.signal);
    self.postMessage({answers});
  } catch (e) {
    const error = controller.signal.reason === "timeout" ? "Время ожидания истекло" :
      e instanceof TypeError ? (local ? (onDevice ? "Проверьте Ollama" : "Нет связи с сервером") : "Нет связи с DeepSeek") : e.message;
    self.postMessage({error});
  } finally { clearTimeout(timer); }
};
