import { useState } from "react";

// What the reader remembers between documents. Opening a document mounts the whole workspace again (the address has another path), so pane choices, zoom, open
// folders, scroll positions and results live here, in this tab's memory, until the page is reloaded. Nothing is stored in the browser or sent anywhere.
//
// This module is also loaded by the server, where memory is shared between people: only event handlers and effects may write, and those never run there. As a
// second lock nothing is written without a window.

const memory = new Map<string, unknown>();
export const recall = <T>(key: string): T | undefined => memory.get(key) as T | undefined;
export function remember(key: string, value: unknown): void {
  if (typeof window !== "undefined") memory.set(key, value);
}
export const forgetAll = () => memory.clear();

/** useState that starts from what was remembered. (On the first page load nothing is, so the server and the browser draw the same.) */
export function useKept<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => recall<T>(key) ?? initial);
  return [value, (v) => { remember(key, v); setValue(v); }];
}
