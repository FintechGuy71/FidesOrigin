import { EVIDENCE_VERSION, RELEASE_URL } from '@/lib/deployment';
import deployment from '../../../../packages/config/deployments.json';
import sdk from '../../../../packages/sdk/package.json';

const repository = 'https://github.com/FintechGuy71/FidesOrigin/blob/main';

/** Current references change independently of the dated entries below them. */
export function ReleaseVersions({ candidate }: { candidate: string }) {
  return (
    <p>
      <a href={RELEASE_URL}>Web {EVIDENCE_VERSION}</a>
      {' · '}
      <a href={`${repository}/packages/config/deployments.json`}>Sepolia v{deployment.version}</a>
      {' · '}
      <a href={`${repository}/packages/sdk/package.json`}>
        REST SDK v{sdk.version} · {candidate}
      </a>
    </p>
  );
}

const records = {
  'v3.3.5': ['2026-12-01', 'docs/audit-history/2026-12-01-website-acceptance-v3.3.5.md'],
  'v3.3.4': ['2026-11-25', 'RELEASE_v3.3.4.md'],
  'v3.3.3': ['2026-11-24', 'RELEASE_v3.3.3.md'],
  'v3.3.2': ['2026-11-24', 'RELEASE_v3.3.2.md'],
  'v3.3.1': ['2026-11-23', 'RELEASE_v3.3.1.md'],
  'v3.3.0': ['2026-11-23', 'RELEASE_v3.3.0.md'],
  'v3.2.0': ['2026-11-08', 'RELEASE_v3.2.0.md'],
  'v3.1.1': ['2026-11-07', 'RELEASE_v3.1.1.md'],
  'v3.1.0': ['2026-08-23', 'CHANGELOG.md'],
  'v2.8.0': ['2026-08-08', 'RELEASE_v2.8.0.md'],
  'v2.7.0-A+': ['2026-08-01', 'CHANGELOG.md'],
  'v2.1.0': ['2026-07-23', 'CHANGELOG.md'],
  'v2.0.0': ['2026-07-19', 'CHANGELOG.md'],
  'v1.0.0': ['2026-07-12', 'CHANGELOG.md'],
} as const;

type Version = keyof typeof records;
export type ReleaseNotes = Record<Version, [title: string, summary: string, ...details: string[]]>;

export function ReleaseHistory({ notes }: { notes: ReleaseNotes }) {
  return (
    <div className="timeline reveal">
      {(Object.keys(records) as Version[]).map((version) => {
        const [date, file] = records[version];
        const [title, ...details] = notes[version];
        return (
          <div key={version} className="timeline-item">
            <div className="timeline-dot" />
            <h2>
              <a className="inline-flex min-h-11 items-center" href={`${repository}/${file}`}>
                {version} — {title}
              </a>
            </h2>
            <div className="date">
              <time dateTime={date}>{date}</time>
            </div>
            <ul>
              {details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
