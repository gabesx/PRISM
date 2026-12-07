import { launch } from "./cdp.mjs";
import { writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const tag = process.argv[2];
const dir = resolve(".");
const AXE = readFileSync("/Users/emile/Allofresh/PRISM/node_modules/axe-core/axe.min.js", "utf8");
const BTN = "rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";
const page = (body, js = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><link rel="stylesheet" href="app-${tag}.css"></head><body class="min-h-full">${body}<script src="${js}"></script></body></html>`;
writeFileSync(`${dir}/zoom-${tag}.html`, page(`<div id="root"></div>`, `zoom-${tag}.js`));
writeFileSync(`${dir}/ring-${tag}.html`, page(`<button id="a" class="${BTN}">A</button><button id="b" class="${BTN}">B</button>`));
const SRC = "/Users/emile/Allofresh/PRISM/src/components/prism/";
const lineOf = (file, needle) => readFileSync(SRC + file, "utf8").split("\n").find((l) => l.includes(needle));
const clsIn = (line) => line.match(/className="([^"]*text-[^"]*)"/)[1];
const tsCls = clsIn(lineOf("NotificationBell.tsx", "timeAgo(n.createdAt"));
const lnCls = readFileSync(SRC + "pulls/detail/FilesView.tsx", "utf8").match(/const NUM = "([^"]+)"/)[1];
const nrCls = clsIn(lineOf("docs/DocsWorkspace.tsx", "No repository selected"));
const sample = `<div class="app-bg p-4"><div class="bg-white p-4 rounded">
<p id="ts" class="${tsCls}">5 min ago</p>
<p id="mut" class="text-sm text-slate-500">muted</p>
<table><tr class="bg-emerald-50"><td id="ln" class="${lnCls}">12</td><td>code</td></tr><tr class="bg-red-50"><td id="ln2" class="${lnCls}">13</td><td>code</td></tr></table>
<span id="nr" class="${nrCls}">No repository selected</span></div>
<p id="onbg" class="text-sm text-slate-500 mt-2">muted text directly on the page background</p></div>`;
writeFileSync(`${dir}/contrast-${tag}.html`, page(sample));
console.error("classes under test:", JSON.stringify({ tsCls, lnCls, nrCls }));
const c = await launch(9400 + Math.floor(Math.random() * 100));
const out = {};
try {
  // ---- Zoom overlay
  await c.goto(`file://${dir}/zoom-${tag}.html`);
  out.zoom = {};
  out.zoom.triggerNames = await c.ev(`[...document.querySelectorAll('button[aria-label^="Enlarge"]')].map(b=>b.getAttribute('aria-label'))`);
  await c.ev(`document.querySelectorAll('button[aria-label^="Enlarge"]')[1].focus()`);
  await c.enter();
  out.zoom.opened = await c.ev(`!!document.querySelector('dialog[open], [role=dialog]')`);
  out.zoom.nativeDialog = await c.ev(`!!document.querySelector('dialog[open]')`);
  out.zoom.activeAfterOpen = await c.ev(`document.activeElement?.getAttribute('aria-label')||document.activeElement?.tagName`);
  let escaped = false; const seq = [];
  for (let i = 0; i < 14; i++) { await c.tab(); const r = await c.ev(`(()=>{const d=document.querySelector('dialog[open],[role=dialog]');const a=document.activeElement;return {in:!!d&&d.contains(a),l:a?.getAttribute('aria-label')||a?.id||a?.tagName}})()`); seq.push(r.l + (r.in ? "" : "(OUTSIDE)")); if (!r.in) escaped = true; }
  out.zoom.tabSequence = seq; out.zoom.focusEscapedDialog = escaped;
  await c.esc();
  out.zoom.closedAfterEsc = await c.ev(`!document.querySelector('dialog[open],[role=dialog]')`);
  out.zoom.activeAfterClose = await c.ev(`document.activeElement?.getAttribute('aria-label')||document.activeElement?.id||document.activeElement?.tagName`);
  out.zoom.focusReturnedToTrigger = out.zoom.activeAfterClose === "Enlarge: Architecture diagram";
  // ---- Focus ring in forced colors
  out.ring = {};
  for (const mode of ["none", "active"]) {
    await c.media([{ name: "forced-colors", value: mode }]);
    await c.goto(`file://${dir}/ring-${tag}.html`);
    await c.media([{ name: "forced-colors", value: mode }]);
    await c.tab();
    out.ring[mode] = await c.ev(`(()=>{const a=document.activeElement;const s=getComputedStyle(a);return {id:a.id,focusVisible:a.matches(':focus-visible'),outlineStyle:s.outlineStyle,outlineWidth:s.outlineWidth,boxShadow:s.boxShadow==='none'?'none':'(shadow)'}})()`);
  }
  await c.media([{ name: "forced-colors", value: "none" }]);
  // ---- contrast via axe
  out.contrast = {};
  for (const theme of ["light", "dark"]) {
    await c.goto(`file://${dir}/contrast-${tag}.html`);
    await c.ev(`document.documentElement.classList.toggle('dark', ${theme === "dark"})`);
    await c.ev(AXE);
    out.contrast[theme] = await c.ev(`axe.run(document,{runOnly:['color-contrast']}).then(r=>r.violations.flatMap(v=>v.nodes.map(n=>({id:n.target.join(' '),msg:(n.any[0]||{}).message}))))`);
  }
} finally { await c.close(); }
console.log(JSON.stringify(out, null, 1));
