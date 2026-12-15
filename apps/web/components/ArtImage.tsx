import { StudioPlate, type Subject } from "@/components/art/Studio";
import type { Locale } from "@/i18n/locales";

export default function ArtImage({ subject, className, priority, lang = "en" }: {
  subject: Subject;
  lang?: Locale;
  className: string;
  priority?: boolean;
}) {
  return (
    <div className="art-picture">
      <div className={className}>
        <StudioPlate subject={subject} lang={lang} priority={priority} compact={className === "blog-thumb"} />
      </div>
    </div>
  );
}
