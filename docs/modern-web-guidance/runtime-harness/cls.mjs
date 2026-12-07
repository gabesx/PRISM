import http from "node:http";
import { launch } from "./cdp.mjs";
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="450"><rect width="900" height="450" fill="#cbd5e1"/></svg>`;
const page = (attrs) => `<!doctype html><meta charset=utf-8><body style="font:16px sans-serif;margin:20px;max-width:700px">
<p>Intro paragraph above the picture.</p>
<img src="/slow.svg" ${attrs} loading="lazy" style="height:auto;max-width:100%;margin:12px 0;border:1px solid #ccc" alt="x">
<p id="below">Paragraph below the picture.</p>${"<p>More document text below the picture, as in a real page. Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.</p>".repeat(14)}`;
const srv = http.createServer((req, res) => {
  if (req.url.startsWith("/slow.svg")) return void setTimeout(() => { res.writeHead(200, { "content-type": "image/svg+xml" }); res.end(svg); }, 900);
  res.writeHead(200, { "content-type": "text/html" }); res.end(page(req.url.includes("dims") ? 'width="900" height="450"' : ""));
}).listen(0);
const port = srv.address().port;
const c = await launch(9800 + Math.floor(Math.random() * 90));
const out = {};
try {
  for (const [name, path] of [["no dimensions (current ZoomImage/DocMarkdown)", "/a"], ["width/height attributes (reference)", "/dims"]]) {
    await c.send("Page.navigate", { url: `http://127.0.0.1:${port}${path}` });
    await c.ev(`new Promise(r=>{window.__cls=0;new PerformanceObserver(l=>{for(const e of l.getEntries()) if(!e.hadRecentInput) window.__cls+=e.value}).observe({type:'layout-shift',buffered:true});setTimeout(r,200)})`);
    await new Promise(r => setTimeout(r, 2000));
    out[name] = await c.ev(`({cls: +window.__cls.toFixed(4), belowTop: Math.round(document.getElementById('below').getBoundingClientRect().top), imgH: Math.round(document.images[0].getBoundingClientRect().height)})`);
  }
} finally { await c.close(); srv.close(); }
console.log(JSON.stringify(out, null, 1));
