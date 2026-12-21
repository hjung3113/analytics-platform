// Canonical policy/baseline decoding and v2 Architecture-Policy-Growth approval (#4464 PR 2).
// Governs rule-12 (surfaces + baseline) and rule-13 (schema-owners + strict shrink-only schema-baseline).
import { createHash } from 'node:crypto';
import { GateIntakeError } from './snapshot.mjs';

const ARCH_DIR = 'tooling/architecture';
const OLD_ARCH_DIR = 'ops/platform-api/scripts';
export const SURFACES_REL = `${ARCH_DIR}/check-boundaries.surfaces.json`;
export const BASELINE_REL = `${ARCH_DIR}/check-boundaries.baseline.json`;
export const SCHEMA_OWNERS_REL = `${ARCH_DIR}/check-boundaries.schema-owners.json`;
export const SCHEMA_BASELINE_REL = `${ARCH_DIR}/check-boundaries.schema-baseline.json`;
export const GOVERNED_FILES = Object.freeze([
  SURFACES_REL,
  BASELINE_REL,
  SCHEMA_OWNERS_REL,
  SCHEMA_BASELINE_REL,
]);
export const TRAILER_KEY = 'Architecture-Policy-Growth';
const TRAILER_VALUE_RE = /^#(\d+)[ \t]+v2[ \t]+([0-9a-f]{64})[ \t]+(\S.*)$/;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isRec = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isLine = (v) => typeof v === 'string' && v.trim().length > 0 && !/[\r\n]/.test(v);
const bad = (code, msg) => {
  throw new GateIntakeError(code, msg);
};
const checkKeys = (obj, allowed, label) => {
  for (const k of Object.keys(obj))
    if (!allowed.has(k)) bad('invalid-policy', `${label}: unknown key '${k}'`);
};

function assertNoDuplicateJsonKeys(text, label) {
  let i = 0;
  const n = text.length;
  const ws = () => {
    while (i < n && ' \t\r\n'.includes(text[i])) i++;
  };
  const str = () => {
    const start = i++;
    while (i < n) {
      if (text[i] === '\\') i += 2;
      else if (text[i++] === '"') return JSON.parse(text.slice(start, i));
    }
    bad('invalid-json', `${label}: unterminated string`);
  };
  const val = () => {
    ws();
    const ch = text[i];
    if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']';
      const seen = ch === '{' ? new Set() : null;
      i++;
      ws();
      if (text[i] === close) return void i++;
      while (i < n) {
        ws();
        if (seen) {
          if (text[i] !== '"') bad('invalid-json', `${label}: expected key string`);
          const k = str();
          if (seen.has(k)) bad('invalid-json', `${label}: duplicate JSON key '${k}'`);
          seen.add(k);
          ws();
          if (text[i++] !== ':') bad('invalid-json', `${label}: expected ':'`);
        }
        val();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] === close) return void i++;
        else bad('invalid-json', `${label}: expected ',' or '${close}'`);
      }
      bad('invalid-json', `${label}: unterminated container`);
    } else if (ch === '"') str();
    else {
      const start = i;
      while (i < n && !' \t\r\n,]}'.includes(text[i])) i++;
      if (i === start) bad('invalid-json', `${label}: unexpected token`);
    }
  };
  val();
  ws();
  if (i !== n) bad('invalid-json', `${label}: trailing content`);
}

export function parseJsonObject(text, label) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    bad('invalid-json', `${label}: malformed JSON (${err.message})`);
  }
  assertNoDuplicateJsonKeys(text, label);
  if (!isRec(parsed)) bad('invalid-json', `${label}: expected JSON object`);
  return parsed;
}

