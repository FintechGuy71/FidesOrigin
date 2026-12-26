import sample from './public-stats.json';
import { siteMetrics } from '../../i18n/metrics.generated';

// The website refuses observations that predate the deployed build snapshot.
export default {
  ...sample,
  evidence_at: siteMetrics.evidenceAt || sample.evidence_at,
  expires_at: siteMetrics.expiresAt || sample.expires_at,
  generated_at: new Date().toISOString(),
};
