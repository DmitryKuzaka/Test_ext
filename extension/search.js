// All endpoints are fixed. Neither page text nor the model can request URLs.
export function searchMode(url,scope,webKey) {
  const {protocol,hostname}=new URL(url);
  if (protocol!=="https:" && protocol!=="http:") return "";
  const supported=scope==="supported" && /(^|\.)(onlinetestpad\.com|obrazovaka\.ru)$/.test(hostname);
  if (!supported && scope!=="all" && !(scope==="testpad" && /(^|\.)onlinetestpad\.com$/.test(hostname))) return "";
  return webKey ? "web" : "wiki";
}

function queryFor(text,web) {
  if (/\b(?:print|range)\s*\(/.test(text)) return "";
  // Avoid forwarding identifiers and free-form page content to a search service.
  if (!text || text.length>350 || /@|https?:|www\.|(?:\d[\s()+-]*){7}|[a-z\d_-]{28}|парол|телефон|адрес|почт[ауы]|фамили|логин|токен|паспорт|password|token|секрет|api.?key/i.test(text)) return "";
  const clean=text.replace(/\(пропуск \d+ из \d+\)/gi,"").replace(/_+/g," ").trim();
  const words=clean.match(/[\p{L}\d-]+/gu) || [];
  if (!words.some(w=>/\p{L}{3}/u.test(w))) return "";
  if (web) return clean.slice(0,200);
  const keywords=words.filter(w=>w.length>2 && !/^(как[оиа].*|кто|чем|чего|что|где|когда|сколько|стал[аои]?|был[аои]?|называется|напишите|назовите|выберите|укажите|ответ|верн(ый|ые)|это|для|или|как|the|who|what|which|how|many|was|are)$/i.test(w));
  const title=clean.match(/[«“"]([^»”"]{3,90})[»”"]/u)?.[1];
  const media=clean.match(/(?:^|\s)(мультфильм|мультсериал|сериал|фильм|роман|книг|повест)\p{L}*\s*[«“"]/iu)?.[1];
  if (title) return (title+(media && !["книг","повест"].includes(media) ? " "+media : "")).slice(0,120);
  const named=keywords.filter(w=>/^\p{Lu}/u.test(w));
  if (named.length>1) return named.join(" ").slice(0,120);
  return (keywords.length>2 && /^\p{Lu}/u.test(keywords.at(-1)) ? keywords.slice(-2) : keywords.slice(0,5)).join(" ").slice(0,120);
}

function plain(text) {
  return String(text || "").replace(/<[^>]*>/g," ").replace(/&(?:\w+|#\d+);/g," ").replace(/\s+/g," ").trim();
}

// Find sentences about the actual subject, even deep in an article. Answer
// labels are used for ranking locally and never included in search requests.
function passages(text,group,limit) {
  const roots=s=>new Set((s.toLowerCase().replace(/ё/g,"е").match(/\p{L}{4,}/gu)||[])
    .map(w=>w.slice(0,Math.max(4,w.length-2))));
  const words=roots(group.question);
  const labels=roots((group.fields||[]).flatMap(f=>f.options?.map(o=>o.label) || [f.label]).join(" "));
  const parts=text.slice(0,32000).split(/(?<=[.!?])\s+|\n+/u).filter(s=>s.length>15);
  const ranked=parts.map((s,i)=>{
    const simple=s.toLowerCase().replace(/ё/g,"е").replace(/\u0301/g,"");
    const hits=terms=>[...terms].filter(w=>simple.includes(w)).length;
    const topic=hits(words), choice=hits(labels);
    return {i,score:topic*2+Math.min(3,choice)+(topic && choice ? 4 : 0)+(i===0?2:0)};
  }).sort((a,b)=>b.score-a.score);
  const selected=new Set([0]);
  let length=parts[0]?.length || 0;
  for (const {i,score} of ranked) {
    if (!score || selected.has(i) || length>=limit) continue;
    selected.add(i);
    length+=parts[i].length;
  }
  return plain(parts.filter((_,i)=>selected.has(i)).join(" ") || text).slice(0,limit);
}

async function lookup(query,key,signal,group,retry=true) {
  const opts={credentials:"omit",referrerPolicy:"no-referrer",redirect:"error",cache:"no-store",signal};
  let response;
  if (key) {
    response=await fetch("https://ollama.com/api/web_search",{...opts,method:"POST",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},
      body:JSON.stringify({query,max_results:3})});
  } else {
    const params=new URLSearchParams({action:"query",generator:"search",gsrsearch:query,gsrlimit:1,
      list:"search",srsearch:query,srlimit:3,srprop:"snippet",
      prop:"extracts",explaintext:1,exchars:16000,format:"json",formatversion:2});
    response=await fetch("https://ru.wikipedia.org/w/api.php?"+params,{...opts,
      headers:{"Api-User-Agent":"QuizChrome/1.8 (https://github.com/DmitryKuzaka/Test_ext)"}});
  }
  if (!response.ok) throw Error("HTTP "+response.status);
  const data=await response.json();
  if (!key) {
    const page=data.query?.pages?.[0];
    const main=page?.extract ? plain(page.title+" — "+passages(page.extract,group,900)).slice(0,900) : "";
    if (!page && !data.query?.search?.length && retry && query.includes(" ")) {
      // Shorten an over-specific query once, within the original timeout.
      const terms=query.split(/\s+/);
      const shorter=terms.filter(t=>/^\p{Lu}/u.test(t)).join(" ");
      return lookup(shorter && shorter!==query ? shorter : terms.slice(1).join(" "),key,signal,group,false);
    }
    const related=(data.query?.search || []).filter(r=>r.title!==page?.title && r.snippet)
      .slice(0,2).map(r=>plain(r.title+" — "+r.snippet).slice(0,230));
    return [main,...related].filter(Boolean).join("\n");
  }
  const entries=data.results;
  if (!Array.isArray(entries)) return "";
  return entries.slice(0,3).filter(row=>row.content).map(row=>
    plain(row.title+" — "+passages(row.content,group,550)).slice(0,600)).join("\n");
}

export async function research(groups,key,signal,warn=()=>{}) {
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
        results.set(q,await lookup(q,key,request,group));
      } catch (error) {
        signal.throwIfAborted();
        warn(error.message==="HTTP 429" ? "Лимит поиска" :
          key && ["HTTP 401","HTTP 403"].includes(error.message) ? "Проверь ключ поиска" : "Поиск недоступен");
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
