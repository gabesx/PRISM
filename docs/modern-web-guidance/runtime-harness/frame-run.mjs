import { launch } from "./cdp.mjs";
import { writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const AXE = readFileSync("/Users/emile/Allofresh/PRISM/node_modules/axe-core/axe.min.js", "utf8");
writeFileSync("frame.html", `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><link rel="stylesheet" href="app-after.css"></head><body><div class="app-bg min-h-screen"><div id="root"></div></div><script src="frame.js"></script></body></html>`);
const c = await launch(9900 + Math.floor(Math.random() * 90));
const out = {};
try {
  for (const [label, w] of [["desktop 1280", 1280], ["mobile 375", 375]]) {
    await c.send("Emulation.setDeviceMetricsOverride", { width: w, height: 800, deviceScaleFactor: 1, mobile: w < 500 });
    await c.send("Page.navigate", { url: "file://" + resolve("frame.html") }); await new Promise(r => setTimeout(r, 800));
    const r = {};
    r.skipLinkHiddenBeforeFocus = await c.ev(`(()=>{const a=document.querySelector('a[href="#main-content"]');const b=a.getBoundingClientRect();return b.width<=1&&b.height<=1})()`);
    await c.tab();
    r.firstTabStop = await c.ev(`document.activeElement.textContent`);
    r.skipLinkVisibleWhenFocused = await c.ev(`(()=>{const b=document.activeElement.getBoundingClientRect();return b.width>40&&b.height>16&&b.top>=0&&b.left>=0})()`);
    r.skipLinkContrast = await c.ev(`(()=>{const s=getComputedStyle(document.activeElement);return s.color+' on '+s.backgroundColor})()`);
    await c.enter();
    r.afterEnter = await c.ev(`({active:document.activeElement.id||document.activeElement.tagName, hash:location.hash})`);
    await c.tab();
    r.nextTabAfterSkip = await c.ev(`document.activeElement.id||document.activeElement.textContent`);
    await c.ev(AXE);
    r.axeViolations = await c.ev(`axe.run(document).then(x=>x.violations.map(v=>v.id+': '+v.nodes.length))`);
    for (const _theme of ["dark"]) { await c.ev(`document.documentElement.classList.add('dark')`); r.axeDark = await c.ev(`axe.run(document,{runOnly:['color-contrast']}).then(x=>x.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(',')))`); await c.ev(`document.documentElement.classList.remove('dark')`); }
    out[label] = r;
  }
} finally { await c.close(); }
console.log(JSON.stringify(out, null, 1));
