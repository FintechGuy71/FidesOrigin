import type { ReactNode } from "react";
import { StudioPlate, type Subject } from "@/components/art/Studio";

/** Story, byline and render share the first viewport in every locale. */
export default function ArticleCover({ slug, children }: { slug: Subject; children: ReactNode }) {
  return (
    <header className="article-cover">
      <div className="container">
        <div className="article-heading">{children}</div>
        <div className="article-cover-frame">
          <StudioPlate subject={slug} priority />
        </div>
      </div>
    </header>
  );
}
