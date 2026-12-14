import type { ReactNode } from "react";
import { EditorialArt } from "@/components/art/EditorialArt";

/** Story, byline and diagram share the first viewport in every locale. */
export default function ArticleCover({ slug, children }: { slug: string; children: ReactNode }) {
  return (
    <header className="article-cover">
      <div className="container">
        <div className="article-heading">{children}</div>
        <div className="article-cover-frame">
          <EditorialArt slug={slug} />
        </div>
      </div>
    </header>
  );
}
