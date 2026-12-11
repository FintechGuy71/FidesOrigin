import { EDITORIAL_SLUGS, EditorialArt } from "@/components/art/EditorialArt";

/* ================================================================
   ART IMAGE — 全站插画的统一入口
   ================================================================
   v1：按 slug 生成 AVIF/WebP srcSet，指向 public/art/v2/ 下的 17 幅位图。
   v2：17 幅位图全部由 components/art/ 下的代码绘制 SVG 取代。
   v3：插画重绘为 public/illustrations/ 下的位图（art-<slug>.jpg）。
   v4：位图在深色仪表盘审美上「AI 味」过重，改回代码绘制的仪器图版
       （components/art/EditorialArt）。调用方仍然传 "/art/<slug>.webp"
       —— 25 个 legacy 调用点一行未改 —— 本组件按 slug 映射到场景。

   外层 .art-picture 承担布局，内层 div 承担尺寸（legacy CSS 仍按
   .editorial-hero-art / .blog-thumb / .scenario-art 命中），
   最内层的 .fio-art 绝对定位铺满 —— 见 css/fio-art.css。
   插画是纯装饰（调用点一律 alt=""），因此图版 aria-hidden。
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

export default function ArtImage({ src, className, fill = false }: ArtImageProps) {
  const fileName = src.split("/").pop() || src;
  const slug = fileName.replace(/\.webp$/, "").replace(/-1200$/, "");
  if (!EDITORIAL_SLUGS.includes(slug)) return null;

  return (
    <div className={fill ? "art-picture-fill" : "art-picture"}>
      <div className={className}>
        <EditorialArt slug={slug} />
      </div>
    </div>
  );
}
