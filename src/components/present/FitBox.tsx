"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

/**
 * Shows `children` whole, with no scrolling: if they're taller or wider than
 * the box, they're scaled down (CSS zoom, so text re-wraps at the smaller size
 * and stays sharp) until they fit. Never scaled up. Re-fits after every render
 * (new votes, answers, a toggle), when the box changes size and once the web
 * fonts are in. For projector views, where nothing may scroll.
 *
 * The box is a flex column that centers its content vertically when there's
 * room (and starts at the top when there isn't, so overflow is measurable).
 */
export function FitBox({
  children,
  className = "",
  innerClassName = "",
  min = 0.25,
  testId,
}: {
  children: React.ReactNode;
  className?: string;
  innerClassName?: string;
  /** The smallest scale (1 = as designed). */
  min?: number;
  testId?: string;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);

  const fit = useCallback(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    let z = 1;
    i.style.zoom = "1";
    // Strict: even 1px over would clip the last line.
    const over = () => o.scrollHeight > o.clientHeight || o.scrollWidth > o.clientWidth;
    // Text re-wraps as it shrinks, so the right scale is found in a few steps.
    for (let n = 0; n < 16 && z > min && over(); n++) {
      const ratio = Math.min(o.clientHeight / o.scrollHeight, o.clientWidth / o.scrollWidth);
      z = Math.max(min, z * Math.min(0.97, ratio));
      i.style.zoom = String(z);
    }
    o.dataset.zoom = z.toFixed(2);
  }, [min]);

  // After every render: content may have changed.
  useLayoutEffect(fit);

  useEffect(() => {
    const o = outer.current;
    if (!o) return;
    const ro = new ResizeObserver(() => fit());
    ro.observe(o);
    void document.fonts?.ready.then(() => fit());
    return () => ro.disconnect();
  }, [fit]);

  return (
    <div ref={outer} data-testid={testId} className={`flex min-h-0 min-w-0 flex-col justify-center-safe overflow-hidden ${className}`}>
      <div ref={inner} className={`min-w-0 ${innerClassName}`}>
        {children}
      </div>
    </div>
  );
}
