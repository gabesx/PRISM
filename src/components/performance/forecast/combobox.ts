// Pure keyboard logic for the people picker (an ARIA 1.2 combobox with a listbox popup), kept out of the component so it can be tested without a DOM.

export type ComboState = { open: boolean; active: number };
export type ComboResult = { state: ComboState; /** Index of the option to choose, if the key chose one. */ select: number | null; preventDefault: boolean };

export const initialCombo: ComboState = { open: false, active: -1 };

/** `count` is the number of options currently listed. Arrow keys wrap; Enter chooses the active option; Escape closes. */
export function comboKey(s: ComboState, key: string, count: number): ComboResult {
  const none = (state: ComboState, preventDefault = false): ComboResult => ({ state, select: null, preventDefault });
  switch (key) {
    case "ArrowDown":
      if (!s.open) return none({ open: true, active: count > 0 ? 0 : -1 }, true);
      return none({ open: true, active: count === 0 ? -1 : (s.active + 1) % count }, true);
    case "ArrowUp":
      if (!s.open) return none({ open: true, active: count > 0 ? count - 1 : -1 }, true);
      return none({ open: true, active: count === 0 ? -1 : s.active <= 0 ? count - 1 : s.active - 1 }, true);
    case "Home": return s.open && count > 0 ? none({ open: true, active: 0 }, true) : none(s);
    case "End": return s.open && count > 0 ? none({ open: true, active: count - 1 }, true) : none(s);
    case "Enter":
      if (s.open && s.active >= 0 && s.active < count) return { state: { open: false, active: -1 }, select: s.active, preventDefault: true };
      return none(s, s.open); // an open list swallows Enter so it does not submit the surrounding form
    case "Escape": return s.open ? none({ open: false, active: -1 }, true) : none(s);
    case "Tab": return none({ open: false, active: -1 });
    default: return none(s);
  }
}

/** A new result list resets the highlight so it never points past the end. */
export const clampActive = (s: ComboState, count: number): ComboState => (s.active < count ? s : { ...s, active: count > 0 ? 0 : -1 });

export const optionId = (listId: string, index: number) => `${listId}-opt-${index}`;
