'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { parseEvidenceJson } = require('../data-sync/src/services/evidenceJson');
const { repository } = require('./screening-observations.cjs');
const { readDeadlines, onTime } = require('./screening-deadlines.cjs');
const { buildWindow } = require('./screening-window.cjs');
const { startDay, dateAt, dayAt, trustedRun, boundary, dailyEvidence, integrityEvidence, weeklyEvidence, buildDay, rolling } =
  require('./acceptance-ledger.cjs');

const api = 'https://api.github.com/repos/' + repository + '/actions/';
const json = value => parseEvidenceJson(new TextDecoder('utf-8', { fatal: true }).decode(value));
const limit = 8 * 1024 * 1024;

// No extraction to disk, path traversal, links, unbounded expansion or inherited
// tokens. Only a fixed allowlist of root entries is ever opened.
function readZip(bytes, names) {
  assert.ok(names.length && names.length <= 5 && names.every(n => /^[a-z0-9-]+\.json$/.test(n)));
  const program = [
    'import io, sys, zipfile, base64, json',
    'out = {}',
    'with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:',
    '    if len(z.infolist()) > 32: raise ValueError()',
    '    for f in z.infolist():',
    '        if f.filename not in sys.argv[1:]: continue',
    '        if f.filename in out or f.file_size > 1048576 or (f.external_attr >> 28) not in (0,8): raise ValueError()',
    '        out[f.filename] = base64.b64encode(z.read(f)).decode("ascii")',
    'print(json.dumps(out))',
  ].join('\n');
  const data = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-c', program, ...names],
    { input: bytes, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, stdio: ['pipe','pipe','pipe'],
      timeout: 10000, maxBuffer: limit });
  return Object.fromEntries(Object.entries(json(data)).map(([k,v]) => [k, Buffer.from(v,'base64')]));
}

async function body(response) {
  assert.equal(response.status, 200);
  assert.ok(Number(response.headers.get('content-length') || 0) <= limit);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    assert.ok(length <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function reader(token, request = fetch) {
  assert.ok(token);
  const headers = { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token };
  const read = (url, headers) => request(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(25000) });
  const get = async resource => json(await body(await read(api + resource, headers)));
  async function deadline(trigger, event, context, now) {
    let createdAt;
    if (trigger === 'schedule') {
      assert.ok(/^[1-9]\d*$/.test(context.runId));
      const run = await get('runs/' + context.runId + '?exclude_pull_requests=true');
      trustedRun(run, 'screening-acceptance');
      assert.ok(String(run.id) === context.runId && run.head_sha === context.sha && run.event === trigger &&
        run.display_title === 'Screening deadline ' + event.schedule);
      createdAt = Date.parse(run.created_at);
    }
    return boundary(trigger, event, now, createdAt);
  }

  async function runs(workflow, from, through) {
    const records = [];
    const ids = new Set();
    let total;
    for (let page = 1; page <= 6; page++) {
      const result = await get('workflows/' + workflow + '.yml/runs?branch=main&created=' +
        from + '..' + through + '&per_page=100&page=' + page + '&exclude_pull_requests=true');
      total ??= result.total_count;
      assert.ok(Number.isSafeInteger(total) && total >= 0 && total <= 600 && result.total_count === total);
      for (const r of result.workflow_runs) {
        assert.ok(!ids.has(r.id));
        ids.add(r.id);
        if (!['repository_dispatch','schedule'].includes(r.event)) continue;
        let original = r;
        if (Number.isSafeInteger(r.run_attempt) && r.run_attempt > 1) {
          if (workflow === 'screening-acceptance' &&
              !['Screening deadline 47 8 * * *','Screening deadline 17 9 * * *'].includes(r.display_title)) continue;
          assert.ok(Number.isSafeInteger(r.id) && r.id > 0);
          try {
            original = await get('runs/' + r.id + '/attempts/1?exclude_pull_requests=true');
            trustedRun(original,workflow);
            for (const key of ['id','event','path','head_sha','created_at','display_title','run_number'])
              assert.equal(original[key], r[key]);
            assert.equal(original.status, 'completed');
          } catch {
            // Keep the original date and the actual retry number. An
            // inaccessible attempt can never count as an observed success.
            original = { ...r, status: 'completed', conclusion: 'unverified' };
          }
        } else trustedRun(r, workflow);
        const day = r.created_at.slice(0,10);
        assert.ok(day >= from && day <= through);
        records.push(original);
      }
      if (ids.size === total) return records.sort((a,b) => a.id - b.id);
      assert.equal(result.workflow_runs.length, 100);
    }
    throw Error('Incomplete Actions inventory');
  }

  async function artifact(run, name, names) {
    const response = await get('runs/' + run.id + '/artifacts?per_page=100');
    const matches = response.artifacts.filter(a => a.name === name);
    assert.ok(response.total_count === response.artifacts.length && matches.length === 1);
    const meta = matches[0];
    assert.ok(Number.isSafeInteger(meta.id) && meta.id > 0 && meta.expired === false &&
      meta.workflow_run?.id === run.id && meta.workflow_run.head_sha === run.head_sha &&
      meta.size_in_bytes > 0 && meta.size_in_bytes <= limit && /^sha256:[a-f0-9]{64}$/.test(meta.digest));
    const redirect = await read(api + 'artifacts/' + meta.id + '/zip', headers);
    assert.equal(redirect.status, 302);
    const location = new URL(redirect.headers.get('location'));
    assert.ok(location.protocol === 'https:' && !location.username && !location.password && !location.port &&
      /(^|\.)(blob\.core\.windows\.net|githubusercontent\.com|actions\.github\.com)$/.test(location.hostname));
    const bytes = await body(await read(location.href));
    assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), meta.digest, 'artifact digest mismatch');
    const files = readZip(bytes,names);
    return { files, digest: meta.digest, data: name => files[name] && json(files[name]) };
  }
  return { deadline, runs, artifact };
}

