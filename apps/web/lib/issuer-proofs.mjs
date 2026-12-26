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
export function matchesEvidence(labels, events, statuses, summary) {
  const states = new Map(statuses.map((s) => [issuerKey(s), s]));
  const histories = new Map();
  if (states.size !== statuses.length) return false;
  for (const e of events) {
    const key = issuerKey(e);
    if (!histories.has(key)) histories.set(key, []);
    histories.get(key).push(e);
  }
  return labels.every((label) => {
    const key = issuerKey(label);
    const state = states.get(key);
    const history = histories.get(key);
    if (
      !['USDT', 'USDC'].includes(label.asset) ||
      !/^0x[0-9a-f]{40}$/.test(label.address) ||
      typeof label.tx !== 'string' ||
      !digest.test(label.tx) ||
      !Number.isSafeInteger(label.idx) ||
      label.idx < 0 ||
      label.idx > 0xffffffff ||
      !positive(label.block) ||
      !positive(label.state_block) ||
      label.block > summary.sourceBlock ||
      label.block > label.state_block ||
      label.state_block > summary.block ||
      !state ||
      state.block !== label.state_block ||
      state.restricted !== true ||
      !history
    )
      return false;
    return (
      history.some(
        (item) =>
          item.kind === 'restricted' &&
          item.tx === label.tx &&
          item.block === label.block &&
          item.idx === label.idx
      ) &&
      history.every(
        (item) =>
          item.block <= label.state_block &&
          (item.kind === 'destroyed' ||
            item.block < label.block ||
            (item.block === label.block &&
              (item.idx < label.idx ||
                (item.idx === label.idx && item.kind === 'restricted' && item.tx === label.tx))))
      )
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
  if (
    !summary ||
    !archive ||
    Object.keys(summary).some((key) => summary[key] !== archive[key]) ||
    !Array.isArray(rows) ||
    rows.length !== summary.active ||
    new Set(rows.map((row) => row.address)).size !== summary.addresses ||
    rows.filter((row) => row.asset === 'USDC').length !== summary.usdc ||
    !rows.every((row, i) => !i || issuerKey(rows[i - 1]) < issuerKey(row)) ||
    !matchesEvidence(rows, snapshot.events, snapshot.statuses, summary)
  )
    return null;
  let level = await Promise.all(rows.map(leaf));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(combine(level[i], level[i + 1]));
    level = await Promise.all(next);
  }
  if (level.length && level[0] !== summary.root) return null;
  return {
    rows,
    root: summary.root,
    contract: issuerRegistry,
    expiresAt: Date.parse(summary.expiresAt),
  };
}
