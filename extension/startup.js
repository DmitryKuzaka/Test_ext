import {checkOllama,onDevice} from "./ollama.js";

const install = "Запустите Ollama или обновите компонент через native/Install.cmd";

// Keep the native port open only for this run. No executable, arguments,
// question text or server address are accepted by the launcher.
export async function startOllama(signal) {
  signal.throwIfAborted();
  if (!onDevice) throw Error("Нет связи с сервером модели");
  const port = chrome.runtime.connectNative("com.quiz.cursor");
  const closed = new AbortController();
  const deadline = AbortSignal.timeout(20000);
  const pending = AbortSignal.any([signal,closed.signal,deadline]);
  const close = ()=>port.disconnect();
  try {
    await new Promise((resolve,reject)=>{
      pending.addEventListener("abort",()=>reject(pending.reason),{once:true});
      port.onDisconnect.addListener(()=>{
        const error = chrome.runtime.lastError;
        closed.abort(Error(error ? install : "Ollama завершила работу"));
      });
      port.onMessage.addListener(reply=>{
        if (reply?.started) resolve();
        else reject(Error(reply?.reason === "missing" ? "Установите Ollama для Windows" : install));
      });
      port.postMessage({startOllama:true});
    });
    for (;;) {
      pending.throwIfAborted();
      try {
        await checkOllama(pending);
        pending.throwIfAborted();
        return close;
      } catch (e) {
        if (!(e instanceof TypeError)) throw e;
        await new Promise(resolve=>setTimeout(resolve,300));
      }
    }
  } catch (error) {
    close();
    if (deadline.aborted) throw Error("Ollama не успела запуститься");
    throw error;
  }
}
