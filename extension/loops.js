// A deliberately small arithmetic evaluator. No Python, eval, function
// calls, property access, or dynamically loaded code from the page.
export function loopOutput(group) {
  if (group.fields.length!==1 || !["text","number"].includes(group.fields[0].type)) return;
  const lines=group.question.replace(/[–−]/g,"-").split("\n").map(s=>s.trimEnd().replace(/;$/,"")).filter(Boolean);
  if (lines.length<4 || lines.length>25 || !/напечатан|вывед|вывод|output/i.test(lines.shift())) return;
  const print=lines.pop().match(/^print\s*\(\s*([a-zA-Z]\w*)\s*\)$/);
  if (!print) return;
  const index=lines.findIndex(s=>/^for\s/.test(s));
  if (index<0 || index===lines.length-1) return;
  const loop=lines[index].match(/^for\s+([a-zA-Z]\w*)\s+in\s+range\s*\(([^()]+)\)\s*:$/);
  if (!loop) return;
  const vars=new Map();
  function read(s) {
    const n=/^-?\d+$/.test(s) ? Number(s) : vars.get(s);
    if (!Number.isSafeInteger(n)) throw Error();
    return n;
  }
  function assignment(line) {
    const m=line.match(/^([a-zA-Z]\w*)\s*([+*-]?=)\s*(-?\d+|[a-zA-Z]\w*)(?:\s*(\+|-|\*|\/\/|%)\s*(-?\d+|[a-zA-Z]\w*))?$/);
    if (!m || (m[2]!=="=" && m[4])) throw Error();
    const [,name,eq,left,op,right]=m;
    return ()=>{
      const a=eq==="=" ? read(left) : read(name);
      const b=eq!=="=" ? read(left) : op ? read(right) : 0;
      const sign=op || eq[0];
      const value=sign==="+" ? a+b : sign==="-" ? a-b : sign==="*" ? a*b :
        sign==="//" ? Math.floor(a/b) : sign==="%" ? a-Math.floor(a/b)*b : a;
      if (!Number.isSafeInteger(value)) throw Error();
      vars.set(name,value);
    };
  }
  try {
    for (const s of lines.slice(0,index)) assignment(s)();
    const args=loop[2].split(",").map(s=>read(s.trim()));
    if (args.length>3) return;
    if (args.length===1) args.unshift(0);
    const [start,end,step=1]=args;
    if (!step || (end-start)/step>10000) return;
    const body=lines.slice(index+1);
    // Some exercises omit indentation altogether. Only infer the scope
    // for a single update followed by a single unindented print.
    const indent=body[0].match(/^\s*/)[0];
    if ((!indent && body.length!==1) || body.some(s=>s.match(/^\s*/)[0]!==indent)) return;
    const updates=body.map(s=>assignment(s.trim()));
    for (let i=start;step>0 ? i<end : i>end;i+=step) {
      vars.set(loop[1],i);
      for (const update of updates) update();
    }
    return String(read(print[1]));
  } catch { return; }
}
