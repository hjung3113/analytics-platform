// Strict Git snapshot and verified-checkout reader (#4464 PR 2). Node builtins only.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

export class GateIntakeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GateIntakeError';
    this.code = code;
  }
}

const VALID_MODES = new Set(['100644', '100755', '120000', '160000']);
const HEX_OID_RE = /^[0-9a-f]{40,64}$/;
const STRICT_NODE_PIN_RE = /^\d+\.\d+\.\d+\r?\n?$/;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const fail = (code, msg) => {
  throw new GateIntakeError(code, msg);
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
    fail('invalid-json', `${label}: unterminated string`);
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
          if (text[i] !== '"') fail('invalid-json', `${label}: expected key string`);
          const k = str();
          if (seen.has(k)) fail('invalid-json', `${label}: duplicate JSON key '${k}'`);
          seen.add(k);
          ws();
          if (text[i++] !== ':') fail('invalid-json', `${label}: expected ':'`);
        }
        val();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] === close) return void i++;
        else fail('invalid-json', `${label}: expected ',' or '${close}'`);
      }
      fail('invalid-json', `${label}: unterminated container`);
    } else if (ch === '"') str();
    else {
      const start = i;
      while (i < n && !' \t\r\n,]}'.includes(text[i])) i++;
      if (i === start) fail('invalid-json', `${label}: unexpected token`);
    }
  };
  val();
  ws();
  if (i !== n) fail('invalid-json', `${label}: trailing content`);
}

export function parseJsonObject(text, label) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    fail('invalid-json', `${label}: malformed JSON (${err.message})`);
  }
  assertNoDuplicateJsonKeys(text, label);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    fail('invalid-json', `${label}: expected JSON object`);
  return parsed;
}

function decodeUtf8(buf, ctx) {
  try {
    return utf8.decode(buf);
  } catch (err) {
    fail('invalid-utf8', `${ctx}: invalid UTF-8 (${err.message})`);
  }
}

export function isNormalizedPosixPath(path) {
  if (!path || typeof path !== 'string' || path.includes('\\')) return false;
  if (path.startsWith('/') || path.endsWith('/') || path.includes('//')) return false;
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return path.split('/').every((p) => p && p !== '.' && p !== '..');
}

export function parseStrictNodePin(text, label) {
  if (!STRICT_NODE_PIN_RE.test(text))
    fail('invalid-nvmrc', `${label}: expected exact X.Y.Z, got ${JSON.stringify(text)}`);
  return text.trim();
}

export function readRegularWorktreeFile(root, relPath) {
  const abs = resolve(root, relPath);
  let stat;
  try {
    stat = lstatSync(abs);
  } catch (err) {
    fail('input-read-error', `${relPath}: cannot stat (${err?.code ?? err?.message})`);
  }
  if (!stat.isFile()) {
    const kind = stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : 'special';
    fail('input-read-error', `${relPath}: expected regular file, got ${kind}`);
  }
  let bytes;
  try {
    bytes = readFileSync(abs);
  } catch (err) {
    fail('input-read-error', `${relPath}: cannot read (${err?.code ?? err?.message})`);
  }
  return { bytes, text: decodeUtf8(bytes, relPath) };
}

