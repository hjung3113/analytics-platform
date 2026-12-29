// Verified-checkout reader (#4464). Node builtins only.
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

const STRICT_NODE_PIN_RE = /^\d+\.\d+\.\d+\r?\n?$/;

const fail = (code, msg) => {
  throw new GateIntakeError(code, msg);
};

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
  try {
    const bytes = readFileSync(abs);
    return { bytes, text: bytes.toString('utf8') };
  } catch (err) {
    return fail('input-read-error', `${relPath}: cannot read (${err?.code ?? err?.message})`);
  }
}

function createGitRunner(root) {
  return (...args) => {
    try {
      return execFileSync('git', args, {
        cwd: root,
        maxBuffer: 128 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      if (err?.code === 'ENOENT') fail('git-missing', 'git executable not found in PATH');
      const stderr = err?.stderr ? Buffer.from(err.stderr).toString('utf8').trim() : err?.message;
      return fail('git-command-failed', `git ${args.join(' ')} failed: ${stderr}`);
    }
  };
}

/**
 * Binds the checkout to one head commit (clean tracked tree) and, when `baseRef` is given, to the
 * unique merge-base. `mode: 'pr'` also requires full history and a base.
 */
export function openSnapshot({ root, baseRef = null, headSha = 'HEAD', mode = 'pr' }) {
  const absRoot = realpathSync(resolve(root));
  const git = createGitRunner(absRoot);
  const gitStr = (...args) =>
    git(...args)
      .toString('utf8')
      .trim();

  if (mode === 'pr') {
    if (gitStr('rev-parse', '--is-shallow-repository') === 'true')
      fail('shallow-history', 'PR mode requires full Git history (fetch-depth: 0)');
    if (!baseRef) fail('missing-base-ref', 'PR mode requires an explicit base commit SHA');
  }
  const head = gitStr('rev-parse', '--verify', `${headSha}^{commit}`);
  const actualHead = gitStr('rev-parse', '--verify', 'HEAD^{commit}');
  if (actualHead !== head)
    fail('head-mismatch', `checked-out HEAD (${actualHead}) != expected (${head})`);
  if (gitStr('diff-index', '--cached', '--raw', '--no-abbrev', '-z', head))
    fail('dirty-checkout', `staged changes differ from ${head}`);
  if (gitStr('diff-files', '--raw', '--no-abbrev', '-z'))
    fail('dirty-checkout', `working-tree tracked files differ from ${head}`);

  let resolvedBase = null;
  let mergeBase = null;
  if (baseRef) {
    resolvedBase = gitStr('rev-parse', '--verify', `${baseRef}^{commit}`);
    const mergeBases = gitStr('merge-base', '--all', resolvedBase, head)
      .split('\n')
      .filter(Boolean);
    if (mergeBases.length !== 1)
      fail('invalid-merge-base', `expected unique merge-base, got ${mergeBases.length}`);
    mergeBase = mergeBases[0];
  }

  const headEntries = new Map(
    git('ls-tree', '-r', '-z', head)
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .map((record) => {
        const [meta, path] = record.split('\t');
        const [mode, , oid] = meta.split(' ');
        return [path, { mode, oid }];
      }),
  );

  const verifyCommittedRegularFiles = (relPaths) => {
    for (const rel of relPaths) {
      const entry = headEntries.get(rel);
      if (!entry) fail('missing-head-file', `${rel}: not committed at ${head}`);
      if (entry.mode !== '100644' && entry.mode !== '100755')
        fail('unexpected-git-mode', `${rel}: got ${entry.mode}`);
      if (!git('cat-file', 'blob', entry.oid).equals(readRegularWorktreeFile(absRoot, rel).bytes))
        fail('dirty-checkout', `${rel}: working tree bytes differ from committed ${head}`);
    }
  };

  /** Text of `rel` at `ref`, or null when the tree listing proves it absent. */
  const readAt = (ref, rel) =>
    gitStr('ls-tree', '--name-only', ref, '--', rel)
      ? git('cat-file', 'blob', `${ref}:${rel}`).toString('utf8')
      : null;

  return {
    root: absRoot,
    headSha: head,
    resolvedBase,
    mergeBase,
    verifyCommittedRegularFiles,
    readAt,
  };
}
