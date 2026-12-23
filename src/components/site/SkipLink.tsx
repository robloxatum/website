/**
 * "Skip to content": the first Tab stop on every page with the header, hidden
 * until focused. Jumps past the header and nav to <main id="main" tabIndex={-1}>.
 */
export function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only rounded-[10px] bg-maize font-semibold text-navy focus:not-sr-only focus:fixed focus:top-[max(0.75rem,env(safe-area-inset-top))] focus:left-3 focus:z-60 focus:px-4 focus:py-3 focus:outline-fg"
    >
      Skip to content
    </a>
  );
}
