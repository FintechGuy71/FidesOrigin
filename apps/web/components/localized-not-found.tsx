"use client";

import { useEffect, useState } from "react";

import NotFoundView from "@/components/not-found-view";
import { htmlLang, isPrefixedLocale, type Locale } from "@/i18n/locales";

/* ================================================================
   本地化 404 —— 静态导出下唯一的 404 产物是 out/404.html。

   Vercel 对所有未匹配路径（含 /cn/*、/tw/*、/jp/*）都回落到这同一个文件，
   没有服务端可以按前缀挑语言；app/[lang]/not-found.tsx 因此在生产里永远
   不会渲染（线上实测 /cn/this-route-does-not-exist 的 <html lang> 是 en）。
   这里在客户端按 pathname 首段判定语言，把文档语言与面板内容一并换掉。

   首帧必须与构建产物一致（英文），否则水合报错；换语言只发生在 effect 里。
   换语言之前用 .nf-pending 藏起面板，避免英文一闪而过 —— 该类只在 <html>
   带 js 类时生效（见 css/fio-surface.css），无脚本访客仍直接看到英文面板。

   标签页标题刻意保持英文：React 会在水合后的某次提交里重写它托管的标题节点，
   与本组件的 effect 抢时序，九次实测里五次被写回英文。留一个稳定值更好。
   ================================================================ */
export default function LocalizedNotFound() {
  const [lang, setLang] = useState<Locale>("en");
  const [pending, setPending] = useState(true);

  useEffect(() => {
    const first = window.location.pathname.split("/")[1] || "";
    const next: Locale = isPrefixedLocale(first) ? first : "en";
    if (next !== "en") document.documentElement.lang = htmlLang[next];
    setLang(next);
    setPending(false);
  }, []);

  return <NotFoundView lang={lang} pending={pending} />;
}
