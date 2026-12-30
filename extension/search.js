// All endpoints are fixed. Neither page text nor the model can request URLs.
export function searchMode(url,scope,webKey) {
  const {protocol,hostname}=new URL(url);
  if (protocol!=="https:" && protocol!=="http:") return "";
  if (scope!=="all" && !(scope==="testpad" && /(^|\.)onlinetestpad\.com$/.test(hostname))) return "";
  return webKey ? "web" : "wiki";
}

function queryFor(text,web) {
  // Avoid forwarding identifiers and free-form page content to a search service.
  if (!text || text.length>350 || /@|https?:|www\.|(?:\d[\s()+-]*){7}|[a-z\d_-]{28}|парол|телефон|адрес|почт[ауы]|фамили|логин|токен|паспорт|password|token|секрет|api.?key/i.test(text)) return "";
  const clean=text.replace(/\(пропуск \d+ из \d+\)/gi,"").replace(/_+/g," ").trim();
  const words=clean.match(/[\p{L}\d-]+/gu) || [];
  if (!words.some(w=>/\p{L}{3}/u.test(w))) return "";
  if (web) return clean.slice(0,200);
  const keywords=words.filter(w=>w.length>2 && !/^(как[оиа].*|кто|чем|чего|что|где|когда|сколько|стал[аои]?|был[аои]?|называется|напишите|назовите|выберите|укажите|ответ|верн(ый|ые)|это|для|или|как|the|who|what|which|how|many|was|are)$/i.test(w));
  const title=clean.match(/[«“"]([^»”"]{3,90})[»”"]/u)?.[1];
  const terms=keywords.length>2 && /^\p{Lu}/u.test(keywords.at(-1)) ? keywords.slice(-2) : keywords.slice(0,5);
  return (title || terms.join(" ")).slice(0,120);
}

function plain(text) {
  return String(text || "").replace(/<[^>]*>/g," ").replace(/&(?:\w+|#\d+);/g," ").replace(/\s+/g," ").trim();
}

async function lookup(query,key,signal) {
  const opts={credentials:"omit",referrerPolicy:"no-referrer",redirect:"error",cache:"no-store",signal};
  let response;
  if (key) {
    response=await fetch("https://ollama.com/api/web_search",{...opts,method:"POST",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},
      body:JSON.stringify({query,max_results:3})});
  } else {
    const params=new URLSearchParams({action:"query",generator:"search",gsrsearch:query,gsrlimit:1,
      prop:"extracts",explaintext:1,exchars:850,format:"json",formatversion:2});
    response=await fetch("https://ru.wikipedia.org/w/api.php?"+params,{...opts,
      headers:{"Api-User-Agent":"QuizChrome/1.7 (https://github.com/DmitryKuzaka/Test_ext)"}});
  }
  if (!response.ok) throw Error("HTTP "+response.status);
  const data=await response.json();
  if (!key) {
    const page=data.query?.pages?.[0];
    return page?.extract ? plain(page.title+" — "+page.extract).slice(0,900) : "";
  }
  const entries=data.results;
  if (!Array.isArray(entries)) return "";
  return entries.slice(0,3).map(row=>plain(row.title+" — "+row.content).slice(0,255)).join("\n");
}

export async function research(groups,key,signal) {
  const deadline=AbortSignal.timeout(14000);
  const results=new Map();
  const output=[];
  let unavailable=false;
  for (const group of groups) {
    signal.throwIfAborted();
    const q=queryFor(group.question,!!key);
    if (q && !unavailable && !results.has(q) && results.size<12 && !deadline.aborted) {
      try {
        const request=AbortSignal.any([signal,deadline,AbortSignal.timeout(6000)]);
        results.set(q,await lookup(q,key,request));
      } catch {
        signal.throwIfAborted();
        // Keep evidence for earlier questions and avoid retrying a broken
        // connection, an invalid key or a rate limit on every field.
        unavailable=true;
      }
    }
    const sources=results.get(q);
    output.push(sources ? {...group,sources} : group);
  }
  signal.throwIfAborted();
  return output;
}
