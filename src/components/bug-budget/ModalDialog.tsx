"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * A modal on the browser's own `<dialog>`: the page behind it is inert (no Tab, click or screen-reader access), focus stays inside, Esc
 * closes it, and it sits in the top layer so no z-index fights. Mount it only while it should be open; unmounting closes it and puts
 * focus back where it was. `lightDismiss` also closes on a click on the backdrop (a click on the dialog element itself, never on its
 * content).
 */
export function ModalDialog({ label, onClose, className, lightDismiss = false, children }: { label: string; onClose: () => void; className?: string; lightDismiss?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closedByUnmount = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closedByUnmount.current = false;
    if (!dialog.open) dialog.showModal();
    return () => {
      closedByUnmount.current = true; // our own close() below must not call onClose again
      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={className}
      onClose={(e) => {
        // React lets a nested dialog's `close` bubble through the component tree (the browser does not): only this dialog's own close counts.
        if (e.target !== e.currentTarget || closedByUnmount.current) return;
        onClose(); // Esc (or the platform's back gesture): the parent drops the dialog from the tree
      }}
      onClick={lightDismiss ? (e) => { if (e.target === e.currentTarget) onClose(); } : undefined}
    >
      {children}
    </dialog>
  );
}
