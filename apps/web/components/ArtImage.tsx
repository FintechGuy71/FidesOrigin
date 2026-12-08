import { EDITORIAL_SLUGS, EditorialArt } from "@/components/art/EditorialArt";

/* ================================================================
   ART IMAGE — 全站插画的统一入口
   ================================================================
   v1：按 slug 生成 AVIF/WebP srcSet，指向 public/art/v2/ 下的 17 幅位图，
       并按竖版 / 横版两套比例推导固有尺寸。

   v2：17 幅位图全部由 components/art/ 下的代码绘制 SVG 取代（首页 4 幅
       在 HeroFieldArt / CapabilityArt，内页 13 幅在 EditorialArt）。
       调用方仍然传 "/art/<slug>.webp" —— 25 个 legacy 调用点一行未改 ——
       本组件按 slug 分流到对应的 SVG 场景。

       未知 slug 渲染为空：这样不会再出现指向 404 的 <img>，也不会有 alt
       文本挂在一个坏图上。（public/art/ 下的位图仍在仓库与部署产物里，但已
       没有任何页面请求它们 —— art-precision.spec.ts 断言 /art/ 请求数为 0。）

   外层 div 承担原 <img> 的尺寸、圆角与背景（legacy CSS 仍按 .art-picture /
   .editorial-hero-art / .blog-thumb / .scenario-art 命中），
   内层 .fio-art 绝对定位铺满 —— 见 css/fio-art.css。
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

export default function ArtImage({ src, alt = "", className, fill = false }: ArtImageProps) {
  const fileName = src.split("/").pop() || src;
  const slug = fileName.replace(/\.webp$/, "").replace(/-1200$/, "");
  if (!EDITORIAL_SLUGS.includes(slug)) return null;

  return (
    <div className={fill ? "art-picture-fill" : "art-picture"}>
      <div className={className} {...(alt ? { role: "img", "aria-label": alt } : { "aria-hidden": true })}>
        <EditorialArt slug={slug} />
      </div>
    </div>
  );
}
