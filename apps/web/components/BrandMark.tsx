import Image from "next/image";

export default function BrandMark() {
  return (
    <Image
      className="brand-mark"
      src="/brand/logo-icon-56.png"
      width={32}
      height={32}
      alt=""
      aria-hidden="true"
      draggable={false}
      data-original-designer-logo="true"
    />
  );
}
