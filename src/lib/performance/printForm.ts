/**
 * Print one element on its own, so the browser's "Save as PDF" gets just the
 * form (no menu, filters or buttons) on A4. The element is cloned into a hidden
 * iframe that carries the page's stylesheets, which avoids the blank trailing
 * pages that hiding everything else with CSS leaves behind.
 */
/**
 * A print-ready copy of the form: typed values and ticks carried over, dates as
 * text, and (optionally) the blank numbered rows dropped with each section
 * renumbered, so a form sent by email isn't pages of empty lines.
 */
export function buildPrintClone(source: HTMLElement, opts: { skipEmptyRows?: boolean } = {}): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement;
  // outerHTML would carry an input's original attribute, not what was typed since.
  const live = source.querySelectorAll("input");
  clone.querySelectorAll("input").forEach((input, i) => {
    if (input.type !== "checkbox") input.setAttribute("value", live[i]?.value ?? "");
  });

  // Same for a checkbox: carry over whether it is ticked.
  const liveChecks = source.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  clone.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((box, i) => {
    box.toggleAttribute("checked", liveChecks[i]?.checked ?? false);
  });

  // A date input prints its picker icon and a "dd/mm/yyyy" placeholder when empty.
  // Print the date as text instead ("1 December 2025"), or nothing.
  clone.querySelectorAll<HTMLInputElement>('input[type="date"]').forEach((input) => {
    const text = document.createElement("span");
    const value = input.getAttribute("value") ?? "";
    text.textContent = value
      ? new Date(`${value}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
      : "";
    input.replaceWith(text);
  });

  if (opts.skipEmptyRows) {
    clone.querySelectorAll('tr[data-empty-row="true"]').forEach((row) => row.remove());
    clone.querySelectorAll("tbody").forEach((section) => {
      section.querySelectorAll("td[data-no]").forEach((cell, i) => {
        cell.textContent = String(i + 1);
      });
    });
  }
  return clone;
}

export function printElement(elementId: string, documentTitle: string, opts: { skipEmptyRows?: boolean } = {}): void {
  const source = document.getElementById(elementId);
  if (!source) return;
  const clone = buildPrintClone(source, opts);

  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    return;
  }

  doc.title = documentTitle;
  const sheets = [...document.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style')].map((n) => n.cloneNode(true));
  const print = doc.createElement("style");
  print.textContent = `
    @page { size: A4; margin: 10mm; }
    html, body { background: #fff !important; margin: 0; }
    #${elementId} { box-shadow: none !important; padding: 0 !important; }
    #${elementId} .wa-scroll { overflow: visible !important; }
    #${elementId} .wa-min { min-width: 0 !important; }
    #${elementId} input { appearance: none; -moz-appearance: textfield; background: transparent; border: 0; }
    #${elementId} tr { break-inside: avoid; }
  `;
  const pending = sheets.filter((n) => n instanceof HTMLLinkElement) as HTMLLinkElement[];
  let started = false;
  const go = () => {
    if (started) return;
    started = true;
    const previousTitle = document.title;
    document.title = documentTitle; // Chrome names the saved PDF after the top document
    win.addEventListener("afterprint", () => {
      document.title = previousTitle;
      iframe.remove();
    });
    win.focus();
    win.print();
  };

  sheets.forEach((n) => doc.head.appendChild(n));
  doc.head.appendChild(print);
  doc.body.appendChild(clone);

  let waiting = pending.length;
  if (waiting === 0) go();
  pending.forEach((link) => {
    const done = () => --waiting <= 0 && go();
    link.addEventListener("load", done);
    link.addEventListener("error", done);
  });
  setTimeout(go, 2000); // never leave the user waiting on a slow stylesheet
}
