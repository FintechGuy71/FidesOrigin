import { EditorialArt } from "@/components/art/EditorialArt";

/* ================================================================
   ARTICLE COVER — 博客文章的墨色封面带
   ================================================================
   v1：文章页没有图。
   v2：封面带渲染 components/art/EditorialArt 的代码绘制 SVG。
   v3：改用 public/illustrations/ 的重绘位图。
   v4：位图「AI 味」过重，改回代码绘制的仪器图版 —— 索引页缩略图与
       文章页封面带因此是同一张图版（同一 slug），20 个文章页面文件
       一行未改（ArticleCover 仍由 i18n/legacy-route 注入）。
   插画是纯装饰（aria-hidden），标题与正文仍由页面自己提供，
   SEO 与无障碍语义不变。
   ================================================================ */

export default function ArticleCover({ slug }: { slug: string }) {
  return (
    <div className="article-cover">
      <div className="container">
        <div className="article-cover-frame">
          <EditorialArt slug={slug} />
        </div>
      </div>
    </div>
  );
}
