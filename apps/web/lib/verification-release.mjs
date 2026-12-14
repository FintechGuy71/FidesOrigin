// The newest GitHub release can be a website-only marker with no attachments.
// Update the version and published archive digest together after verifying both.
export const EVIDENCE_VERSION = 'v3.3.5';
export const EVIDENCE_SHA256 = 'cec9e95d659ff87295eaa21f2a14cf93d8af90d8faec718a1107b9266d401be8';
const releases = 'https://github.com/FintechGuy71/FidesOrigin/releases';
export const RELEASE_URL = `${releases}/tag/${EVIDENCE_VERSION}`;
export const RELEASE_EVIDENCE_URL = `${releases}/download/${EVIDENCE_VERSION}/fidesorigin-verification-evidence.zip`;
