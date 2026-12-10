import { EDITORIAL_SLUGS } from "@/components/art/EditorialArt";

/* ================================================================
   ART IMAGE — 全站插画的统一入口
   ================================================================
   v1：按 slug 生成 AVIF/WebP srcSet，指向 public/art/v2/ 下的 17 幅位图。
   v2：17 幅位图全部由 components/art/ 下的代码绘制 SVG 取代。
   v3：插画重绘为 public/illustrations/ 下的位图（art-<slug>.jpg）。
       调用方仍然传 "/art/<slug>.webp" —— 25 个 legacy 调用点一行未改 ——
       本组件按 slug 映射到新位图。未知 slug 渲染为空。

   外层 div 承担尺寸与布局（legacy CSS 仍按 .art-picture /
   .editorial-hero-art / .blog-thumb / .scenario-art 命中），
   内层 <img> 铺满容器 —— 见 css/fio-art.css。
   ================================================================ */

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

export default function ArtImage({ src, alt = "", className, fill = false, priority, loading }: ArtImageProps) {
  const fileName = src.split("/").pop() || src;
  const slug = fileName.replace(/\.webp$/, "").replace(/-1200$/, "");
  if (!EDITORIAL_SLUGS.includes(slug)) return null;

  return (
    <div className={fill ? "art-picture-fill" : "art-picture"}>
      <img
        className={className}
        src={`/illustrations/art-${slug}.jpg`}
        alt={alt}
        loading={priority ? "eager" : loading ?? "lazy"}
        decoding="async"
      />
    </div>
  );
}
