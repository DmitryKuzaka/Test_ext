import {solve} from "./api.js";
import {solveLocal} from "./ollama.js";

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
    const answers = local ? await solveLocal(groups,image,controller.signal,timeout) :
      await solve(groups,image,key,controller.signal);
    self.postMessage({answers});
  } catch (e) {
    const error = controller.signal.reason === "timeout" ? "Время ожидания истекло" :
      e instanceof TypeError ? (local ? "Проверьте Ollama" : "Нет связи с DeepSeek") : e.message;
    self.postMessage({error});
  } finally { clearTimeout(timer); }
};
