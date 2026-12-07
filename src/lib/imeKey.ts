/**
 * True while an input method editor (Japanese, Chinese, Korean...) is composing text. During composition the Enter and arrow keys belong to the IME (they
 * confirm or pick a conversion candidate), so a handler that acts on them must stand aside. `isComposing` covers the standard order of events; older Safari
 * delivers `compositionend` before the confirming keydown, but still reports `keyCode` 229 (VK_PROCESSKEY) on it.
 */
export function isImeComposing(e: { isComposing: boolean; keyCode: number }): boolean {
  return e.isComposing || e.keyCode === 229;
}
