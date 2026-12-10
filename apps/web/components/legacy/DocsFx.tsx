"use client";

import { useEffect } from "react";
import { copyText } from "@/lib/clipboard";

type Props = { copyLabel: string; copiedLabel: string; copyFailedLabel: string; sidebarLabel: string };

export default function DocsFx({ copyLabel, copiedLabel, copyFailedLabel, sidebarLabel }: Props) {
  useEffect(() => {
    const sidebar = document.getElementById("docsSidebar");
    const toggle = document.getElementById("sidebarToggle");
    if (toggle) {
      const visible = (toggle.textContent || "Documentation Menu").replace(/\s+/g, " ").trim();
      /* CJK 标签用全角冒号且其后无空格；拉丁用 ": "。与演示页、验证中心同一类问题。 */
      const sep = sidebarLabel.charCodeAt(0) > 0x2e80 ? "：" : ": ";
      toggle.setAttribute("aria-label", sidebarLabel + sep + visible);
    }
    if (toggle && sidebar) toggle.setAttribute("aria-controls", "docsSidebar");
    const setSidebarActive = (active: boolean) => {
      sidebar?.classList.toggle("active", active);
      toggle?.setAttribute("aria-expanded", active ? "true" : "false");
    };
    const onToggle = () => {
      if (!sidebar || !toggle) return;
      setSidebarActive(!sidebar.classList.contains("active"));
    };
    const onSidebarClick = (event: Event) => {
      if ((event.target as Element | null)?.closest?.("a[href]")) setSidebarActive(false);
    };
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !sidebar?.classList.contains("active")) return;
      setSidebarActive(false);
      toggle?.focus();
    };
    toggle?.addEventListener("click", onToggle);
    sidebar?.addEventListener("click", onSidebarClick);
    document.addEventListener("keydown", onKeydown);

    const timers = new Map<Element, ReturnType<typeof setTimeout>>();
    document.querySelectorAll<HTMLButtonElement>(".docs-code-copy").forEach((btn) => {
      btn.textContent = copyLabel;
      btn.setAttribute("aria-live", "polite");
    });

    // Code regions can overflow after font loading; a stable focus stop is valid before and after resize.
    document.querySelectorAll<HTMLElement>(".docs-code-block > pre").forEach((pre) => {
      pre.tabIndex = 0;
    });

    const onCopy = async (event: Event) => {
      const btn = (event.target as Element).closest<HTMLButtonElement>(".docs-code-copy");
      if (!btn || btn.disabled) return;
      const code = btn.closest(".docs-code-block")?.querySelector("pre")?.textContent || "";
      if (!code) return;
      btn.disabled = true;
      const copied = await copyText(code);
      btn.disabled = false;
      btn.textContent = copied ? copiedLabel : copyFailedLabel;
      btn.setAttribute("aria-label", copied ? copiedLabel : copyFailedLabel);
      btn.classList.toggle("copied", copied);
      clearTimeout(timers.get(btn));
      timers.set(btn, setTimeout(() => {
        btn.textContent = copyLabel;
        btn.setAttribute("aria-label", copyLabel);
        btn.classList.remove("copied");
      }, 2000));
    };
    document.addEventListener("click", onCopy);
    document.documentElement.dataset.docsReady = "true";

    return () => {
      toggle?.removeEventListener("click", onToggle);
      sidebar?.removeEventListener("click", onSidebarClick);
      document.removeEventListener("keydown", onKeydown);
      document.removeEventListener("click", onCopy);
      timers.forEach((timer) => clearTimeout(timer));
      delete document.documentElement.dataset.docsReady;
    };
  }, [copyLabel, copiedLabel, copyFailedLabel, sidebarLabel]);

  return null;
}
