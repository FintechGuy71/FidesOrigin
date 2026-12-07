import { EditorialArt } from "@/components/art/EditorialArt";

/* ================================================================
   ARTICLE COVER — 博客文章的墨色封面带
   ================================================================
   5 幅文章插画（travel-rule / ofac / hong-kong / mica / why-on-chain）
   早已由 components/art/EditorialArt.tsx 用代码绘制，但此前只在博客索引页
   当 .blog-thumb 缩略图用 —— 文章页本身一张图都没有。

   本组件在 i18n/legacy-route.tsx 里按 slug 注入，20 个文章页面文件一行未改。
   插画是纯装饰（Scene 未传 label → aria-hidden），因此这里不重复文章标题，
   也不加 role=img：标题与正文仍由页面自己提供，SEO 与无障碍语义不变。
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