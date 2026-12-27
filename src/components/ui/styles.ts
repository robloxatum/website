/**
 * Shared class recipes for the design system. Use these (or the components
 * built on them) instead of one-off styling on pages.
 */

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md" | "lg";

const base =
  "inline-flex select-none items-center justify-center gap-2 rounded-[10px] font-semibold whitespace-nowrap " +
  "transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out " +
  "active:translate-y-px disabled:pointer-events-none disabled:opacity-60 [&_svg]:size-[1.15em] [&_svg]:shrink-0";

const variants: Record<ButtonVariant, string> = {
  primary:
    "bg-maize text-navy hover:bg-maize-hover shadow-[0_10px_28px_-14px_rgb(240_196_19/0.65)]",
  secondary:
    "border border-line bg-white/[0.03] text-fg hover:border-fg-3/70 hover:bg-white/[0.07]",
  ghost: "text-fg-2 hover:bg-white/[0.06] hover:text-fg",
  danger: "border border-bad/50 bg-bad/10 text-bad hover:bg-bad/20 hover:text-fg",
};

const sizes: Record<ButtonSize, string> = {
  sm: "min-h-11 px-3.5 text-sm",
  md: "min-h-11 px-5 text-[15px]",
  lg: "min-h-13 px-6 text-base",
};

export function button({
  variant = "primary",
  size = "md",
  full = false,
  className = "",
}: { variant?: ButtonVariant; size?: ButtonSize; full?: boolean; className?: string } = {}) {
  return `${base} ${variants[variant]} ${sizes[size]} ${full ? "w-full" : ""} ${className}`;
}

/** Solid backdrop for outline buttons over a picture, so it doesn't show through behind the text. */
export const overPicture = "bg-bg/85! backdrop-blur-sm";

/** Card surface: layered navy with a soft top light. */
export const card =
  "rounded-2xl border border-line/70 bg-linear-to-b from-surface to-[#0d2741] shadow-card";

/** Interactive card: lifts slightly on hover/focus. */
export const cardInteractive =
  `${card} transition-[transform,box-shadow,border-color] duration-200 ease-out ` +
  "hover:-translate-y-0.5 hover:border-fg-3/50 hover:shadow-lift focus-visible:-translate-y-0.5";

/** Page container widths. */
export const container = "mx-auto w-full max-w-6xl px-4 sm:px-6";

/** Form controls. The border is 3:1+ against every surface (WCAG 1.4.11), so the box itself is visible. */
export const field =
  "box-border block w-full min-w-0 max-w-full min-h-12 rounded-[10px] border border-fg-3/70 bg-bg-2 px-4 py-3 text-base text-fg " +
  "placeholder:text-fg-3/70 transition-[border-color,box-shadow] duration-150 " +
  "focus:border-maize focus:outline-none focus:ring-3 focus:ring-maize/25 disabled:opacity-60";
/** An on/off setting: put it on `<input type="checkbox" role="switch">`. Forced colors: the browser's own checkbox. */
export const switchInput =
  "relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full border border-fg-3/70 bg-bg-2 transition-colors duration-150 " +
  "before:absolute before:top-0.5 before:left-0.5 before:size-4.5 before:rounded-full before:bg-fg-2 before:transition-transform before:duration-150 " +
  "checked:border-maize checked:bg-maize checked:before:translate-x-5 checked:before:bg-navy disabled:opacity-60 " +
  "forced-colors:size-5 forced-colors:appearance-auto forced-colors:before:hidden";
export const label = "mb-1.5 block text-sm font-semibold text-fg";
