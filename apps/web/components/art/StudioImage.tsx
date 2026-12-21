import type { Subject } from './Studio';

type ImageSubject =
  | Subject
  | 'check'
  | 'plans'
  | 'testnet'
  | 'connect'
  | 'manual'
  | 'release'
  | 'record'
  | 'ledger'
  | 'relay';

export function StudioImage({
  subject,
  priority = false,
  compact = false,
}: {
  subject: ImageSubject;
  priority?: boolean;
  compact?: boolean;
}) {
  const path = '/studio/' + subject;
  const sizes = compact
    ? '(max-width: 720px) 93vw, 390px'
    : '(max-width: 800px) 96vw, (max-width: 1440px) 46vw, 680px';
  const candidates = (extension: string) =>
    path + '-720.' + extension + ' 720w, ' + path + '.' + extension + ' 1440w';
  return (
    <picture className="studio-picture">
      <source type="image/avif" srcSet={candidates('avif')} sizes={sizes} />
      <img
        className="studio-image"
        src={path + '.jpg'}
        alt=""
        width="1440"
        height="1080"
        srcSet={candidates('jpg')}
        sizes={sizes}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
      />
    </picture>
  );
}
