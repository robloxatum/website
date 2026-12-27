"use client";

import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { wheelBlur, wheelColorIndex, WHEEL_MAX_SLICES, type Entrant } from "@/lib/raffle";

/** How long the usual spin takes. */
export const SPIN_MS = 6000;

/** Before the first spin: the pointer in the middle of the first slice, not on an edge. */
export const startRotation = (count: number) => -180 / Math.max(count, 1);

/** prefers-reduced-motion, kept up to date. */
export function useReducedMotion() {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    () => false,
  );
}

/** Maize and blue, in this order around every wheel (see wheelColorIndex). */
const SLICE_COLORS = [
  { fill: "#0b2a4a", text: "#ffffff" }, // navy
  { fill: "#f2c40f", text: "#081f40" }, // maize
  { fill: "#1e4f8a", text: "#ffffff" }, // blue
  { fill: "#f7dc6f", text: "#081f40" }, // light maize
];

function sliceColor(i: number, count: number) {
  return SLICE_COLORS[wheelColorIndex(i, count)];
}

/**
 * How the wheel looks spinning fast: its colors averaged (as light mixes,
 * in linear light), weighted by how many slices have each.
 */
function blurColor(count: number) {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const srgb = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  const sum = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const hex = sliceColor(i, count).fill;
    for (let k = 0; k < 3; k++) sum[k] += lin(parseInt(hex.slice(1 + 2 * k, 3 + 2 * k), 16));
  }
  return `rgb(${sum.map((v) => Math.round(srgb(v / Math.max(count, 1)))).join(" ")})`;
}

