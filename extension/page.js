// Chrome serializes this function into the isolated world of the active document.
export function scanPage(token) {
  const clean = s => (s || "").replace(/\s+/g, " ").trim();
  const text = el => {
    if (!el?.getClientRects().length) return "";
    const raw=el.innerText || "";
    // Whitespace determines which statements belong to a Python loop.
    if (raw.includes("\n") && (el.matches("pre,code") || el.querySelector("pre,code") ||
        /\b(?:print\s*\(|range\s*\(|for\s+\w+\s+in\b|while\s+.+:|def\s+\w+|console\.log|printf\s*\()/i.test(raw))) {
      return raw.replace(/\u00a0/g," ").replace(/[ \t]+\n/g,"\n").trim();
    }
    return clean(raw);
  };
  const labelledBy = el => (el.getAttribute("aria-labelledby") || "").split(/\s+/)
    .map(id => text(document.getElementById(id))).filter(Boolean).join(" ");
  const label = el => dropdown(el) ? clean(el.labels?.[0]?.textContent) :
    labelledBy(el) || clean(el.getAttribute("aria-label")) ||
    text(el.labels?.[0]) || text(el.closest("label")) || clean(el.placeholder);
  const shown = el => !!el?.getClientRects().length && el.getBoundingClientRect().width > 0 &&
    getComputedStyle(el).visibility === "visible" && !el.closest('[hidden],[inert],[aria-hidden="true"]');
  const testPad = document.querySelector("form#testform .otp-item-view-page");
  const padQuestion = testPad && Array.from(testPad.querySelectorAll(".otp-item-view-question")).find(shown);
  const dropdown = el => testPad && el.matches('input[type=radio]') &&
    el.closest('.otp-item-view-question .otp-inter-dict > .container:not([dsbld="1"])');
  const trigger = el => dropdown(el)?.parentElement?.querySelector(":scope > .lbl");
  function target(el) {
    const menu = dropdown(el);
    if (menu) return shown(menu) ? el.labels?.[0] : trigger(el);
    if (testPad && el.closest("label.otp-input")) return el.closest("label.otp-input");
    return shown(el) && getComputedStyle(el).opacity !== "0" ? el : el.labels?.[0] || el;
  }
  const choice = t => t === "radio" || t === "checkbox";
  function typeOf(el) {
    if (el.matches(":disabled,[readonly],[aria-disabled=true]") || el.closest('[aria-disabled=true],nav,header,footer,[role=search]')) return;
    if (el instanceof HTMLSelectElement) return el.multiple ? null : "select";
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (!["text","number","textarea","radio","checkbox"].includes(el.type)) return;
      return el.type;
    }
    const role = el.getAttribute("role");
    if (choice(role) && el.hasAttribute("aria-checked") && !el.querySelector("input") &&
        !el.matches('a,button:not([type=button])')) return role;
    if (el.isContentEditable && role === "textbox") return "textarea";
  }
  function allowed(el, type) {
    if (!type || !shown(target(el))) return false;
    const hint = [el.name, el.id, el.autocomplete, label(el)].join(" ");
    return !/(password|passwd|e-?mail|username|full.?name|first.?name|last.?name|phone|address|cc-|one-time-code|credit.?card|otp\b|captcha|consent|agree\b|terms\b|парол|логин|почт[ауы]|фио\b|фамили|ваше имя|телефон|соглас[еи]|персональн)/i.test(hint);
  }
  const options = el => Array.from(el.options, o => ({index:o.index, label:clean(o.label).slice(0,500)}))
    .filter(o => o.label && !el.options[o.index].matches(":disabled"));
  const value = (el, type) => choice(type) ?
    ("checked" in el ? el.checked : el.getAttribute("aria-checked") === "true") :
    type === "select" ? el.selectedIndex : el.isContentEditable ? el.innerText : el.value;

  const containerSelector = 'fieldset,.que,.question,.quiz-question,.question-container,[data-question-id],[data-question],.formulation,.otp-item-view-question';
  const heading = "legend,h1,h2,h3,h4,[role=heading],.qtext,.question-text,[data-question-text]";
  function container(el, type) {
    const moodle = el.closest(".formulation,.que");
    if (moodle?.querySelector(".qtext")) return moodle;
    const known = el.closest(containerSelector);
    if (known) return known;
    const item = el.closest('[role=listitem]');
    if (item?.querySelector(heading)) return item;
    const own = label(el) || (choice(type) ? text(el.parentElement) : "");
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (p.matches("label")) continue;
      if (p.querySelector(heading)) return p;
      if (choice(type)) {
        if (p.matches('[role=radiogroup],[role=group],ul,ol,.answer,.options')) return p;
        if (p.querySelectorAll('input,[aria-checked]').length > 1) return p;
      } else if (text(p) && text(p) !== own && !el.matches("select")) return p;
    }
    return item || el.parentElement;
  }
  // Walk up to the nearest visible prompt. Do not copy raw HTML or hidden script text.
  function preceding(root, el) {
    let node = el;
    while (node && node !== root) {
      for (let prev = node.previousSibling; prev; prev = prev.previousSibling) {
        if (prev.nodeType === Node.TEXT_NODE && clean(prev.data)) return clean(prev.data);
        if (prev.nodeType !== Node.ELEMENT_NODE || !shown(prev)) continue;
        if (prev.matches(selector) || prev.querySelector(selector)) break;
        if (text(prev)) return text(prev);
      }
      node = node.parentElement;
    }
    return "";
  }
  function prompt(root, el, type) {
    const sentence = el.closest(".otp-item-view-question .fillinblank-contrainer");
    if (sentence) {
      // Keep every blank in context without adding menu labels or typed answers.
      const slots = [...sentence.querySelectorAll('input:not([type=hidden]),select,.otp-inter-dict')]
        .filter(node=>!node.parentElement.closest(".otp-inter-dict"));
      const index = slots.indexOf(el.closest(".otp-inter-dict") || el);
      if (index>=0) {
        const copy = sentence.cloneNode(true);
        copy.querySelectorAll("script,style,.input-auto-width-container").forEach(n=>n.remove());
        copy.querySelectorAll("input:not([type=hidden]),select,.otp-inter-dict").forEach(n=>n.replaceWith(" ___ "));
        return (clean(copy.textContent).slice(0,2300)+" (пропуск "+(index+1)+" из "+slots.length+")");
      }
    }
    const title = text(root.querySelector(".qtext,.question-text,[data-question-text],legend")) ||
      labelledBy(root) || text(root.querySelector("[role=heading]"));
    if (title) return title.slice(0,2500);
    const local = preceding(root, el.closest("label") || el);
    const broad = root.matches("body,main,form");
    const parentPrompt = broad || root.matches("label") ? "" : text(root.previousElementSibling);
    const own = !choice(type) && !el.placeholder ? label(el) : "";
    return (local || text(root.querySelector("h1,h2,h3,h4")) || root.getAttribute("aria-label") ||
      own || parentPrompt || label(el) || (broad ? "" : text(root))).slice(0,2500);
  }
  function optionLabel(el) {
    let inline = "";
    for (let node = el.nextSibling; node; node = node.nextSibling) {
      if (node.nodeType === Node.TEXT_NODE) inline += " " + node.data;
      else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches("br,label," + selector) || node.querySelector(selector)) break;
        inline += " " + text(node);
      }
    }
    const parent = el.parentElement;
    return (label(el) || text(el) || clean(inline) || (parent.matches("body,main,form") ? "" : text(parent)) || el.value || "").slice(0,600);
  }
  const groups = [], records = new Map(), buckets = new Map(), radioSets = new Map();
  const selector = 'input,textarea,select,[role=radio],[role=checkbox],[contenteditable][role=textbox]';
  const quizList = document.querySelector(".quizArea .questions");
  const activeQuestion = Array.from(quizList?.querySelectorAll(":scope > .question.active:not(.complete)") || []).find(shown);
  const reviewed = !activeQuestion && Array.from(quizList?.querySelectorAll(".question.complete .nextQuestion") || []).find(shown)?.closest(".question");
  const scope = testPad || activeQuestion || reviewed || quizList || document;
  for (const el of scope.querySelectorAll(selector)) {
    if (testPad && !el.closest(".otp-item-view-question")) continue;
    if (quizList && el.closest(".question.complete")) continue;
    const type = typeOf(el);
    if (!allowed(el, type)) continue;
    const root = container(el, type);
    if (!root) continue;
    const question = prompt(root, el, type);
    if (!question) continue;
    const radioKey = type === "radio" && el.name ? JSON.stringify([Array.from(document.forms).indexOf(el.form), el.name]) :
      el.closest('[role=radiogroup]') || root;
    const bucket = type === "radio" ? radioKey : type === "checkbox" ? el.closest('[role=group],.options,.answer') || root : el;
    let group = buckets.get(bucket);
    if (!group) {
      group = {id:"q" + (groups.length+1), question, fields:[]};
      buckets.set(bucket, group);
      groups.push(group);
    }
    const field = {id:"f" + (records.size+1), type, label:label(el).slice(0,600)};
    if (choice(type)) {
      field.label = optionLabel(el);
      if (type === "radio") {
        if (!radioSets.has(radioKey)) radioSets.set(radioKey, radioSets.size+1);
        field.set = radioSets.get(radioKey);
      }
    }
    if (type === "select") field.options = options(el);
    const signature = () => JSON.stringify([location.href, typeOf(el), el.name, label(el),
      prompt(root, el, type), choice(type) && optionLabel(el),
      type === "select" && options(el), value(el, type)]);
    group.fields.push(field);
    records.set(field.id, {el, root, field, group, signature, original:signature()});
    if (records.size > 500) return {error:"На странице больше 500 полей. Откройте отдельный тест."};
  }
  const unchanged = rec => rec.el.isConnected && allowed(rec.el,rec.field.type) && rec.original === rec.signature();
  const first = records.values().next().value;
  const questionBox = reviewed || first?.el.closest(".question");
  const outer = first?.el.closest('form,.quiz,[data-quiz],.quizArea,.test,[role=form],#quiz,.quiz-container,.test-container');
  const containerBox = activeQuestion || reviewed || outer || first?.root.parentElement?.closest("section,article,main") || first?.root;
  const counterText = text(padQuestion?.querySelector(".otp-item-view-prbar .text")) ||
    text(questionBox?.querySelector(".question__count")) ||
    text(containerBox?.querySelector(".progress,.counter,[data-progress],[role=progressbar],.question-number,.question__count"));
  const counter = counterText.match(/(\d+)\s*(?:из|of|\/)\s*(\d+)/i) ||
    text(containerBox).match(/(?:вопрос|question|страница|page)\s*№?\s*(\d+)\s*(?:из|of|\/)\s*(\d+)/i);
  const progress = counter ? [Number(counter[1]), Number(counter[2])] : null;
  function position(el,mark) {
    const r = el.getBoundingClientRect();
    let x = r.left+r.width/2, y = r.top+r.height/2;
    if (mark) {
      const icon = el.querySelector(".indicator,.checkmark,.radio-indicator,.checkbox-indicator,[data-indicator]");
      for (const candidate of [icon,mark]) {
        if (!candidate) continue;
        const b = candidate.getBoundingClientRect();
        if (b.width<6 || b.width>48 || b.height<6 || b.height>48 ||
            b.right<r.left-3 || b.left>r.right+3 || b.bottom<r.top || b.top>r.bottom ||
            getComputedStyle(candidate).visibility==="hidden") continue;
        x = b.right+4 < innerWidth ? b.right+4 : b.left-4;
        y = b.top+b.height*0.55;
        return [x,y,innerWidth,innerHeight].map(v=>Math.round(v*devicePixelRatio));
      }
      // Some widgets paint a marker with ::before and expose only a row.
      x = r.left+Math.min(23,r.width*0.3);
    }
    return [x,y,innerWidth,innerHeight].map(v=>Math.round(v*devicePixelRatio));
  }
  function pointAt(el,mark) {
    const r = el.getBoundingClientRect();
    if (r.top<75 || r.bottom>innerHeight-45 || r.left<0 || r.right>innerWidth) {
      el.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});
    }
    return position(el,mark);
  }
  function stayed(el,point,mark) {
    return position(el,mark).every((v,i)=>Math.abs(v-point[i])<=3);
  }
  function use(action, prepare, replay) {
    if (document.hidden) return {paused:true};
    const rec = records.get(action.field);
    if (!rec || !unchanged(rec)) return {skipped:true};
    const {el, field, group} = rec;
    const type = field.type, v = action.value;
    if (choice(type) && !group.fields.every(f => unchanged(records.get(f.id)))) return {skipped:true};
    if (value(el,type) === v) return {ok:true};
    if (replay && (type === "radio" ? group.fields.some(f=>value(records.get(f.id).el,type)) :
        type === "checkbox" ? value(el,type) : type === "select" ? el.selectedIndex > 0 : !!value(el,type))) return {skipped:true};
    const focus = target(el);
    const mark = choice(type) && !dropdown(el) ? el : null;
    if (prepare) {
      rec.point = pointAt(focus,mark);
      return {point:rec.point};
    }
    if (rec.point && !stayed(focus,rec.point,mark)) return {skipped:true};
    if (choice(type)) {
      if (typeof v !== "boolean" || (type === "radio" && !v)) return {skipped:true};
      if (dropdown(el)) {
        if (focus === trigger(el)) {
          focus.click();
          return {opened:true};
        }
        if (focus.control !== el || !shown(focus)) return {skipped:true};
        focus.click();
      } else el.click();
    } else {
      if (type === "select") {
        if (!field.options.some(o => o.index === v)) return {skipped:true};
        el.selectedIndex = v;
      } else {
        if (typeof v !== "string" || (el.maxLength >= 0 && v.length > el.maxLength)) return {skipped:true};
        if (type === "number") {
          const probe = el.cloneNode();
          probe.value = v;
          if (!probe.value || !probe.validity.valid) return {skipped:true};
        }
        el.focus({preventScroll:true});
        if (!unchanged(rec)) return {skipped:true};
        if (el.isContentEditable) el.textContent = v;
        else {
          const proto = type === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto,"value").set.call(el, v);
        }
      }
      el.dispatchEvent(new Event("input",{bubbles:true,composed:true}));
      el.dispatchEvent(new Event("change",{bubbles:true}));
    }
    focus.animate([{outline:"3px solid #098674",outlineOffset:"3px"},{outline:"3px solid transparent",outlineOffset:"9px"}],750);
    if (value(el,type) !== v) return {skipped:true};
    if (type === "checkbox") rec.original = rec.signature();
    return {ok:true};
  }
  // Only a visible quiz control associated with the answered fields can advance.
  // Never treat model text as a selector or a navigation command.
  let pending, checked = !!reviewed;
  function advance(actions, click) {
    if (document.hidden) return {paused:true};
    if (progress && progress[0] >= progress[1]) return {last:true};
    if (!shown(containerBox) || (!reviewed && (!first?.el.isConnected || !shown(target(first.el))))) {
      return {switched:true};
    }
    if (!checked && !actions.every(a=>{
      const rec = records.get(a.field);
      return rec?.el.isConnected && value(rec.el,rec.field.type) === a.value;
    })) return {changed:true};
    const scope = containerBox;
    if (![...records.values()].every(r=>scope.contains(r.el))) return {};
    const controls = Array.from(scope.querySelectorAll('button,input[type=button],input[type=submit],[role=button],a[href]'));
    const choices = [];
    for (const el of controls) {
      if (testPad && (el.id !== "btnNext" || !progress)) continue;
      if (!shown(el) || el.matches(':disabled,[aria-disabled=true],[download]') ||
          el.closest("nav,header,[role=navigation]") || el.target && el.target !== "_self" ||
          el.formTarget && el.formTarget !== "_self" || el.form?.target && el.form.target !== "_self") continue;
      if (el.form && el.type === "submit" && !progress) continue;
      if (/finish|submitall|endtest|completequiz|заверш|отправ/i.test([el.name,el.id,el.className,el.title,el.getAttribute("aria-label")].join(" "))) continue;
      const destination = el.href || el.getAttribute("formaction") || el.form?.action;
      if (destination) {
        const url = new URL(destination,location.href);
        if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) continue;
      }
      const name = clean(text(el) || el.value || el.getAttribute("aria-label")).replace(/\s*[›»→>]+\s*$/,"");
      if (/^(далее|дальше|следующий(?: вопрос| шаг)?|следующая страница|перейти к следующему вопросу|к следующему вопросу|next(?: question| step| page)?)$/i.test(name)) {
        choices.push({el,kind:"next"});
      } else if (!checked && progress && el.matches(".checkAnswer") && activeQuestion?.contains(el) &&
                 /^(ответить|проверить ответ)$/i.test(name)) {
        choices.push({el,kind:"check"});
      }
    }
    if (choices.length !== 1) return {};
    const {el,kind} = choices[0];
    if (!click) {
      pending = {el,kind,point:pointAt(el)};
      return {point:pending.point,kind};
    }
    if (el !== pending?.el || kind !== pending.kind || !stayed(el,pending.point)) return {changed:true};
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    if (!top || !el.contains(top)) return {changed:true};
    pending = null;
    if (kind === "check") checked = true;
    el.click();
    return {clicked:kind};
  }
  globalThis.__quiz = {token, use, advance};
  const visualQuestion = testPad ? !!padQuestion : !groups.length && (
    !!Array.from(document.querySelectorAll('.question,.qtext,.question-text,[data-question],canvas')).find(shown) ||
    !!Array.from(document.images).find(img=>shown(img) && img.width>=300 && img.height>=160 &&
      (img.closest("main,article") || document.body?.children.length===1)) ||
    /[?？]|\d\s*[-+*/×÷=]\s*\d/.test(document.body?.innerText?.slice(0,4000) || ""));
  return {groups,progress,reviewed:!!reviewed, testId:quizList?.closest("[id]")?.id || containerBox?.dataset.quizId || "",
    visualQuestion,unsupported:!!padQuestion && !groups.length,
    sensitive: !!Array.from(document.querySelectorAll('input[type=password],input[autocomplete^="cc-"]')).find(shown)};
}

// Injected only after a stable question appears. Clicking Start on an
// instruction page must still work when the extension is already waiting.
export function watchStop(token,enable) {
  const active = globalThis.__quizStop;
  if (active && (enable || active.token===token)) {
    active.controller.abort();
    delete globalThis.__quizStop;
  }
  if (!enable) return true;
  const controller = new AbortController();
  globalThis.__quizStop = {token,controller};
  function cancel(event) {
    if (!event.isTrusted || (event.type==="mousedown" ? event.button!==0 : event.key!=="Escape")) return;
    controller.abort();
    if (globalThis.__quiz?.token===token) delete globalThis.__quiz;
    chrome.runtime.sendMessage({type:"manualStop",token}).catch(()=>{});
  }
  const options = {capture:true,signal:controller.signal};
  window.addEventListener("mousedown",cancel,options);
  window.addEventListener("keydown",cancel,options);
  return true;
}

export function useField(token, action, prepare, replay = false) {
  const state = globalThis.__quiz;
  return state?.token === token ? state.use(action,prepare,replay) : {skipped:true};
}

export function advanceQuiz(token,actions,click) {
  const state = globalThis.__quiz;
  return state?.token === token ? state.advance(actions,click) : {changed:true};
}

