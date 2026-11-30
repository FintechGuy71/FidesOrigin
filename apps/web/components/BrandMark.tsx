/* eslint-disable @next/next/no-img-element -- Explicit srcSet is required for the immutable original logo. */

export default function BrandMark() {
  return (
    <img
      className="brand-mark"
      src="/brand/logo-icon-56.png"
      srcSet="/brand/logo-icon-56.png 1x, /apple-touch-icon.png 2x"
      sizes="36px"
      width={32}
      height={32}
      alt=""
      aria-hidden="true"
      draggable={false}
      loading="eager"
      decoding="async"
      data-original-designer-logo="true"
    />
  );
}
