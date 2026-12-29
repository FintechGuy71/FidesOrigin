// Shared with the static intelligence viewer. Keep this file self-contained.
// Sepolia records only the commitment. These labels describe Ethereum token restrictions.
export const issuerRegistry = '0x5ad0a4ebfb918a06e9ae2eeb6761aa6872c467a7';
export const snapshotLifetime = 3 * 3600000;
const digest = /^0x[0-9a-f]{64}$/;
const positive = (value) => Number.isSafeInteger(value) && Number(value) > 0;

function utc(value) {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().replace('.000Z', 'Z') === value.replace('.000Z', 'Z')
  );
}

export function issuerSummary(value, generated, lastBlock) {
  if (!value || typeof value !== 'object') return null;
  const v = value;
  const { active, addresses, usdc, usdt, root, as_of_block: block, expires_at: expiry } = v;
  if (!v.anchor || typeof v.anchor !== 'object') return null;
  const anchor = v.anchor;
  if (
    v.schema !== 1 ||
    v.chain !== 'eip155:1' ||
    !positive(block) ||
    lastBlock !== block ||
    typeof root !== 'string' ||
    !digest.test(root) ||
    (active === 0) !== /^0x0{64}$/.test(root) ||
    !positive(anchor.block) ||
    !positive(anchor.source_block) ||
    anchor.source_block > block ||
    anchor.contract !== issuerRegistry ||
    anchor.chain !== 'eip155:11155111' ||
    typeof active !== 'number' ||
    typeof addresses !== 'number' ||
    typeof usdt !== 'number' ||
    typeof usdc !== 'number' ||
    ![active, addresses, usdt, usdc].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    usdt + usdc !== active ||
    addresses > active ||
    addresses < Math.max(usdt, usdc) ||
    ![generated, expiry, anchor.valid_until].every(utc) ||
    Date.parse(generated) > Date.now() + 300000
  )
    return null;
  const expires = Math.min(
    Date.parse(expiry),
    Date.parse(anchor.valid_until),
    Date.parse(generated) + snapshotLifetime
  );
  if (!Number.isFinite(expires) || expires <= Date.now()) return null;
  return {
    active,
    addresses,
    usdt,
    usdc,
    root,
    block,
    anchorBlock: anchor.block,
    sourceBlock: anchor.source_block,
    validUntil: anchor.valid_until,
    expiry,
    expiresAt: new Date(expires).toISOString(),
  };
}

function bytes(hex) {
  return Uint8Array.from(hex.slice(2).match(/../g), (pair) => parseInt(pair, 16));
}

async function hash(parts) {
  const raw = await crypto.subtle.digest('SHA-256', new Uint8Array(parts));
  return '0x' + Array.from(new Uint8Array(raw), (n) => n.toString(16).padStart(2, '0')).join('');
}

// Leaf v1 binds the Ethereum asset, address and exact log. The issuer
// registry stores a sorted-pair tree, with unpaired nodes promoted as-is.
function leaf(label) {
  const index = new Uint8Array(4);
  new DataView(index.buffer).setUint32(0, label.idx);
  const domain = new TextEncoder().encode('FidesOrigin:issuer:v1:eip155:1:' + label.asset);

  return hash([0, ...domain, ...bytes(label.address), ...bytes(label.tx), ...index]);
}
function combine(left, right) {
  if (!right) return left;
  const [first, second] = left < right ? [left, right] : [right, left];
  return hash([1, ...bytes(first), ...bytes(second)]);
}

export async function membership(label, root) {
  if (
    !Array.isArray(label.proof) ||
    label.proof.length > 32 ||
    !label.proof.every((x) => typeof x === 'string' && digest.test(x))
  )
    return false;
  let current = await leaf(label);
  for (const sibling of label.proof) current = await combine(current, sibling);
  return current === root;
}