async function collectWindow(client, day, now, firstOnly) {
  const list = await client.runs('screening-freshness', day, day);
  const cutoff = firstOnly ? Date.parse(day + 'T08:47:00Z') : now;
  const pendingRuns = [];
  const runs = list.filter(r => {
    if (Date.parse(r.created_at) >= cutoff) return false;
    if (day === dateAt(now) && ['in_progress','queued','pending','waiting','requested'].includes(r.status)) {
      pendingRuns.push(r.id);
      return false;
    }
    return true;
  }).map(r => ({
    id: r.id, run_attempt: r.run_attempt, event: r.event, head_branch: r.head_branch,
    head_sha: r.head_sha, path: r.path, status: r.status, repository: r.repository.full_name,
    created_at: r.created_at, updated_at: r.updated_at, conclusion: r.conclusion,
  }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fidesorigin-window-'));
  try {
    fs.writeFileSync(path.join(dir, 'runs.json'), JSON.stringify({ total_count: runs.length, runs }));
    for (const run of runs) {
      if (run.status !== 'completed') continue;
      const name = 'screening-observation-' + run.id + '-1';
      const file = 'screening-observation.json';
      try {
        const { files } = await client.artifact(run, name, [file]);
        assert.ok(files[file]?.length <= 8192);
        fs.mkdirSync(path.join(dir,name));
        fs.writeFileSync(path.join(dir,name,file),files[file], { flag: 'wx' });
      } catch { /* The missing sample will appear in the immutable exception list. */ }
    }
    const result = buildWindow(day,day,dir,Math.max(now,Date.now()),firstOnly);
    result.pendingRuns = pendingRuns;
    // Older samples remain readable offline but cannot certify a new activation.
    if (result.slots.some(s => !s.releaseFingerprint ||
      s.receipts?.some(r => r.signal === 'current' && !r.releaseFingerprint))) result.needsReview = true;
    return result;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function daily(client, run) {
  const name = 'sync-' + run.id + '.json';
  const log = await client.artifact(run, 'sanctions-sync-logs-' + run.run_number,
    ['daily-wake.json','daily-publication.json',name]);
  const row = dailyEvidence(run, log.data('daily-wake.json'), log.data('daily-publication.json'), log.data(name));
  return { ...row, digest: log.digest };
}

async function integrity(client, run) {
  const file = 'screening-integrity.json';
  const log = await client.artifact(run, 'screening-integrity-' + run.id + '-1', [file]);
  return integrityEvidence(run, log.data(file), log.digest);
}

async function weekly(client, run) {
  const preview = await client.artifact(run, 'weekly-preview-' + run.run_number, ['weekly-preview.json']);
  const checkpoint = await client.artifact(run, 'weekly-checkpoint-' + run.id, ['weekly-checkpoint.json']);
  const report = preview.data('weekly-preview.json');
  const finality = report.changed > 0
    ? await client.artifact(run, 'weekly-finality-' + run.id, ['weekly-finality.json']) : undefined;
  const row = weeklyEvidence(run,checkpoint.data('weekly-checkpoint.json'),report,finality?.data('weekly-finality.json'));
  return { ...row, checkpoint: checkpoint.digest, preview: preview.digest, finality: finality?.digest };
}

async function inspectRuns(client, workflow, day, now, inspect) {
  const list = await client.runs(workflow,day,day);
  const rows = [];
  for (const run of list) {
    if (Date.parse(run.created_at) > now) continue;
    if (day === dateAt(now) && run.status !== 'completed') {
      rows.push({ runId: run.id, status: 'in-progress' });
      continue;
    }
    try { rows.push(await inspect(client,run)); }
    catch { rows.push({ runId: run.id, status: 'unknown' }); }
  }
  return rows;
}

async function collectDay(client, day, now) {
  const probe = await collectWindow(client, day, now, false);
  const attempts = await inspectRuns(client,'daily-sanctions-sync',day,now,daily);
  const audits = await inspectRuns(client,'screening-integrity-audit',day,now,integrity);
  const weeks = await inspectRuns(client,'weekly-fatf',day,now,weekly);
  const deadlines = await readDeadlines(client, day, day === dateAt(now));
  return buildDay({ day, probe, attempts, audits, weeks, deadlines },now);
}

// Every UTC day is sealed by the following day's close. Read that day's
// authenticated artifact directly instead of recursively trusting a rolling total.
async function history(client, today, local) {
  const first = dayAt(today,-29) <= startDay ? dayAt(startDay,1) : dayAt(today,-29);
  const last = local ? today : dayAt(today,-1);
  if (first > last) return [];
  const runs = await client.runs('screening-acceptance',first,last);
  const saved = new Map();
  // The other scheduler may already have sealed yesterday. Compare our report
  // in its on-disk JSON form before counting the day, including on day 30.
  if (local) {
    const verified = JSON.parse(JSON.stringify(local.closed));
    assert.equal(verified.day, dayAt(today,-1));
    saved.set(verified.day, [{ verified, runId: local.runId, digest: null }]);
  }
  for (const run of runs) {
    if (run.id === local?.runId || run.display_title !== 'Screening deadline 17 9 * * *') continue;
    const closedDay = dayAt(run.created_at.slice(0,10), -1);
    if (!saved.has(closedDay)) saved.set(closedDay, []);
    const entries = saved.get(closedDay);
    // Independent jobs publish their own closed.json without waiting for one
    // another. A later inventory can compare both completed reports.
    if (['in_progress','queued','pending','waiting','requested'].includes(run.status)) {
      entries.push({ runId: run.id, digest: null, status: 'pending' });
      continue;
    }
    try {
      assert.ok(run.status === 'completed' && ['success','failure'].includes(run.conclusion));
      const receipt = await client.artifact(run,'screening-acceptance-' + run.id + '-1',['closed.json']);
      const data = receipt.data('closed.json');
      assert.ok(data.runId === String(run.id) && data.sha === run.head_sha && data.closed.day === closedDay);
      const verified = buildDay(data.closed,Date.parse(run.created_at));
      assert.deepEqual(verified, data.closed);
      entries.push({ verified, runId: run.id, digest: receipt.digest });
    } catch {
      entries.push({ runId: run.id, digest: null, status: 'unverified' });
    }
  }
  return [...saved.values()].flatMap(entries => {
    entries.sort((a,b) => a.runId - b.runId);
    const complete = entries.filter(e => e.verified);
    if (!complete.length) return [];
    const [{ verified, runId: evidenceRun, digest: evidenceDigest }] = complete;
    const receipts = entries.map(({ verified, ...receipt }) => receipt);
    const same = complete.every(e => require('node:util').isDeepStrictEqual(e.verified, verified));
    const row = { ...verified, evidenceRun, evidenceDigest, receipts };
    const issues = [...verified.issues];
    if (!same) issues.push('conflicting-closes');
    if (entries.some(e => e.status === 'unverified')) issues.push('unverified-close');
    if (issues.length) return { ...row, state: 'review', issues };
    if (row.state === 'accepted' && entries.some(e => e.status === 'pending'))
      return { ...row, state: 'pending', issues: ['pending-close'] };
    return row;
  });
}

function announce(level, message) {
  assert.ok(['notice','warning','error'].includes(level) && !/[\r\n%]/.test(message));
  console.log('::' + level + ' title=Screening acceptance::' + message);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '- ' + message + '\n');
}

async function main(env = process.env) {
  const now = Date.now();
  const day = dateAt(now);
  const output = 'acceptance';
  fs.mkdirSync(output);
  const save = (name,data) => fs.writeFileSync(path.join(output,name + '.json'),JSON.stringify(data,null,2) + '\n',
    { flag: 'wx' });
  const context = { runId: env.GITHUB_RUN_ID, sha: env.GITHUB_SHA, capturedAt: new Date(now).toISOString() };
  try {
    assert.ok(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === repository &&
      env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_RUN_ATTEMPT === '1' &&
      env.GITHUB_WORKFLOW_REF === repository + '/.github/workflows/screening-acceptance.yml@refs/heads/main' &&
      /^[1-9]\d*$/.test(context.runId) && /^[a-f0-9]{40}$/.test(context.sha));
    const client = reader(env.GH_TOKEN);
    const scope = await client.deadline(env.GITHUB_EVENT_NAME, json(fs.readFileSync(env.GITHUB_EVENT_PATH)), context, now);
    const prefix = day + ' ' + scope + ' run ' + context.runId + ' ';
    const timely = onTime(day, scope, now);
    if (!timely) announce('warning',prefix + 'late deadline check. Only timely original checks can certify the day.');
    if (scope === 'first') {
      const probe = await collectWindow(client,day,now,true);
      save('first-window', { ...context,day,probe });
      if (probe.needsReview) {
        announce('error',prefix + 'first UTC screening window is incomplete or unhealthy. Inspect original runs.');
        return 2;
      }
      announce('notice',prefix + 'first UTC screening window confirmed from original samples.');
      return 0;
    }
    const current = await collectDay(client,day,now);
    save('current', { ...context,current });
    // Do not let a later inventory failure mask the result of this window.
    if (current.state === 'review') announce('error',prefix + 'current screening needs review. Inspect current.json.');
    if (current.chainalysis?.gap) announce('warning',prefix +
      'optional Chainalysis evidence missing or unverified. Eligible addresses ' +
      (current.chainalysis.eligible ?? 'unknown') + '. Coverage remains incomplete.');
    const previous = dayAt(day,-1);
    let closed;
    if (previous >= startDay) {
      closed = await collectDay(client,previous,now);
      save('closed', { ...context,closed });
    }
    const prior = await history(client,day,closed && { closed, runId: Number(context.runId) });
    const ledger = rolling(previous,prior);
    save('ledger', { ...context, ...ledger, observing: day });
    const gaps = ledger.days.filter(d => d.state === 'unobserved').length;
    announce(gaps ? 'warning' : 'notice',ledger.consecutive + '/30 consecutive closed UTC days accepted. ' +
      gaps + ' missing records. Current day remains open.');
    const pending = ledger.days.filter(d => d.state === 'pending').map(d => d.day);
    const earlier = ledger.days.slice(0,-1).filter(d => d.state === 'review').map(d => d.day);
    if (pending.length) announce('warning','Independent close still pending for ' + pending.join(', ') + '.');
    if (earlier.length) announce('warning','Review earlier UTC days in ledger.json for ' + earlier.join(', ') + '.');
    if (current.state === 'review' || ledger.days.at(-1)?.state === 'review') {
      if (ledger.days.at(-1)?.state === 'review')
        announce('error',prefix + 'prior UTC day needs review. Inspect closed.json and ledger.json.');
      return 2;
    }
    announce('notice',day + ' both public windows agree with the unique natural activation so far.');
    return 0;
  } catch {
    save('incomplete', { ...context, state: 'unobserved' });
    announce('error',day + ' unable to verify the complete Actions inventory or deadline context. No acceptance inferred.');
    return 1;
  }
}

module.exports = { reader, collectWindow, collectDay, readZip, daily, integrity, weekly, history };
if (require.main === module) main().then(code => { process.exitCode = code; }).catch(() => {
  console.error('Unable to write acceptance evidence.');
  process.exitCode = 1;
});
