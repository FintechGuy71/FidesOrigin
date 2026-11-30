"use client";

import Image from "@/components/ArtImage";
import { useEffect, useRef, useState } from "react";

type DeferredArtworkProps = {
  src: string;
  sizes: string;
  className: string;
};

export default function DeferredArtwork({ src, sizes, className }: DeferredArtworkProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [shouldLoad, setShouldLoad] = useState(false);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || shouldLoad) return;
    if (!("IntersectionObserver" in window)) {
      setShouldLoad(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setShouldLoad(true);
      observer.disconnect();
    }, { rootMargin: "240px 0px" });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [shouldLoad]);

  return (
    <div ref={frameRef} style={{ position: "absolute", inset: 0 }}>
      {shouldLoad && <Image src={src} alt="" fill sizes={sizes} className={className} />}
    </div>
  );
}