// Reconcile each (asset, address) with the last decision and a subsequent state
// read. A burn alone never establishes a restriction.
const issuerKey = (item) => item.asset + ':' + item.address;
export function matchesEvidence(labels, events, statuses, summary, head, fullSnapshot = false) {
  // A release must stay valid through its declared expiry, including states
  // for released assets that have no active label in the tree.
  const expires = Date.parse(summary.expiry);
  const times = new Map([[summary.block, head]]);
  const validBlock = (row) => {
    if (!utc(row?.at) || (row.chain !== undefined && row.chain !== 'eip155:1')) return false;
    const at = Date.parse(row.at);
    if (times.has(row.block)) return times.get(row.block) === at;
    times.set(row.block, at);
    return at <= head;
  };
  if (
    !Array.isArray(events) ||
    !Array.isArray(statuses) ||
    statuses.some((s) => !validBlock(s) || expires > Date.parse(s.at) + 27 * 3600000)
  )
    return false;
  const states = new Map(statuses.map((s) => [issuerKey(s), s]));
  const decisions = new Map();
  const seen = new Set();
  const positions = new Set();
  const receipts = new Set();
  if (states.size !== statuses.length) return false;
  for (const e of events) {
    const burn = e?.kind === 'destroyed' && e.asset === 'USDT';
    if (
      !validBlock(e) ||
      !positive(e.block) ||
      e.block > summary.block ||
      !['USDT', 'USDC'].includes(e.asset) ||
      !/^0x[0-9a-f]{40}$/.test(e.address) ||
      typeof e.tx !== 'string' ||
      !digest.test(e.tx) ||
      !Number.isSafeInteger(e.idx) ||
      e.idx < 0 ||
      e.idx > 0xffffffff ||
      (!burn && e.kind !== 'restricted' && e.kind !== 'released')
    )
      return false;
    const position = e.block + ':' + e.idx;
    const receipt = e.tx + ':' + e.idx;
    if (positions.has(position) || receipts.has(receipt)) return false;
    positions.add(position);
    receipts.add(receipt);
    // Burns at the zero address are historical records without a state read.
    if (e.address === '0x' + '0'.repeat(40)) {
      if (!burn) return false;
      continue;
    }
    const key = issuerKey(e);
    const state = states.get(key);
    if (
      !state ||
      !positive(state.block) ||
      state.block > summary.block ||
      e.block > state.block ||
      Date.parse(e.at) > Date.parse(state.at)
    )
      return false;
    seen.add(key);
    if (burn) continue;
    const last = decisions.get(key);
    if (!last || last.block < e.block || (last.block === e.block && last.idx < e.idx))
      decisions.set(key, e);
  }
  if (seen.size !== states.size) return false;
  const members = new Set(labels.map(issuerKey));
  for (const [key, state] of states) {
    if (typeof state.restricted !== 'boolean') return false;
    // The publisher keeps burn-only history without adding it to the decision
    // tree. A restricted state alone must never clear an individual lookup.
    if (fullSnapshot && !decisions.has(key) && !members.has(key)) continue;
    if (
      state.restricted !== members.has(key) ||
      state.restricted !== (decisions.get(key)?.kind === 'restricted')
    )
      return false;
  }
  return labels.every((label) => {
    const key = issuerKey(label);
    const last = decisions.get(key);
    return (
      last?.kind === 'restricted' &&
      last.tx === label.tx &&
      last.block === label.block &&
      last.idx === label.idx &&
      label.block <= summary.sourceBlock &&
      states.get(key).block === label.state_block
    );
  });
}

export async function verifiedSnapshotLabels(manifest, snapshot) {
  if (
    manifest.stale !== false ||
    manifest.transaction_authorized !== false ||
    manifest.generated !== snapshot.generated
  )
    return null;
  const read = (doc) => issuerSummary(doc.issuer_labels, doc.generated, doc.coverage?.end);
  const summary = read(manifest);
  const archive = read(snapshot);
  const rows = snapshot.labels;
  const latest = snapshot.coverage?.latest;
  const head = Date.parse(latest);
  if (
    !summary ||
    !archive ||
    !utc(latest) ||
    latest !== manifest.coverage?.latest ||
    head > Date.parse(snapshot.generated) ||
    Date.parse(summary.expiry) > head + snapshotLifetime ||
    Object.keys(summary).some((key) => summary[key] !== archive[key]) ||
    !Array.isArray(rows) ||
    rows.length !== summary.active ||
    new Set(rows.map((row) => row.address)).size !== summary.addresses ||
    rows.filter((row) => row.asset === 'USDC').length !== summary.usdc ||
    !rows.every((row, i) => !i || issuerKey(rows[i - 1]) < issuerKey(row)) ||
    !matchesEvidence(rows, snapshot.events, snapshot.statuses, summary, head, true)
  )
    return null;
  let level = await Promise.all(rows.map(leaf));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(combine(level[i], level[i + 1]));
    level = await Promise.all(next);
  }
  if ((level.length && level[0] !== summary.root) || Date.now() >= Date.parse(summary.expiresAt))
    return null;
  return {
    rows,
    root: summary.root,
    contract: issuerRegistry,
    expiresAt: Date.parse(summary.expiresAt),
  };
}
