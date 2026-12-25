"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * A modal question. Put the buttons in `actions` (a Cancel too: Esc calls
 * onCancel). Its content only exists while it's open.
 */
export function ConfirmDialog({
  open,
  title,
  onCancel,
  children,
  actions,
  error,
}: {
  open: boolean;
  title: ReactNode;
  onCancel: () => void;
  children?: ReactNode;
  actions: ReactNode;
  error?: string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  // Next keeps visited pages mounted but hidden: never leave a hidden modal open.
  useLayoutEffect(() => {
    const d = dialog.current;
    return () => d?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-title`}
      aria-describedby={children ? `${id}-body` : undefined}
      onCancel={(e) => {
        e.preventDefault(); // Esc: handled here so React state stays in step
        onCancel();
      }}
      className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-line bg-surface p-5 text-left text-fg shadow-lift backdrop:bg-black/70 sm:p-6"
    >
      {open && (
        <>
          <h3 id={`${id}-title`} className="text-lg text-fg">
            {title}
          </h3>
          {children && (
            <div id={`${id}-body`} className="mt-1 space-y-3 text-sm text-fg-2">
              {children}
            </div>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-2">{actions}</div>
          {error && (
            <p role="alert" className="mt-3 text-sm font-semibold text-bad">
              {error}
            </p>
          )}
        </>
      )}
    </dialog>
  );
}
