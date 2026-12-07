// Phase 4 PERF-01: does reserving a default 16:9 box until the image loads reduce layout shift? Wide image (900x450) and small image (60x60).
import http from "node:http";
import { launch } from "./cdp.mjs";
const svg = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#cbd5e1"/></svg>`;
const more = "<p>More document text below the picture, as in a real page. Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>".repeat(14);
const page = (kind, v) => {
  const base = "height:auto;max-width:100%;margin:12px 0;border:1px solid #ccc";
  const img = v === "none" ? `<img src="/s.svg?k=${kind}" loading="lazy" style="${base}" alt="x">`
    : v === "placeholder" ? `<img src="/s.svg?k=${kind}" loading="lazy" style="${base};width:100%;aspect-ratio:16/9" onload="this.style.width='';this.style.aspectRatio=''" alt="x">`
    : `<img src="/s.svg?k=${kind}" loading="lazy" style="${base};min-height:0;aspect-ratio:auto 16/9;width:100%" onload="" alt="x">`;
  return `<!doctype html><meta charset=utf-8><body style="font:16px sans-serif;margin:20px;max-width:700px"><p>Intro.</p>${img}<p id="below">Below.</p>${more}`;
};
const srv = http.createServer((req, res) => {
  if (req.url.startsWith("/s.svg")) { const wide = req.url.includes("k=wide"); return void setTimeout(() => { res.writeHead(200, { "content-type": "image/svg+xml" }); res.end(wide ? svg(900, 450) : svg(60, 60)); }, 900); }
  const [, kind, v] = req.url.split("/"); res.writeHead(200, { "content-type": "text/html" }); res.end(page(kind, v));
}).listen(0);
const c = await launch(9850 + Math.floor(Math.random() * 40));
const out = {};
try {
  for (const kind of ["wide", "small"]) for (const v of ["none", "placeholder"]) {
    await c.send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/${kind}/${v}` });
    await c.ev(`new Promise(r=>{window.__cls=0;new PerformanceObserver(l=>{for(const e of l.getEntries()) if(!e.hadRecentInput) window.__cls+=e.value}).observe({type:'layout-shift',buffered:true});setTimeout(r,50)})`);
    await new Promise(r => setTimeout(r, 2200));
    out[`${kind} image, ${v}`] = await c.ev(`+window.__cls.toFixed(4)`);
  }
} finally { await c.close(); srv.close(); }
console.log(JSON.stringify(out, null, 1));
