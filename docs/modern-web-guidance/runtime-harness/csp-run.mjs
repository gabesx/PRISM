// Phase 3 SEC-01: load real pages from a built `next start` in headless Chrome under the report-only (or enforced) script policy;
// collect securitypolicyviolation events, console errors, whether the inline theme script ran and whether React hydrated.
// usage: node csp-run.mjs <baseUrl> <label>
import { launch } from "./cdp.mjs";
const base = process.argv[2] ?? "http://127.0.0.1:3123", label = process.argv[3] ?? "run";
const c = await launch(9900 + Math.floor(Math.random() * 90));
const out = { label, pages: {} };
try {
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__v=[];document.addEventListener('securitypolicyviolation',e=>window.__v.push({d:e.effectiveDirective,b:e.blockedURI,s:(e.sample||'').slice(0,60),disp:e.disposition}));try{localStorage.setItem('prism-theme','dark');localStorage.setItem('prism-sidebar',JSON.stringify({w:300,c:true}))}catch(e){}` });
  for (const path of ["/prism", "/settings", "/does-not-exist"]) {
    await c.goto(base + path); await new Promise(r => setTimeout(r, 1500));
    out.pages[path] = await c.ev(`({violations:window.__v,themeScriptRan:document.documentElement.classList.contains('dark'),sidebarVarSet:getComputedStyle(document.documentElement).getPropertyValue('--sb-w').trim()==='300px',hydrated:!!document.querySelector('[data-reactroot],body')&&Object.keys(document.body).some(k=>k.startsWith('__react'))||[...document.querySelectorAll('*')].some(e=>Object.keys(e).some(k=>k.startsWith('__react'))),nonceScripts:document.querySelectorAll('script[nonce]').length,scripts:document.scripts.length,title:document.title})`);
  }
  // negative control: an inline event handler injected into the page must be reported (report-only) or blocked (enforce)
  await c.goto(base + "/does-not-exist"); await new Promise(r => setTimeout(r, 800));
  await c.ev(`document.body.insertAdjacentHTML('beforeend','<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" onerror="window.__x=1" onload="window.__x=1">');new Promise(r=>setTimeout(r,800))`);
  out.control = await c.ev(`({handlerRan:window.__x===1,violations:window.__v})`);
  // the Reporting API (report-to) batches; keep the browser open long enough for delivery
  await new Promise(r => setTimeout(r, Number(process.env.WAIT_MS ?? 1500)));
} finally { await c.close(); }
console.log(JSON.stringify(out, null, 1));
