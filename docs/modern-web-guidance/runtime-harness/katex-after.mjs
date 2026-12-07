// Phase 3 DEP-01/02: the renderer and the stylesheet are now the same katex (0.19.1). Measures real layout in headless Chrome.
import { launch } from "./cdp.mjs";
import { writeFileSync, copyFileSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
const ROOT = "/Users/emile/Allofresh/PRISM";
const req = createRequire(ROOT + "/package.json");
const katex = req("katex");
const dir = mkdtempSync(join(tmpdir(), "katex-after-"));
const cssSrc = ROOT + "/node_modules/katex/dist/katex.min.css";
// the css references ./fonts/; copy next to it
import { cpSync } from "node:fs";
cpSync(ROOT + "/node_modules/katex/dist/fonts", join(dir, "fonts"), { recursive: true });
copyFileSync(cssSrc, join(dir, "katex.min.css"));
const o = { throwOnError: false, trust: false, strict: "ignore", maxExpand: 1000, maxSize: 30 };
const cases = {
  fraction: ["\\frac{a}{b}+\\sqrt{n^2+1}", false],
  "sub+sup": ["x_1^2 + y_{ij}^{k} + \\alpha_1 + \\beta_2", false],
  sum: ["\\sum_{i=0}^{n} \\frac{i}{2} = \\frac{n(n+1)}{4}", false],
  matrix: ["\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}\\begin{bmatrix}1&0\\\\0&1\\end{bmatrix}", false],
  inline: ["E=mc^2", false],
  long: ["E = mc^2 + \\int_0^\\infty e^{-x^2}\\,dx + \\alpha_1 + \\beta_2 + \\gamma_3 + \\delta_4 + \\epsilon_5 + \\zeta_6 + \\eta_7 + \\theta_8 + \\iota_9", false],
  display: ["\\int_0^1 x^2\\,dx = \\tfrac13", true],
};
const body = Object.entries(cases).map(([n, [t, d]]) => `<p data-n="${n}" style="width:380px;border:1px dashed #ccc;font:16px serif">${n}: ${katex.renderToString(t, { ...o, displayMode: d })} end.</p>`).join("");
writeFileSync(join(dir, "a.html"), `<!doctype html><meta charset=utf-8><link rel=stylesheet href="katex.min.css"><body>${body}</body>`);
const c = await launch(9800 + Math.floor(Math.random() * 90));
try {
  await c.goto("file://" + join(dir, "a.html")); await new Promise(r => setTimeout(r, 800));
  const res = await c.ev(`[...document.querySelectorAll('p')].map(p=>{const k=p.querySelector('.katex');const r=k.getBoundingClientRect();const b=p.getBoundingClientRect();
    const base=p.querySelector('.katex-html .mord')||k; const sub=p.querySelector('.msupsub .mord, .msupsub .mathnormal');
    const fs=e=>e?parseFloat(getComputedStyle(e).fontSize):null;
    return {case:p.dataset.n,katexW:Math.round(r.width),katexH:Math.round(r.height),overflowsParagraph:r.right>b.right+1,baseFontPx:fs(base),scriptFontPx:fs(sub),hasKatexBase:!!p.querySelector('.katex-base'),hasLegacyBase:!!p.querySelector('.base'),fontsLoaded:document.fonts.check('16px KaTeX_Main')}})`);
  console.log(JSON.stringify(res, null, 1));
  const shot = await c.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(new URL("./results/katex-after-0.19.1.png", import.meta.url), Buffer.from(shot.data, "base64"));
  writeFileSync(new URL("./results/katex-after-0.19.1.json", import.meta.url), JSON.stringify(res, null, 1));
} finally { await c.close(); }
