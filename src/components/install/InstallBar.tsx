"use client";

import { X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect } from "react";
import icon from "@/assets/brand/icon.png";
import { container } from "@/components/ui/styles";
import { INSTALL_BAR_KEY } from "@/lib/first-paint";
import { promptInstall, useInstallPrompt } from "@/lib/install-prompt";

const hide = () => void delete document.documentElement.dataset.installBar;

function dismiss() {
  try {
    localStorage.setItem(INSTALL_BAR_KEY, String(Date.now()));
  } catch {}
  hide();
}

// One size for both, so the bar's text wraps the same when "Install" replaces "How".
const action = "inline-flex min-h-11 w-20 shrink-0 items-center justify-center rounded-lg bg-maize px-2 text-sm font-bold text-navy";

/**
 * "Get the app" bar under the header, for signed-in members on a phone browser.
 * Android (when the browser offers it): installs right here. Otherwise links to
 * /install. Closing it hides it for 30 days. It's in every page, hidden until
 * lib/first-paint.ts finds it's due: that's before the page is first drawn, so
 * the bar never pushes the page down later.
 */
export function InstallBar() {
  const prompt = useInstallPrompt();
  // Closed in another tab.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === INSTALL_BAR_KEY && e.newValue) hide();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  if (prompt === "installed") return null;

  return (
    <div role="region" aria-label="Get the app" className="hidden border-b border-line/60 bg-bg-2 max-md:install-bar:block">
      <div className={`${container} flex min-h-14 items-center gap-3 py-2`}>
        <Image src={icon} alt="" className="size-9 shrink-0 rounded-lg bg-navy p-1.5" sizes="36px" />
        <p className="min-w-0 flex-1 text-sm leading-snug text-fg">
          <span className="block font-semibold">Get the app</span>
          <span className="block text-fg-2">One tap to check in, plus reminders.</span>
        </p>
        {prompt === "ready" ? (
          <button
            type="button"
            onClick={async () => {
              if ((await promptInstall()) === "accepted") dismiss();
            }}
            className={action}
          >
            Install
          </button>
        ) : (
          <Link href="/install" className={action}>
            How
          </Link>
        )}
        <button
          type="button"
          onClick={dismiss}
          aria-label="Close"
          className="grid size-11 shrink-0 place-items-center rounded-lg text-fg-2 transition-colors duration-150 hover:bg-white/[0.08]"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      </div>
    </div>
  );
}
