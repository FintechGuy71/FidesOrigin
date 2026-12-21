import { snapshotOrUnknown, unavailableMetrics } from '@/lib/public-metrics.mjs';

// Read the snapshot that produced this document, even across an edge rollout.
// React escapes metadata as text. Keep the same validation as the API fallback.
function readSnapshot() {
  if (typeof document === 'undefined') return unavailableMetrics;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="fidesorigin-snapshot"]');
  if (!meta?.content) return unavailableMetrics;
  try {
    return snapshotOrUnknown(JSON.parse(meta.content));
  } catch {
    return unavailableMetrics;
  }
}

export const siteMetrics = readSnapshot();
