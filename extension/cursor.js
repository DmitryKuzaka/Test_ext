export const defaultSpeed = 20;

export function durationFor(speed) {
  const level = Number.isInteger(speed) ? Math.min(36,Math.max(0,speed)) : defaultSpeed;
  return 4000 - level*100;
}

const install = "Обновите компонент курсора через native/Install.cmd";
const messages = {
  focus:"Верните окно Chrome на передний план",
  viewport:"Не найдена область теста. Разверните Chrome и повторите.",
  moved:"Окно переместилось. Запустите Квиз снова.",
  interrupted:"Движение курсора остановлено",
  outside:"Поле за пределами окна",
  cursor:"Windows не разрешила переместить курсор"
};

export function moveSystemCursor(point,speed,signal) {
  signal.throwIfAborted();
  const durationMs = durationFor(speed);
  return new Promise((resolve,reject)=>{
    const port = chrome.runtime.connectNative("com.quiz.cursor");
    const timeout = setTimeout(()=>finish(new Error("Курсор не отвечает")),durationMs+4000);
    const cancel = ()=>finish(signal.reason);
    let done = false;
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort",cancel);
      port.disconnect();
      if (error) reject(error);
      else resolve();
    }
    port.onDisconnect.addListener(()=>{
      // Read lastError even when Chrome closed the port after a stop request.
      const error = chrome.runtime.lastError;
      if (!done) finish(new Error(error ? install : "Компонент курсора отключился"));
    });
    port.onMessage.addListener(result=>{
      if (result?.ok && result.version === 2) finish();
      else finish(new Error(messages[result?.reason] || install,{cause:result?.reason}));
    });
    signal.addEventListener("abort",cancel,{once:true});
    // Older hosts do not recognize target, so they cannot perform a fast move.
    try { port.postMessage({target:point,durationMs,background:true}); }
    catch { finish(new Error(install)); }
  });
}
