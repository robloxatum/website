// What a page can only know in the browser, but needs before it's first drawn,
// or things would move once it finds out: whether someone is signed in, and
// whether to show "Get the app". A tiny script at the top of the page
// (app/layout.tsx) marks <html>; the signed-in: and install-bar: variants in
// globals.css use the marks. No runtime imports: the unit tests run this file
// directly with Node.

/** When "Get the app" was closed (localStorage). */
export const INSTALL_BAR_KEY = "install-bar-dismissed-at";
/** Closing it hides it for this long. */
const QUIET_DAYS = 30;

/**
 * data-signed-in: there's a sign-in cookie. Only for sizes and the bar, never
 * for access: the server and RLS decide that.
 * data-install-bar: signed in, on a phone or iPad browser, not in the app
 * already, not in Instagram & co. (`inApp`, a RegExp source), not closed lately.
 */
export function firstPaintScript(inApp: string): string {
  return `(function(){try{
var d=document.documentElement.dataset,n=navigator,u=n.userAgent;
if(!/(^|; )sb-[^=;]+-auth-token(\\.\\d+)?=[^;]/.test(document.cookie))return;
d.signedIn="";
var phone=/iPhone|iPad|iPod|Android/i.test(u)||(/Macintosh/.test(u)&&n.maxTouchPoints>1);
if(!phone||new RegExp(${JSON.stringify(inApp)},"i").test(u)||n.standalone===true||matchMedia("(display-mode: standalone)").matches)return;
var at=Number(localStorage.getItem(${JSON.stringify(INSTALL_BAR_KEY)}));
if(!at||Date.now()-at>${QUIET_DAYS * 24 * 60 * 60 * 1000})d.installBar="";
}catch(e){}})()`;
}
