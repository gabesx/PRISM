"use client";

import { useState } from "react";
import type { MascotAnim } from "@/lib/branding/mascotAnim";

/**
 * The login mascot as an animated sprite sheet. The sheet is one ordinary static image; a clip is one row of it, stepped
 * frame by frame with CSS (`steps()`), so there is no script timer and no extra decoding. The idle clip loops; the
 * action clip plays once when the mascot is clicked or tapped (the end of the animation switches back to idle). With "reduce motion" set on the
 * device nothing moves: the first idle frame is shown.
 *
 * Every number reaching the CSS is an integer from validated settings (clamped again here), never free text.
 */

const STYLE = `
.ms-clip{display:block;width:100%;height:100%}
.ms-strip{position:absolute;top:0;left:0;background-repeat:no-repeat;background-size:100% 100%;will-change:transform;transform:translate(0,var(--ms-y))}
.ms-idle{animation:ms-play var(--ms-dur) steps(var(--ms-n)) infinite}
.ms-act{animation:ms-play var(--ms-dur) steps(var(--ms-n)) 1}
@keyframes ms-play{from{transform:translate(0,var(--ms-y))}to{transform:translate(var(--ms-x),var(--ms-y))}}
@media (prefers-reduced-motion:reduce){.ms-idle,.ms-act{animation:none}}
`;

const int = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.trunc(Number.isFinite(v) ? v : min)));

export default function MascotSprite({ src, anim, alt }: { src: string; anim: MascotAnim; alt: string }) {
  const [playing, setPlaying] = useState(false);
  const columns = int(anim.columns, 1, 32);
  const rows = int(anim.rows, 1, 32);
  const fps = int(anim.fps, 1, 30);
  const clip = playing && anim.action ? anim.action : anim.idle;
  const row = int(clip.row, 0, rows - 1);
  const frames = int(clip.frames, 1, columns);
  // Cell aspect ratio from the image's own size, so non-square cells are not stretched.
  const ratio = (anim.width / columns) / (anim.height / rows);
  const style = {
    "--ms-n": frames,
    "--ms-dur": `${(frames / fps).toFixed(3)}s`,
    // The strip is `columns` cells wide and `rows` cells tall; percentages of the strip's own size move it by whole cells.
    "--ms-x": `${(-frames / columns) * 100}%`,
    "--ms-y": `${(-row / rows) * 100}%`,
    width: `${columns * 100}%`,
    height: `${rows * 100}%`,
    backgroundImage: `url("${src}")`,
  } as React.CSSProperties;

  return (
    <div
      role="img"
      aria-label={alt}
      className="relative mx-auto w-full select-none overflow-hidden"
      style={{ aspectRatio: String(ratio), maxWidth: `${(24 * ratio).toFixed(2)}rem`, cursor: anim.action ? "pointer" : undefined }}
      onClick={anim.action ? () => { if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) setPlaying(true); } : undefined}
    >
      <style>{STYLE}</style>
      {/* key restarts the animation when the clip changes */}
      <div key={playing ? "action" : "idle"} className={`ms-strip ${playing ? "ms-act" : "ms-idle"}`} style={style} onAnimationEnd={playing ? () => setPlaying(false) : undefined} />
    </div>
  );
}
