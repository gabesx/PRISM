"use client";

import { useEffect, useEffectEvent, type RefObject } from "react";

type Ref = RefObject<HTMLElement | null>;
export type DismissOptions = {
  open: boolean;
  /** Close the panel. It need not be stable: the latest one is called. */
  onClose: () => void;
  /** Everything that counts as "inside": the panel, and the wrapper that holds the button. A press anywhere else closes. */
  inside: readonly Ref[];
  /** The button that opened it. Escape gives it the focus back when the focus was inside (otherwise the focus would be lost with the panel). */
  trigger: Ref;
};

type Handlers = Pick<DismissOptions, "onClose" | "inside" | "trigger">;
const holds = (refs: readonly Ref[], node: EventTarget | null) => refs.some((r) => r.current?.contains(node as Node | null));

/** A press outside closes; the browser then moves the focus to what was pressed, so it is not touched here. */
export function onOutsidePress(e: Pick<MouseEvent, "target">, { inside, onClose }: Handlers) {
  if (!holds(inside, e.target)) onClose();
}

/** Escape closes and returns the focus, except while an input method is composing (that Escape cancels the composition). */
export function onDismissKey(e: Pick<KeyboardEvent, "key" | "isComposing">, { inside, trigger, onClose }: Handlers, active: Element | null) {
  if (e.key !== "Escape" || e.isComposing) return;
  const back = holds(inside, active);
  onClose();
  if (back) trigger.current?.focus();
}

/** Closes a non-modal popover, list or menu on an outside press or Escape. A modal needs a native <dialog> instead. */
export function useDismiss({ open, ...handlers }: DismissOptions) {
  const press = useEffectEvent((e: MouseEvent) => onOutsidePress(e, handlers));
  const key = useEffectEvent((e: KeyboardEvent) => onDismissKey(e, handlers, document.activeElement));
  useEffect(() => {
    if (!open) return;
    const onPress = (e: MouseEvent) => press(e);
    const onKey = (e: KeyboardEvent) => key(e);
    document.addEventListener("mousedown", onPress);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPress);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
}