function createGitRunner(root) {
  return (...args) => {
    try {
      return execFileSync('git', args, {
        cwd: root,
        encoding: 'buffer',
        maxBuffer: 128 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      if (err?.code === 'ENOENT') fail('git-missing', 'git executable not found in PATH');
      const stderr = err?.stderr ? Buffer.from(err.stderr).toString('utf8').trim() : err?.message;
      fail('git-command-failed', `git ${args.join(' ')} failed: ${stderr}`);
    }
  };
}

export function parseLsTreeRecords(rawBuffer, label) {
  const text = decodeUtf8(rawBuffer, `ls-tree ${label}`);
  const entries = new Map();
  if (!text) return entries;
  if (!text.endsWith('\0')) fail('truncated-git-output', `${label}: ls-tree not NUL-terminated`);
  for (const rec of text.slice(0, -1).split('\0')) {
    const tab = rec.indexOf('\t');
    if (tab === -1) fail('malformed-git-output', `${label}: missing tab in ls-tree record`);
    const meta = rec.slice(0, tab).split(' ');
    if (meta.length !== 3) fail('malformed-git-output', `${label}: bad ls-tree meta length`);
    const [mode, type, oid] = meta;
    const path = rec.slice(tab + 1);
    if (!VALID_MODES.has(mode) && type !== 'tree')
      fail('unexpected-git-mode', `${label}: unexpected mode '${mode}' for ${path}`);
    if (!HEX_OID_RE.test(oid)) fail('malformed-git-output', `${label}: bad oid '${oid}'`);
    if (!isNormalizedPosixPath(path)) fail('invalid-git-path', `${label}: bad path '${path}'`);
    if (entries.has(path)) fail('duplicate-git-path', `${label}: duplicate path '${path}'`);
    entries.set(path, { mode, type, oid, path });
  }
  return entries;
}

function readBlob(git, entries, refLabel, rel) {
  if (!isNormalizedPosixPath(rel)) fail('invalid-path', `invalid relative path '${rel}'`);
  const entry = entries.get(rel);
  if (!entry) return { exists: false, path: null, text: null };
  if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755'))
    fail('unexpected-git-mode', `${rel} at ${refLabel}: got ${entry.mode} ${entry.type}`);
  const bytes = git('cat-file', 'blob', entry.oid);
  return {
    exists: true,
    path: rel,
    text: decodeUtf8(bytes, `${refLabel}:${rel}`),
  };
}

export function openSnapshot({
  root,
  baseRef = null,
  headSha = 'HEAD',
  mode = 'pr',
  allowWorkingTree = false,
} = {}) {
  const absRoot = realpathSync(resolve(root));
  if (!lstatSync(resolve(absRoot, '.git'), { throwIfNoEntry: false }))
    fail('git-missing', `${absRoot}: not a git repository`);
  const git = createGitRunner(absRoot);
  const gitStr = (label, ...args) => decodeUtf8(git(...args), label).trim();

  if (mode === 'pr') {
    if (gitStr('shallow', 'rev-parse', '--is-shallow-repository') === 'true')
      fail('shallow-history', 'PR mode requires full Git history (fetch-depth: 0)');
    if (!baseRef) fail('missing-base-ref', 'PR mode requires an explicit base commit SHA');
  }
  if (!headSha || typeof headSha !== 'string') fail('invalid-head-sha', 'head SHA is required');
  const resolvedHead = gitStr('head', 'rev-parse', '--verify', `${headSha}^{commit}`);
  if (!HEX_OID_RE.test(resolvedHead))
    fail('invalid-head-sha', `invalid head commit '${resolvedHead}'`);

  if (!allowWorkingTree) {
    const actualHead = gitStr('HEAD', 'rev-parse', '--verify', 'HEAD^{commit}');
    if (actualHead !== resolvedHead)
      fail('head-mismatch', `checked-out HEAD (${actualHead}) != expected (${resolvedHead})`);
    const staged = gitStr(
      'staged',
      'diff-index',
      '--cached',
      '--raw',
      '--no-abbrev',
      '-z',
      resolvedHead,
    );
    if (staged) fail('dirty-checkout', `staged changes differ from ${resolvedHead}`);
    const unstaged = gitStr('unstaged', 'diff-files', '--raw', '--no-abbrev', '-z');
    if (unstaged) fail('dirty-checkout', `working-tree tracked files differ from ${resolvedHead}`);
  }

  let resolvedBase = null;
  let mergeBase = null;
  if (baseRef) {
    resolvedBase = gitStr('base', 'rev-parse', '--verify', `${baseRef}^{commit}`);
    if (!HEX_OID_RE.test(resolvedBase)) fail('invalid-base-ref', `invalid base '${resolvedBase}'`);
    const mbs = gitStr('merge-base', 'merge-base', '--all', resolvedBase, resolvedHead)
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (mbs.length !== 1 || !HEX_OID_RE.test(mbs[0]))
      fail('invalid-merge-base', `expected unique merge-base, got ${mbs.length}`);
    mergeBase = mbs[0];
  }
  let baseEntries = null;
  const ensureBaseEntries = () => {
    if (!mergeBase) fail('missing-base-ref', 'cannot read base blob without merge-base');
    if (!baseEntries) {
      baseEntries = parseLsTreeRecords(git('ls-tree', '-r', '-z', mergeBase), `base:${mergeBase}`);
    }
    return baseEntries;
  };
  const headEntries = parseLsTreeRecords(
    git('ls-tree', '-r', '-z', resolvedHead),
    `head:${resolvedHead}`,
  );

  const verifyCommittedRegularFiles = (relPaths) => {
    if (allowWorkingTree) return;
    for (const rel of relPaths) {
      if (!isNormalizedPosixPath(rel)) fail('invalid-path', `invalid relative path '${rel}'`);
      const entry = headEntries.get(rel);
      if (!entry) fail('missing-head-file', `${rel}: not committed at ${resolvedHead}`);
      if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755'))
        fail('unexpected-git-mode', `${rel}: got ${entry.mode} ${entry.type}`);
      const disk = readRegularWorktreeFile(absRoot, rel);
      if (!git('cat-file', 'blob', entry.oid).equals(disk.bytes))
        fail('dirty-checkout', `${rel}: working tree bytes differ from committed ${resolvedHead}`);
    }
  };

  const readTrailers = (key) => {
    if (!mergeBase) fail('missing-base-ref', 'cannot read PR trailers without merge-base');
    const raw = git(
      'log',
      '-z',
      `--format=%(trailers:key=${key},unfold)`,
      `${mergeBase}..${resolvedHead}`,
    );
    if (raw.length > 0 && raw[raw.length - 1] !== 0)
      fail('truncated-git-output', `trailers:${key}: git log -z not NUL-terminated`);
    return decodeUtf8(raw, `trailers:${key}`);
  };

  return {
    root: absRoot,
    mode,
    headSha: resolvedHead,
    resolvedBase,
    mergeBase,
    headEntries,
    readHeadBlob: (rel) => readBlob(git, headEntries, resolvedHead, rel),
    readBaseBlob: (rel) => readBlob(git, ensureBaseEntries(), mergeBase, rel),
    verifyCommittedRegularFiles,
    readTrailers,
  };
}
