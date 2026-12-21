import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-wasmfile-release-sync';
const out = document.getElementById('out');
const log = o => { out.textContent = JSON.stringify(o); };
(async () => {
  const r = {};
  const t0 = performance.now();
  const QJS = await newQuickJSWASMModuleFromVariant(variant);
  r.loadMs = +(performance.now() - t0).toFixed(1);
  const t1 = performance.now();
  const rt = QJS.newRuntime(); rt.setMemoryLimit(16*1024*1024); rt.setMaxStackSize(256*1024);
  const ctx = rt.newContext();
  r.firstCtxMs = +(performance.now() - t1).toFixed(1);
  const t2 = performance.now();
  const v = ctx.evalCode('let a=0; for(let i=0;i<1e6;i++) a+=i; a');
  r.loopOk = ctx.dump(v.value); v.value.dispose(); r.loop1MMs = +(performance.now()-t2).toFixed(1);
  // infinite loop with deadline
  const dl = Date.now() + 500; rt.setInterruptHandler(() => Date.now() > dl);
  const t3 = performance.now(); const inf = ctx.evalCode('while(true){}');
  r.infiniteMs = +(performance.now()-t3).toFixed(1); r.infiniteErr = inf.error ? ctx.dump(inf.error).message : 'NO ERROR'; if (inf.error) inf.error.dispose();
  rt.setInterruptHandler(() => false);
  // big allocation
  const t4 = performance.now(); const big = ctx.evalCode('const x=[]; while(true) x.push(new Array(100000).fill(1))');
  r.allocMs = +(performance.now()-t4).toFixed(1); r.allocErr = big.error ? String(ctx.dump(big.error).message||ctx.dump(big.error)) : 'NO ERROR'; if (big.error) big.error.dispose();
  // sandbox: globals
  const g = ctx.evalCode('[typeof fetch, typeof XMLHttpRequest, typeof chrome, typeof localStorage, typeof indexedDB, typeof process, typeof window, typeof document, typeof WebSocket, typeof setTimeout].join()');
  r.globals = ctx.dump(g.value); g.value.dispose();
  // eval/Function inside engine (allowed, but contained)
  const ev = ctx.evalCode('typeof eval(\"1\")'); r.evalInsideEngine = ctx.dump(ev.value); ev.value.dispose();
  // host function call roundtrip x1000
  const fn = ctx.newFunction('host', a => ctx.newNumber(ctx.getNumber(a)+1)); ctx.setProp(ctx.global,'host',fn); fn.dispose();
  const t5 = performance.now(); const hc = ctx.evalCode('let s=0; for(let i=0;i<1000;i++) s=host(s); s'); r.hostCalls1000Ms = +(performance.now()-t5).toFixed(1); r.hostCallsOk = ctx.dump(hc.value); hc.value.dispose();

  // async host call: guest awaits a host promise that resolves later (a tool call)
  const t6 = performance.now();
  const afn = ctx.newFunction('tool', a => { const n = ctx.getNumber(a); const d = ctx.newPromise(); setTimeout(() => { const v = ctx.newNumber(n*2); d.resolve(v); v.dispose(); rt.executePendingJobs(); }, 20); return d.handle; });
  ctx.setProp(ctx.global,'tool',afn); afn.dispose();
  const pr = ctx.evalCode('(async()=>{ let s=1; for(let i=0;i<5;i++) s = await tool(s); return s; })()');
  const resolved = ctx.resolvePromise(pr.value); pr.value.dispose(); rt.executePendingJobs();
  const res = await resolved; r.asyncHostCalls = res.error ? 'ERR' : ctx.dump(res.value); r.asyncMs = +(performance.now()-t6).toFixed(1);
  r.mem = performance.memory ? { usedMB: +(performance.memory.usedJSHeapSize/1048576).toFixed(1) } : null;
  r.wasmPagesBytes = null;
  ctx.dispose(); rt.dispose();
  log(r);
})().catch(e => log({ error: String(e && e.stack || e) }));
