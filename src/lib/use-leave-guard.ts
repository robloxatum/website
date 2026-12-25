import { useEffect } from "react";

const ASK = "Leave this page? What you typed in the form will be lost.";

type NavigateEvent = Event & { navigationType: string };

/** While `on`, asks before leaving the page: a link, Back, closing the tab or reloading. */
export function useLeaveGuard(on: boolean) {
  useEffect(() => {
    if (!on) return;
    let leaving = false; // said yes: don't ask twice
    const ok = () => (leaving ||= window.confirm(ASK));

    // Links, before Next's own handler sees the click.
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab or window
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.hash || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      if (ok()) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // Reload, close, another site: the browser asks, in its own words.
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!leaving) e.preventDefault();
    };
    // Back and Forward, in browsers that let a page stop them.
    const onNavigate = (e: Event) => {
      if ((e as NavigateEvent).navigationType === "traverse" && e.cancelable && !ok()) e.preventDefault();
    };
    const navigation = (window as { navigation?: EventTarget }).navigation;
    window.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onUnload);
    navigation?.addEventListener("navigate", onNavigate);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onUnload);
      navigation?.removeEventListener("navigate", onNavigate);
    };
  }, [on]);
}
