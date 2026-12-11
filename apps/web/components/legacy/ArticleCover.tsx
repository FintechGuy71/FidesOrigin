/* ================================================================
   ARTICLE COVER — 博客文章的墨色封面带
   ================================================================
   v1：文章页没有图；5 幅文章插画只在索引页当 .blog-thumb 缩略图用。
   v2：封面带渲染 components/art/EditorialArt 的代码绘制 SVG。
   v3：重绘后 5 幅文章插画是 public/illustrations/art-<slug>.jpg 位图，
       封面带与索引页缩略图用同一张图 —— 站内视觉与 OG 分享卡同源；
       20 个文章页面文件一行未改（ArticleCover 仍由 i18n/legacy-route 注入）。
   插画是纯装饰（alt=""），标题与正文仍由页面自己提供，
   SEO 与无障碍语义不变。
   ================================================================ */

export default function ArticleCover({ slug }: { slug: string }) {
  return (
    <div className="article-cover">
      <div className="container">
        <div className="article-cover-frame">
          <img
            className="article-cover-art"
            src={`/illustrations/art-${slug}.jpg`}
            alt=""
            loading="eager"
            decoding="async"
          />
        </div>
      </div>
    </div>
  );
}
