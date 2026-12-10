"use client";

import { useEffect, useRef, useState } from "react";

/* 折叠线以下的插画：进入视口（rootMargin 240px）才挂载 <img>。
   浏览器自带的 loading="lazy" 会在距视口约 1250px 时就开始取，
   首屏预算因此仍被这些图吃掉；这里收紧到真正接近视口才加载。 */
export default function DeferredImg({ src, alt = "", className }: { src: string; alt?: string; className?: string }) {
  const holderRef = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const holder = holderRef.current;
    if (!holder || ready) return;
    if (!("IntersectionObserver" in window)) { setReady(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setReady(true);
      observer.disconnect();
    }, { rootMargin: "240px 0px" });
    observer.observe(holder);
    return () => observer.disconnect();
  }, [ready]);

  return (
    <span ref={holderRef} className="deferred-img-holder">
      {ready ? <img src={src} alt={alt} className={className} decoding="async" /> : null}
    </span>
  );
}
