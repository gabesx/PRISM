import { launch } from "./cdp.mjs";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const req = createRequire("/Users/emile/Allofresh/PRISM/package.json");
const k16 = req("/Users/emile/Allofresh/PRISM/node_modules/rehype-katex/node_modules/katex");
const o = { throwOnError: false, trust: false, strict: "ignore", maxExpand: 1000, maxSize: 30 };
const f = ["\\frac{a}{b}+\\sqrt{n^2+1}", "\\sum_{i=0}^{n} \\frac{i}{2} = \\frac{n(n+1)}{4}", "E = mc^2 + \\int_0^\\infty e^{-x^2}\\,dx + \\alpha_1 + \\beta_2 + \\gamma_3 + \\delta_4 + \\epsilon_5 + \\zeta_6 + \\eta_7 + \\theta_8 + \\iota_9"];
const body = (_inline) => f.map((x, i) => `<p style="width:380px;border:1px dashed #ccc;font:16px serif">Math ${i}: ${k16.renderToString(x, { ...o, displayMode: false })} end.</p>`).join("");
const page = (css) => `<!doctype html><meta charset=utf-8><link rel=stylesheet href="${css}"><body>${body()}</body>`;
writeFileSync(resolve("k-mismatch.html"), page("k19.css")); writeFileSync(resolve("k-match.html"), page("k16.css"));
const c = await launch(9700 + Math.floor(Math.random() * 90));
const out = {};
try {
  for (const [n, file] of [["markup0.16_css0.19 (current app)", "k-mismatch.html"], ["markup0.16_css0.16 (matched)", "k-match.html"]]) {
    await c.goto("file://" + resolve(file)); await new Promise(r => setTimeout(r, 600));
    out[n] = await c.ev(`[...document.querySelectorAll('p')].map(p=>{const k=p.querySelector('.katex');const r=k.getBoundingClientRect();const b=p.getBoundingClientRect();return {katexW:Math.round(r.width),katexH:Math.round(r.height),paraH:Math.round(b.height),overflowsParagraph:r.right>b.right+1,strutH:(()=>{const s=p.querySelector('.strut');return s?Math.round(s.getBoundingClientRect().height):null})()}})`);
    const shot = await c.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(resolve(file.replace(".html", ".png")), Buffer.from(shot.data, "base64"));
  }
} finally { await c.close(); }
console.log(JSON.stringify(out, null, 1));
