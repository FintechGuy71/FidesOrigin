// The newest GitHub release can be a website-only marker with no attachments.
// Keep the original and public-copy digests separate. See prepare-public-evidence.py.
export const EVIDENCE_VERSION = 'v3.3.5';
export const EVIDENCE_DATE = '2026-12-01';
export const EVIDENCE_SHA256 = 'cec9e95d659ff87295eaa21f2a14cf93d8af90d8faec718a1107b9266d401be8';
const releases = 'https://github.com/FintechGuy71/FidesOrigin/releases';
export const RELEASE_URL = `${releases}/tag/${EVIDENCE_VERSION}`;
export const RELEASE_EVIDENCE_URL = `${releases}/download/${EVIDENCE_VERSION}/fidesorigin-verification-evidence.zip`;
export const PUBLIC_EVIDENCE_PATH = `/evidence/${EVIDENCE_VERSION}/fidesorigin-evidence-public.zip`;
export const PUBLIC_EVIDENCE_FILENAME = `fidesorigin-${EVIDENCE_VERSION}-public.zip`;
export const PUBLIC_EVIDENCE_SHA256 = '74737fea5fac1c7482e5e30bddf1324f0200d20219d5c244595a69952b660534';
export const PUBLIC_EVIDENCE_BYTES = 245482;
