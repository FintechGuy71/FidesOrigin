import type { Subject } from "./Studio";

type ImageSubject = Subject | "check" | "plans" | "testnet" | "connect" | "manual" | "release" | "record" | "ledger" | "relay";

export function StudioImage({ subject, priority = false, compact = false }: {
  subject: ImageSubject;
  priority?: boolean;
  compact?: boolean;
}) {
  const path = "/studio/" + subject;
  return (
    // The static export serves two precompressed sizes without an image service.
    // eslint-disable-next-line @next/next/no-img-element
    <img className="studio-image" src={path + ".avif"} alt="" width="1440" height="1080"
      srcSet={path + "-720.avif 720w, " + path + ".avif 1440w"}
      sizes={compact ? "(max-width: 720px) 93vw, 390px" : "(max-width: 800px) 96vw, (max-width: 1440px) 46vw, 680px"}
      loading={priority ? "eager" : "lazy"} decoding="async" />
  );
}
