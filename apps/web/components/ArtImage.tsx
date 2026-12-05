type ArtImageProps = {
  src: string;
  alt?: string;
  width?: number;
  height?: number;
  priority?: boolean;
  loading?: "eager" | "lazy";
  className?: string;
  sizes?: string;
  fill?: boolean;
};

const LANDSCAPE_IMAGES = new Set([
  "travel-rule-on-chain",
  "ofac-sanctions-screening-blockchain",
  "hong-kong-stablecoin-license",
  "mica-stablecoin-compliance",
  "why-on-chain-compliance",
  "scenario-stablecoin-controls",
  "scenario-rwa-controls",
  "scenario-wallet-controls",
]);

export default function ArtImage({ src, alt = "", width, height, priority = false, loading, className, sizes, fill = false }: ArtImageProps) {
  const fileName = src.split("/").pop() || src;
  const slug = fileName.replace(/\.webp$/, "").replace(/-1200$/, "");
  const isLandscape = LANDSCAPE_IMAGES.has(slug);
  const widths = isLandscape ? [480, 768, 1024, 1536] : [960, 1280, 1600, 2048];
  const largest = widths[widths.length - 1];
  const intrinsicHeight = Math.round(largest * (isLandscape ? 900 / 1536 : 1900 / 2048));
  const defaultSizes = isLandscape
    ? "(min-width: 601px) 280px, calc(100vw - 40px)"
    : slug === "hero-network"
      ? "(min-width: 1360px) 610px, (min-width: 960px) 54vw, 100vw"
      : "(min-width: 1360px) 540px, (min-width: 1024px) 42vw, 100vw";
  const srcSet = (extension: "avif" | "webp") => widths.map(size => `/art/v2/${slug}-${size}.${extension} ${size}w`).join(", ");

  return (
    <picture className={fill ? "art-picture-fill" : "art-picture"}>
      <source type="image/avif" srcSet={srcSet("avif")} sizes={sizes ?? defaultSizes} />
      <source type="image/webp" srcSet={srcSet("webp")} sizes={sizes ?? defaultSizes} />
      <img
        src={`/art/v2/${slug}-${largest}.webp`}
        srcSet={srcSet("webp")}
        sizes={sizes ?? defaultSizes}
        width={width ?? largest}
        height={height ?? intrinsicHeight}
        className={className}
        alt={alt}
        loading={loading ?? (priority ? "eager" : "lazy")}
        fetchPriority={priority ? "high" : "auto"}
        decoding="async"
      />
    </picture>
  );
}