export const canonicalJson = (v) =>
  v === null || typeof v !== 'object'
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(canonicalJson).join(',')}]`
      : `{${Object.keys(v)
          .sort(cmp)
          .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
          .join(',')}}`;

export const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const SURFACES_KEYS = new Set(['surfaces']);
const SURFACE_KEYS = new Set(['target', 'reason', 'typeOnly']);
const OWNERS_KEYS = new Set(['owners', 'sharedReads', 'writeExceptions']);
const BASELINE_KEYS = new Set(['total', 'pairs']);

export function decodeSurfaces(text, label = SURFACES_REL) {
  const p = parseJsonObject(text, label);
  checkKeys(p, SURFACES_KEYS, label);
  if (!Array.isArray(p.surfaces)) bad('invalid-policy', `${label}.surfaces: expected array`);
  const seen = new Set();
  const surfaces = p.surfaces.map((raw, i) => {
    const el = `${label}.surfaces[${i}]`;
    if (!isRec(raw)) bad('invalid-policy', `${el}: expected object`);
    checkKeys(raw, SURFACE_KEYS, el);
    if (!isLine(raw.target)) bad('invalid-policy', `${el}.target: required non-empty string`);
    if (!isLine(raw.reason)) bad('invalid-policy', `${el}.reason: required one-line reason`);
    if (Object.hasOwn(raw, 'typeOnly') && typeof raw.typeOnly !== 'boolean')
      bad('invalid-policy', `${el}.typeOnly: expected boolean`);
    if (seen.has(raw.target)) bad('invalid-policy', `${el}: duplicate target '${raw.target}'`);
    seen.add(raw.target);
    return { target: raw.target, reason: raw.reason, typeOnly: raw.typeOnly === true };
  });
  return { surfaces: surfaces.sort((a, b) => cmp(a.target, b.target)) };
}

function decodeReasonMap(raw, label) {
  if (!isRec(raw)) bad('invalid-policy', `${label}: expected object`);
  // Null-prototype map preserves own keys (e.g. __proto__/constructor) without prototype setters.
  const out = Object.create(null);
  for (const k of Object.keys(raw).sort(cmp)) {
    if (!isLine(raw[k])) bad('invalid-policy', `${label}.${k}: required one-line reason`);
    out[k] = raw[k];
  }
  return out;
}

export function decodeSchemaOwners(text, label = SCHEMA_OWNERS_REL) {
  const p = parseJsonObject(text, label);
  checkKeys(p, OWNERS_KEYS, label);
  if (!Array.isArray(p.owners)) bad('invalid-policy', `${label}.owners: expected array`);
  const seen = new Set();
  const owners = p.owners.map((pair, i) => {
    const el = `${label}.owners[${i}]`;
    if (!Array.isArray(pair) || pair.length !== 2 || !isLine(pair[0]) || !isLine(pair[1]))
      bad('invalid-policy', `${el}: expected [table, owner] strings`);
    if (seen.has(pair[0])) bad('invalid-policy', `${el}: duplicate owner '${pair[0]}'`);
    seen.add(pair[0]);
    return [pair[0], pair[1]];
  });
  owners.sort((a, b) => cmp(a[0], b[0]));
  return {
    owners,
    sharedReads: decodeReasonMap(p.sharedReads, `${label}.sharedReads`),
    // Default only on omission; explicit null or non-object fails invalid-policy.
    writeExceptions: Object.hasOwn(p, 'writeExceptions')
      ? decodeReasonMap(p.writeExceptions, `${label}.writeExceptions`)
      : Object.create(null),
  };
}

export function decodePairBaseline(text, label) {
  const p = parseJsonObject(text, label);
  checkKeys(p, BASELINE_KEYS, label);
  if (!Number.isInteger(p.total) || p.total < 0)
    bad('invalid-baseline', `${label}.total: expected non-negative integer`);
  if (!Array.isArray(p.pairs)) bad('invalid-policy', `${label}.pairs: expected array`);
  const seen = new Set();
  for (const item of p.pairs) {
    if (typeof item !== 'string' || !item) bad('invalid-policy', `${label}.pairs: empty string`);
    if (seen.has(item)) bad('invalid-policy', `${label}.pairs: duplicate '${item}'`);
    seen.add(item);
  }
  if (p.total !== p.pairs.length)
    bad('invalid-baseline', `${label}: total (${p.total}) != pairs length (${p.pairs.length})`);
  return { total: p.pairs.length, pairs: [...p.pairs].sort(cmp) };
}

function diffPolicy(baseS, headS, baseO, headO) {
  const out = [];
  const sm = new Map(baseS ? baseS.surfaces.map((s) => [s.target, s]) : []);
  for (const s of headS.surfaces) {
    const prev = sm.get(s.target);
    if (!prev) out.push({ file: SURFACES_REL, kind: 'add', key: s.target });
    else if (prev.reason !== s.reason || prev.typeOnly !== s.typeOnly)
      out.push({ file: SURFACES_REL, kind: 'modify', key: s.target });
  }
  const bom = new Map(baseO ? baseO.owners : []);
  const hom = new Map(headO.owners);
  for (const [t, o] of hom) {
    if (!bom.has(t)) out.push({ file: SCHEMA_OWNERS_REL, kind: 'owner-add', key: t });
    else if (bom.get(t) !== o) out.push({ file: SCHEMA_OWNERS_REL, kind: 'owner-modify', key: t });
  }
  for (const t of bom.keys())
    if (!hom.has(t)) out.push({ file: SCHEMA_OWNERS_REL, kind: 'owner-remove', key: t });
  for (const [field, kind] of [
    ['sharedReads', 'shared-read'],
    ['writeExceptions', 'write-exception'],
  ]) {
    const prev = baseO?.[field] ?? Object.create(null);
    for (const [k, reason] of Object.entries(headO[field])) {
      if (!Object.hasOwn(prev, k))
        out.push({ file: SCHEMA_OWNERS_REL, kind: `${kind}-add`, key: k });
      else if (prev[k] !== reason)
        out.push({ file: SCHEMA_OWNERS_REL, kind: `${kind}-modify`, key: k });
    }
  }
  return out.sort((a, b) => cmp(`${a.file}|${a.kind}|${a.key}`, `${b.file}|${b.kind}|${b.key}`));
}

export function verifyApprovalTrailer(rawText, expectedDigest, key = TRAILER_KEY) {
  const keyLower = key.toLowerCase();
  const matched = [];
  const mismatched = [];
  const malformed = [];
  for (const chunk of rawText.split('\0')) {
    if (!chunk) continue;
    for (const raw of chunk.split('\n')) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (!line) continue;
      const colon = line.indexOf(':');
      if (colon <= 0 || line.slice(0, colon).trim().toLowerCase() !== keyLower) {
        malformed.push(line);
        continue;
      }
      const m = TRAILER_VALUE_RE.exec(line.slice(colon + 1).trim());
      if (!m) malformed.push(line);
      else
        (m[2] === expectedDigest ? matched : mismatched).push({
          issue: m[1],
          digest: m[2],
          reason: m[3],
        });
    }
  }
  if (matched.length === 1 && !mismatched.length && !malformed.length)
    return { ok: true, trailer: matched[0] };
  if (malformed.length)
    return {
      ok: false,
      code: 'malformed-trailer',
      error: `malformed ${key} trailer: '${malformed[0]}'`,
    };
  if (mismatched.length)
    return {
      ok: false,
      code: 'trailer-digest-mismatch',
      error: `${key} digest mismatch (expected ${expectedDigest})`,
    };
  if (matched.length > 1)
    return {
      ok: false,
      code: 'duplicate-trailer',
      error: `expected 1 matching ${key} trailer, found ${matched.length}`,
    };
  return {
    ok: false,
    code: 'missing-trailer',
    error: `missing required ${key} trailer for ${expectedDigest}`,
  };
}

const SPECS = [
  ['surfaces', SURFACES_REL, decodeSurfaces],
  ['baseline', BASELINE_REL, decodePairBaseline],
  ['schemaOwners', SCHEMA_OWNERS_REL, decodeSchemaOwners],
  ['schemaBaseline', SCHEMA_BASELINE_REL, decodePairBaseline],
];

function readSide(snapshot, side) {
  const isHead = side === 'head';
  const ref = isHead ? snapshot.headSha : snapshot.mergeBase;
  const out = {};
  for (const [key, rel, decode] of SPECS) {
    let blob = isHead ? snapshot.readHeadBlob(rel) : snapshot.readBaseBlob(rel);
    if (!isHead && !blob.exists)
      blob = snapshot.readBaseBlob(`${OLD_ARCH_DIR}/${rel.slice(ARCH_DIR.length + 1)}`);
    out[key] = { blob, decoded: blob.exists ? decode(blob.text, `${ref}:${blob.path}`) : null };
  }
  return out;
}

export function evaluatePolicyApproval({ snapshot }) {
  const errors = [];
  const head = readSide(snapshot, 'head');
  if (snapshot.mode !== 'pr') {
    for (const [k, rel] of SPECS)
      if (!head[k].blob.exists)
        errors.push({
          exitCode: 2,
          code: 'missing-head-file',
          message: `${rel}: absent at ${snapshot.headSha}`,
        });
    return {
      ok: !errors.length,
      exitCode: errors.length ? 2 : 0,
      requiresApproval: false,
      bootstrap: false,
      digest: null,
      errors,
    };
  }

  const base = readSide(snapshot, 'base');
  let bootstrap = false;
  for (const [name, pk, bk] of [
    ['rule-12', 'surfaces', 'baseline'],
    ['rule-13', 'schemaOwners', 'schemaBaseline'],
  ]) {
    if (base[pk].blob.exists !== base[bk].blob.exists)
      return {
        ok: false,
        exitCode: 2,
        requiresApproval: false,
        bootstrap: false,
        digest: null,
        errors: [
          {
            exitCode: 2,
            code: 'partial-base-state',
            message: `${name}: partial base absence at ${snapshot.mergeBase}`,
          },
        ],
      };
    if (!base[pk].blob.exists) bootstrap = true;
  }

  for (const [k, rel] of SPECS)
    if (!head[k].blob.exists)
      errors.push({
        exitCode: base[k].blob.exists ? 1 : 2,
        code: 'missing-head-file',
        message: `${rel}: missing at ${snapshot.headSha}`,
      });
  if (errors.length)
    return {
      ok: false,
      exitCode: errors.some((e) => e.exitCode === 2) ? 2 : 1,
      requiresApproval: false,
      bootstrap,
      digest: null,
      errors,
    };

  if (base.schemaBaseline.decoded) {
    const bs = new Set(base.schemaBaseline.decoded.pairs);
    for (const p of head.schemaBaseline.decoded.pairs)
      if (!bs.has(p))
        errors.push({
          exitCode: 1,
          code: 'strict-baseline-growth',
          message: `${SCHEMA_BASELINE_REL}: added ${p}`,
        });
  }

  const hash = (d) => (d ? sha256Hex(canonicalJson(d)) : null);
  const policyChanges = diffPolicy(
    base.surfaces.decoded,
    head.surfaces.decoded,
    base.schemaOwners.decoded,
    head.schemaOwners.decoded,
  );
  const addedExceptions = [];
  const baseR12 = new Set(base.baseline.decoded?.pairs ?? []);
  for (const item of head.baseline.decoded.pairs)
    if (!baseR12.has(item)) addedExceptions.push({ file: BASELINE_REL, item, delta: 1 });
  if (!base.schemaBaseline.decoded)
    for (const item of head.schemaBaseline.decoded.pairs)
      addedExceptions.push({ file: SCHEMA_BASELINE_REL, item, delta: 1 });
  addedExceptions.sort((a, b) => cmp(`${a.file}|${a.item}`, `${b.file}|${b.item}`));

  if (!snapshot.resolvedBase)
    bad('missing-base-ref', 'PR approval requires resolved event base SHA');
  const requiresApproval = policyChanges.length > 0 || addedExceptions.length > 0;
  const digest = sha256Hex(
    canonicalJson({
      schemaVersion: 2,
      eventBase: snapshot.resolvedBase,
      mergeBase: snapshot.mergeBase,
      basePolicyHashes: {
        surfaces: hash(base.surfaces.decoded),
        schemaOwners: hash(base.schemaOwners.decoded),
      },
      headPolicyHashes: {
        surfaces: hash(head.surfaces.decoded),
        schemaOwners: hash(head.schemaOwners.decoded),
      },
      policyChanges,
      addedExceptions,
    }),
  );

  if (errors.length) return { ok: false, exitCode: 1, requiresApproval, bootstrap, digest, errors };
  if (!requiresApproval)
    return { ok: true, exitCode: 0, requiresApproval: false, bootstrap, digest, errors: [] };

  const verdict = verifyApprovalTrailer(snapshot.readTrailers(TRAILER_KEY), digest);
  if (!verdict.ok) {
    errors.push({
      exitCode: 1,
      code: verdict.code,
      message: `${verdict.error}\nrequired trailer: ${TRAILER_KEY}: #<issue> v2 ${digest} <reason>`,
    });
    return { ok: false, exitCode: 1, requiresApproval: true, bootstrap, digest, errors };
  }
  return {
    ok: true,
    exitCode: 0,
    requiresApproval: true,
    bootstrap,
    digest,
    trailer: verdict.trailer,
    errors: [],
  };
}
