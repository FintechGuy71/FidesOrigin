import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// This function is serialized verbatim. It only handles failed Next assets
// during initial navigation. Never refresh an active form or retry a submission.
function watchFirstPaint() {
  const revision = document.currentScript.dataset.foRollout;
  document.currentScript.remove();
  if (!/^[0-9a-f]{40}$/.test(revision)) return;
  // The browser can restore form values without dispatching an input event.
  if (performance.getEntriesByType?.("navigation")[0]?.type === "back_forward") return;
  const key = "fo:asset-reload";
  const initial = location.href;
  const stop = new AbortController();
  const options = {capture: true, signal: stop.signal};
  let checking = false;
  const disarm = () => stop.abort();
  for (const name of ["beforeinput", "input", "change", "submit", "keydown", "pointerdown", "pagehide"])
    window.addEventListener(name, disarm, options);
  window.addEventListener("load", () => { if (!checking) disarm(); }, {once: true});
  window.addEventListener("error", async event => {
    const node = event.target;
    const src = node instanceof HTMLScriptElement ? node.src :
      node instanceof HTMLLinkElement && node.rel === "stylesheet" ? node.href : "";
    if (checking || !src || !src.startsWith(location.origin + "/_next/static/")) return;
    checking = true;
    const deadline = setTimeout(disarm, 6000);
    try {
      if (Date.now() - Number(sessionStorage.getItem(key)) < 120000) return;
      const response = await fetch(location.pathname, {
        cache: "no-store", credentials: "omit", redirect: "error",
        headers: {Accept: "text/html"}, signal: stop.signal
      });
      if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return;
      const next = (await response.text()).match(/<meta\s+name="fidesorigin-revision"\s+content="([a-f0-9]{40})"/)?.[1];
      if (next && next !== revision && !stop.signal.aborted && location.href === initial) {
        sessionStorage.setItem(key, String(Date.now()));
        location.reload();
      }
    } catch {
      // Keep the rendered document if the revision or retry guard is unavailable.
    } finally {
      clearTimeout(deadline);
      disarm();
    }
  }, options);
}

// Next emits styles and async chunks before a regular <head> script. Install
// this guard ahead of those requests, outside React's tree. Only expose the
// public revision already present in the page. Never alter the admin export.
const root = fileURLToPath(new URL("../out/", import.meta.url));
let pages = 0;
for (const entry of readdirSync(root, { recursive: true })) {
  if (!entry.endsWith(".html") || /^admin[\\/]/.test(entry)) continue;
  const target = join(root, entry);
  const html = readFileSync(target, "utf8");
  if (!html.includes('name="fidesorigin-snapshot"')) continue;
  const revision = html.match(/<meta\s+name="fidesorigin-revision"\s+content="([a-f0-9]{40})"/)?.[1] ?? "";
  const guard = '<script data-fo-rollout="' + revision + '">(' + watchFirstPaint.toString() + ')();</script>';
  const first = html.search(/<(?:link|script)\b/);
  if (first < 0 || first >= html.indexOf("</head>")) throw Error("Missing head assets in " + entry);
  if (!html.includes("<script data-fo-rollout=")) {
    writeFileSync(target, html.slice(0, first) + guard + html.slice(first));
  }
  pages++;
}
if (!pages) throw Error("No public snapshots in the static export");
console.log("Verified early asset recovery on " + pages + " public documents.");
