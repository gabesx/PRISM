import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export async function launch(port = 9333) {
  const dir = mkdtempSync(join(tmpdir(), "cdp-"));
  const p = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run", "--disable-gpu", "--allow-file-access-from-files", "--window-size=1200,900", "about:blank"], { stdio: "ignore" });
  let list;
  for (let i = 0; i < 50; i++) { try { list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (list.length) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
  const page = list.find(t => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener("open", r));
  let id = 0; const pending = new Map(); const events = [];
  ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } else events.push(d); });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, (d) => d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result)); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Page.enable"); await send("Runtime.enable");
  const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
  const goto = async (url) => { await send("Page.navigate", { url }); await new Promise(r => setTimeout(r, 700)); };
  const key = async (k, opts = {}) => { const base = { key: k, code: opts.code ?? k, windowsVirtualKeyCode: opts.vk ?? 0, modifiers: opts.mod ?? 0 }; await send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: opts.text }); await send("Input.dispatchKeyEvent", { type: "keyUp", ...base }); await new Promise(r => setTimeout(r, 120)); };
  const tab = (shift) => key("Tab", { code: "Tab", vk: 9, mod: shift ? 8 : 0 });
  const enter = () => key("Enter", { code: "Enter", vk: 13, text: "\r" });
  const esc = () => key("Escape", { code: "Escape", vk: 27 });
  const media = (features) => send("Emulation.setEmulatedMedia", { features });
  const close = async () => { try { await send("Browser.close"); } catch {} p.kill(); };
  return { send, ev, goto, key, tab, enter, esc, media, close, events };
}
