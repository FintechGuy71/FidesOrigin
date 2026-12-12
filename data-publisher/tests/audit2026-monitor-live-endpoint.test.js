// [AUDIT FIX 2026-12-09] Contract test for the Kubernetes probe wiring.
//
// findings/24 P2-8 moved livenessProbe from /health (dependency checking) to
// /status (dependency free). That fix was incomplete: /status sits behind
// requireAuth, so as soon as MONITOR_AUTH_TOKEN is configured the kubelet -
// which sends no credentials - gets 401 and the pod restart-loops.
//
// This test pins the invariants so the probe target cannot silently regress:
//   1. /live is dependency free AND unauthenticated.
//   2. /status and the metrics route stay behind requireAuth.
//   3. /ready and the health route stay open (the probes use /ready).
//   4. k8s/deployment.yaml points livenessProbe at /live.
//   5. k8s/configmap.yaml sets MONITOR_HOST=0.0.0.0 (otherwise the server binds
//      to loopback inside the pod and no probe or scrape can ever reach it).
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MONITOR_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'monitor.ts'), 'utf8');
const DEPLOYMENT = fs.readFileSync(path.join(REPO_ROOT, 'k8s', 'deployment.yaml'), 'utf8');
const CONFIGMAP = fs.readFileSync(path.join(REPO_ROOT, 'k8s', 'configmap.yaml'), 'utf8');

// Returns the second argument of  this.app.get(<routeExpr>, <second arg>...
// routeExpr is a regex fragment, because /metrics and /health are registered
// through config.monitor.metricsPath / config.monitor.healthPath.
function secondArg(routeExpr) {
  const re = new RegExp('this\\.app\\.get\\(' + routeExpr + '\\s*,\\s*([^,)]+)');
  const m = re.exec(MONITOR_SRC);
  if (!m) throw new Error('route not found in monitor.ts: ' + routeExpr);
  return m[1].trim();
}

describe('monitor probe contract', () => {
  it('/live is registered and is NOT behind requireAuth', () => {
    expect(MONITOR_SRC).toContain("this.app.get('/live'");
    expect(secondArg("'/live'")).not.toBe('this.requireAuth');
  });

  it('/status stays behind requireAuth', () => {
    expect(secondArg("'/status'")).toBe('this.requireAuth');
  });

  it('the metrics route stays behind requireAuth', () => {
    expect(secondArg('config\\.monitor\\.metricsPath')).toBe('this.requireAuth');
  });

  it('/ready and the health route stay open for the probes', () => {
    expect(secondArg("'/ready'")).not.toBe('this.requireAuth');
    expect(secondArg('config\\.monitor\\.healthPath')).not.toBe('this.requireAuth');
  });

  it('k8s/deployment.yaml points livenessProbe at /live', () => {
    const liveness = DEPLOYMENT.split('livenessProbe:')[1];
    expect(liveness).toBeDefined();
    const block = liveness.split('readinessProbe:')[0];
    expect(block).toContain('path: /live');
    expect(block).not.toContain('path: /status');
    expect(block).not.toContain('path: /health');
  });

  it('k8s/configmap.yaml widens MONITOR_HOST so probes can reach the pod IP', () => {
    expect(CONFIGMAP).toMatch(/^\s*MONITOR_HOST:\s*"0\.0\.0\.0"\s*$/m);
  });
});
