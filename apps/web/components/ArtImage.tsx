import { StudioPlate, type Subject } from "@/components/art/Studio";

export default function ArtImage({ subject, className, priority }: {
  subject: Subject;
  className: string;
  priority?: boolean;
}) {
  return (
    <div className="art-picture">
      <div className={className}>
        <StudioPlate subject={subject} priority={priority} compact={className === "blog-thumb"} />
      </div>
    </div>
  );
}