function short(name: string, max: number) {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** The angle (degrees) of a computed CSS transform (a rotation). */
function angleOf(transform: string) {
  const m = transform.match(/^matrix\(([^,]+),\s*([^,]+)/);
  return m ? (Math.atan2(Number(m[2]), Number(m[1])) * 180) / Math.PI : 0;
}

/**
 * The wheel, turned to `rotation` degrees (clockwise). Up to WHEEL_MAX_SLICES
 * names are written on their slices; more than that, the slices are plain
 * colors, and `onAngle` hears where the wheel is (as drawn) so the name
 * ticker above it can show the slice at the pointer.
 */
export function Wheel({
  entrants,
  rotation,
  animate,
  spinning,
  manual = false,
  onAngle,
  onDone,
}: {
  entrants: Entrant[];
  rotation: number;
  animate: boolean;
  /** A draw is being animated. */
  spinning: boolean;
  /** An Epic spin is turning it (and filling the name ticker): leave both alone. */
  manual?: boolean;
  /** Big wheels: where the wheel is, as drawn (every frame while it spins). */
  onAngle?: (deg: number) => void;
  onDone: () => void;
}) {
  const n = entrants.length;
  const big = n > WHEEL_MAX_SLICES;
  const R = 100;
  const slice = 360 / Math.max(n, 1);
  const fontSize = n <= 6 ? 12 : n <= 12 ? 10 : n <= 20 ? 7.5 : 6;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const point = (deg: number) => `${(R * Math.cos(rad(deg))).toFixed(3)} ${(R * Math.sin(rad(deg))).toFixed(3)}`;
  const spinRef = useRef<SVGGElement>(null);
  const blurRef = useRef<HTMLDivElement>(null);

  // Where the wheel is, as drawn: a big wheel's name ticker shows the slice
  // at the pointer (not through React state, so it can change every frame,
  // and so the winner can't show the moment a spin starts: the rotation
  // already points at them then), and the wheel blurs at speed.
  useLayoutEffect(() => {
    const blur = blurRef.current;
    const tick = big ? onAngle : undefined;
    if (manual) return;
    if (!spinning || !animate) {
      tick?.(rotation);
      return;
    }
    // The usual spin is a CSS transition: follow the wheel as it's drawn,
    // blurring it at speed (its slices would strobe).
    let raf = 0;
    let last: { t: number; deg: number } | null = null;
    const follow = () => {
      if (spinRef.current) {
        const deg = angleOf(getComputedStyle(spinRef.current).transform);
        const t = performance.now();
        tick?.(deg);
        if (blur && last && t > last.t) {
          const turned = ((deg - last.deg + 540) % 360) - 180;
          blur.style.opacity = String(wheelBlur((turned * 1000) / (t - last.t), n));
        }
        last = { t, deg };
      }
      raf = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(raf);
      if (blur) blur.style.opacity = "0";
    };
  }, [big, manual, spinning, animate, rotation, onAngle, n]);

  return (
    <div className="relative size-[min(100cqw,calc(100cqh-0.75rem),720px)]">
      {/* Pointer */}
      <svg
        aria-hidden="true"
        viewBox="0 0 40 40"
        data-epic-pointer
        className="absolute -top-3 left-1/2 z-20 size-[clamp(2rem,12cqmin,4rem)] origin-[50%_15%] -translate-x-1/2 drop-shadow-lg"
      >
        <path d="M4 4 H36 L20 36 Z" fill="#f0c413" stroke="#081f40" strokeWidth="3" strokeLinejoin="round" />
      </svg>
      <svg
        aria-hidden="true"
        viewBox="-104 -104 208 208"
        className="size-full drop-shadow-[0_30px_60px_rgb(0_0_0/0.6)]"
        data-testid="raffle-wheel"
        data-epic-target
      >
        <circle r="103" fill="#081f40" stroke="#f0c413" strokeWidth="2" />
        <g
          ref={spinRef}
          data-epic-spin
          // The slices change at once. With reduced motion, globals.css gives
          // everything a 0.01ms transition: they'd keep their old shapes for one
          // frame, and the pointer would be on a neighbor of the winner.
          className="[&_*]:transition-none"
          style={{
            transform: manual ? undefined : `rotate(${rotation}deg)`,
            transition: animate ? `transform ${SPIN_MS}ms cubic-bezier(0.12, 0.7, 0.1, 1)` : "none",
          }}
          onTransitionEnd={(e) => e.propertyName === "transform" && onDone()}
        >
          {n === 0 && <circle r={R} fill="#102c46" />}
          {n === 1 && (
            <>
              <circle r={R} fill={SLICE_COLORS[0].fill} />
              <text textAnchor="middle" dominantBaseline="middle" fontSize="14" fontWeight="800" fill={SLICE_COLORS[0].text} y="-50">
                {short(entrants[0].name, 18)}
              </text>
            </>
          )}
          {n > 1 &&
            entrants.map((e, i) => {
              const a0 = -90 + i * slice;
              const a1 = a0 + slice;
              const mid = a0 + slice / 2;
              const c = sliceColor(i, n);
              return (
                <g key={e.user_id} data-name={e.name}>
                  <path
                    d={`M0 0 L${point(a0)} A${R} ${R} 0 ${slice > 180 ? 1 : 0} 1 ${point(a1)} Z`}
                    fill={c.fill}
                    // A thin dark line between slices.
                    stroke="#061a30"
                    strokeWidth={big ? 0.45 : 0.7}
                    strokeLinejoin="round"
                  />
                  {!big && (
                    <text
                      transform={`rotate(${mid})`}
                      // Clear of the pointer, which reaches about 12 in from the rim.
                      x={R - 14}
                      textAnchor="end"
                      dominantBaseline="middle"
                      // As big as fits between the rim and the hub (about 0.62em a letter).
                      fontSize={Math.min(fontSize, 68 / (short(e.name, 18).length * 0.62)).toFixed(2)}
                      fontWeight="800"
                      fill={c.text}
                    >
                      {short(e.name, 18)}
                    </text>
                  )}
                </g>
              );
            })}
        </g>
        <circle r="13" fill="#081f40" stroke="#f0c413" strokeWidth="3" />
        <circle r="4" fill="#f0c413" />
      </svg>
      {n > 1 && (
        // At speed the slices blur: this layer fades in over the wheel (only
        // its opacity changes, so it's cheap to draw), one even color, as a
        // fast wheel really looks, so its high-contrast slices can't strobe.
        // The hub shows through.
        <div
          ref={blurRef}
          aria-hidden="true"
          data-epic-blur
          className="pointer-events-none absolute inset-[1.92%] rounded-full opacity-0"
          style={{
            // closest-side: the stops are shares of the wheel's radius (the hub ends at 14.5%).
            background: `radial-gradient(circle closest-side, transparent 0 14.5%, ${blurColor(n)} 14.5%, color-mix(in srgb, ${blurColor(n)}, #081f40 30%) 100%)`,
          }}
        />
      )}
      <p className="sr-only">{n === 0 ? "The wheel is empty." : `${n} names on the wheel.`}</p>
    </div>
  );
}
