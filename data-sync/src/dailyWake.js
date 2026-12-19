'use strict';

// The daily sync may only be woken by the workflow's own schedule or by an
// external scheduler that sends a repository_dispatch event of type
// daily-wake. A manual workflow_dispatch stays a preview and can never
// publish, and an unknown dispatch type is refused.
//
// The action is passed by the workflow as DAILY_WAKE_ACTION, never read from
// the dispatch payload, so the payload can only choose the wake minute and
// the rehearsal flag — never the trigger identity.
const EXTERNAL_WAKE = 'daily-wake';

function isWakeTrigger(env) {
  return env.GITHUB_EVENT_NAME === 'schedule' ||
    (env.GITHUB_EVENT_NAME === 'repository_dispatch' && env.DAILY_WAKE_ACTION === EXTERNAL_WAKE);
}

module.exports = { EXTERNAL_WAKE, isWakeTrigger };
