"use client";

import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";

/** How long typing must pause before the text is applied (one request per pause, not one per keystroke). */
export const TYPING_PAUSE_MS = 300;

/**
 * A text box whose value lives in the URL but is committed only after a short pause (or Enter). While the user is typing, the box owns its
 * text; when the URL's value changes for another reason (Reset, Back/Forward), the text follows it. A value we committed ourselves is
 * not echoed back over what the user is still typing.
 */
export function DebouncedInput({ initial, onCommit, ...rest }: { initial: string; onCommit: (value: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "defaultValue">) {
  const [value, setValue] = useState(initial);
  const [seen, setSeen] = useState(initial);
  const [committed, setCommitted] = useState(initial);
  const timer = useRef<number | null>(null);
  if (initial !== seen) {
    setSeen(initial);
    if (initial !== committed) setValue(initial);
  }
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  const commit = (v: string) => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setCommitted(v);
    onCommit(v);
  };
  return (
    <input
      {...rest}
      value={value}
      onChange={(e) => {
        const v = e.target.value;
        setValue(v);
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => commit(v), TYPING_PAUSE_MS);
      }}
      onKeyDown={(e) => {
        rest.onKeyDown?.(e);
        if (e.key === "Enter" && timer.current) commit(value); // apply now instead of waiting for the pause
      }}
    />
  );
}
