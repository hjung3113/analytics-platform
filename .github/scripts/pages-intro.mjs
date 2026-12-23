// The stored intro site of `.github/workflows/pages.yml` (#4473): everything the public site serves outside `storybook/`, kept as one
// file on the app release it was built from: asset `intro-site-<commit>.tar.gz` on release `<ref>`. The live `site-config.js` names both.
// Each check stops the run before the deploy, so the public site stays as it is. An existing asset is never replaced.
// Node builtins only. It lives here, not in `site/scripts/`, because a manual run builds an old ref and must use the script of `main`.
//
//   plan                    which intro to publish → outputs ref, commit, sha, stored (EVENT, REF, SITE_URL)
//   pack <site> <archive>   store a built site, without `storybook/` (REF, COMMIT)
//   check <archive>         is it complete and the intro of REF and COMMIT?
//   store <archive>         attach it to the release (needs `contents: write`)
//   fetch <site>            download the stored intro, check it, unpack it into the empty folder <site>
//   expect <site>           the composed site is complete → output expected (hashes of the public pages)
//   live                    wait until SITE_URL serves EXPECTED, and HOLD_SECONDS have passed
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

/** Public address → the file that answers it. Every one belongs to the stored intro. */
const INTRO_PAGES = {
  '': 'index.html',
  'glossary.html': 'glossary.html',
  'presentation/intro.html': 'presentation/intro.html',
  'demo/': 'demo/index.html',
  'site-config.js': 'site-config.js',
};
// `iframe.html` names the hashed entry file, so it differs whenever the Storybook does.
const STORYBOOK_PAGES = { 'storybook/': 'storybook/index.html', 'storybook/iframe.html': 'storybook/iframe.html' };
const GUIDE = 'See site/AGENTS.md, "Publishing".';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const assetName = (commit) => `intro-site-${commit}.tar.gz`;

/** `site-config.js` → { ref, commit }. Both end up in URLs and step outputs, so their shape is checked. */
export function parseConfig(text, where) {
  let config;
  try {
    config = JSON.parse(/^window\.SITE = (\{.*\});\s*$/.exec(text)[1]);
  } catch {
    throw new Error(`${where} is not a readable site-config.js`);
  }
  const { ref = '', commit = '' } = config;
  if (!/^[A-Za-z0-9][\w.-]*$/.test(ref) || !/^[0-9a-f]{7,40}$/.test(commit)) throw new Error(`${where} names no usable ref and commit`);
  return { ref, commit };
}

// --- The archive: a plain ustar file, gzipped. Regular files only, in name order, with fixed owner, mode and time.

const BLOCK = 512;
const padding = (size) => (BLOCK - (size % BLOCK)) % BLOCK;

/** The header checksum counts its own eight bytes as spaces. */
function checksum(header) {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
  return sum;
}

function tarHeader(path, size) {
  // A long path is split at a `/` into prefix (155 bytes) and name (100 bytes).
  let cut = -1;
  if (Buffer.byteLength(path) > 100) {
    cut = path.indexOf('/', path.length - 101);
    if (cut < 1 || cut > 155 || /[^\x20-\x7e]/.test(path)) throw new Error(`${path}: the path does not fit in the archive`);
  }
  const header = Buffer.alloc(BLOCK);
  const octal = (value, at, length) => header.write(`${value.toString(8).padStart(length - 1, '0')}\0`, at, 'latin1');
  header.write(path.slice(cut + 1), 0, 'utf8');
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  header.write('0', 156, 'latin1');
  header.write('ustar\x0000', 257, 'latin1');
  if (cut > 0) header.write(path.slice(0, cut), 345, 'latin1');
  octal(checksum(header), 148, 7);
  header[155] = 32;
  return header;
}

/** Map(path → bytes) → the archive. The same files give the same bytes on one Node build. */
export function writeArchive(files) {
  const parts = [];
  for (const path of [...files.keys()].sort()) {
    const bytes = files.get(path);
    parts.push(tarHeader(path, bytes.length), bytes, Buffer.alloc(padding(bytes.length)));
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(BLOCK * 2)]), { level: 9 });
}

/** The archive → Map(path → bytes). Refuses every entry that is not a regular file inside the folder, before anything is written. */
export function readArchive(archive) {
  let tar;
  try {
    tar = gunzipSync(archive);
  } catch (error) {
    throw new Error(`the archive is damaged or cut short (${error.message})`);
  }
  const files = new Map();
  let at = 0;
  for (; ; ) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.length < BLOCK) throw new Error('the archive is cut short: it has no end mark');
    if (header.every((byte) => byte === 0)) break;
    const text = (from, length) => header.toString('utf8', from, from + length).split('\0')[0];
    if (parseInt(text(148, 8), 8) !== checksum(header)) throw new Error('the archive is damaged: a header checksum differs');
    const path = [text(345, 155), text(0, 100)].filter(Boolean).join('/');
    if (!['0', ''].includes(text(156, 1))) throw new Error(`the archive holds ${path}, which is not a regular file (links and folders are refused)`);
    if (path.split('/').some((part) => ['', '.', '..'].includes(part)) || path.includes('\\')) throw new Error(`the archive holds ${path}, which leaves its folder`);
    if (path.startsWith('storybook/') || path === 'storybook') throw new Error(`the archive holds ${path}: storybook/ is published on its own`);
    if (files.has(path)) throw new Error(`the archive holds ${path} twice`);
    const size = parseInt(text(124, 12), 8);
    const bytes = tar.subarray(at + BLOCK, at + BLOCK + size);
    if (bytes.length !== size) throw new Error(`the archive is cut short in ${path}`);
    files.set(path, bytes);
    at += BLOCK + size + padding(size);
  }
  return files;
}

/** Throws unless the files are the complete intro of this ref and commit. */
export function checkIntro(files, { ref, commit }) {
  const missing = Object.values(INTRO_PAGES).filter((path) => !files.get(path)?.length);
  if (missing.length) throw new Error(`the intro is incomplete: ${missing.join(', ')} is missing or empty`);
  const found = parseConfig(files.get('site-config.js').toString(), 'the site-config.js of the archive');
  if (found.ref !== ref || found.commit !== commit) throw new Error(`the archive is the intro of ${found.ref} (${found.commit}), not of ${ref} (${commit})`);
}

function readFolder(dir, prefix = '') {
  const files = new Map();
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (path === 'storybook') continue;
    if (entry.isDirectory()) for (const [name, bytes] of readFolder(dir, `${path}/`)) files.set(name, bytes);
    else if (entry.isFile()) files.set(path, readFileSync(join(dir, path)));
    else throw new Error(`${path} is not a regular file`);
  }
  return files;
}

export function pack(dir, identity) {
  const archive = writeArchive(readFolder(dir));
  checkIntro(readArchive(archive), identity);
  return archive;
}

export function unpack(archive, dir, identity) {
  const files = readArchive(archive);
  checkIntro(files, identity);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} is not empty`);
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  return files.size;
}

// --- The release. `http` is `fetch`, bound to the repository and its token.

export function github({ repo, token, http = fetch }) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(token && { Authorization: `Bearer ${token}` }) };
  const call = (url, init = {}) => http(url, { ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(120_000) });
  const get = async (path) => {
    const response = await call(`https://api.github.com/repos/${repo}/${path}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status} for ${path}. Run it again.`);
    return response.json();
  };
  return {
    release: (ref) => get(`releases/tags/${ref}`),
    releases: () => get('releases?per_page=100'),
    commit: async (ref) => (await get(`commits/tags/${ref}`))?.sha,
    async download(asset) {
      const response = await call(asset.url, { headers: { Accept: 'application/octet-stream' } });
      if (!response.ok) throw new Error(`the download of ${asset.name} answered HTTP ${response.status}. Run it again.`);
      return Buffer.from(await response.arrayBuffer());
    },
    /** false when the release already has an asset of that name. */
    async upload(release, name, bytes) {
      const response = await call(`https://uploads.github.com/repos/${repo}/releases/${release.id}/assets?name=${name}`, {
        method: 'POST',
        body: bytes,
        headers: { 'Content-Type': 'application/gzip' },
      });
      if (response.status === 422) return false;
      if (!response.ok) throw new Error(`the upload of ${name} to release ${release.tag_name} answered HTTP ${response.status}`);
      return true;
    },
  };
}

/** The asset of this intro, or undefined. An asset without a finished upload or a digest cannot be trusted. */
function findAsset(release, commit) {
  const asset = release.assets.find(({ name }) => name === assetName(commit));
  if (asset && (asset.state !== 'uploaded' || !/^sha256:[0-9a-f]{64}$/.test(asset.digest))) {
    throw new Error(`${asset.name} on release ${release.tag_name} is not a finished upload. Delete it there by hand, then store the intro again. ${GUIDE}`);
  }
  return asset;
}

/** Which intro this run publishes. A push keeps the live one; a manual run takes the app release the person named. */
export async function plan({ event, ref, siteUrl, api, http = fetch }) {
  if (event === 'push') {
    const url = `${siteUrl}site-config.js`;
    const response = await http(url, { signal: AbortSignal.timeout(30_000) });
    const wayOut = `Run it again; if ${url} stays unreadable, publish the intro with a manual run. ${GUIDE}`;
    if (!response.ok) throw new Error(`the live intro is unknown: ${url} answered HTTP ${response.status}. ${wayOut}`);
    let live;
    try {
      live = parseConfig(await response.text(), url);
    } catch (error) {
      throw new Error(`the live intro is unknown: ${error.message}. ${wayOut}`);
    }
    const release = await api.release(live.ref);
    if (!release || !findAsset(release, live.commit)) {
      throw new Error(`the live intro ${live.ref} (${live.commit}) is not stored: release ${live.ref} ${release ? `has no ${assetName(live.commit)}` : 'does not exist'}. Attach the archive, or publish an intro with a manual run. ${GUIDE}`);
    }
    return { ...live, sha: '', stored: true };
  }
  // SDK releases (`sdk-v*`) carry their own fixed set of assets.
  const release = /^v[\w.-]+$/.test(ref) ? await api.release(ref) : null;
  if (!release) {
    const refs = (await api.releases()).map(({ tag_name }) => tag_name).filter((tag) => tag.startsWith('v')).slice(0, 10);
    throw new Error(`"${ref}" is not an app release (v*), and the stored intro lives on one. Newest that can be chosen: ${refs.join(', ')}. ${GUIDE}`);
  }
  const sha = await api.commit(ref);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`the tag ${ref} has no commit`);
  const commit = sha.slice(0, 7);
  return { ref, commit, sha, stored: Boolean(findAsset(release, commit)) };
}

export async function store({ archive, ref, commit, api }) {
  checkIntro(readArchive(archive), { ref, commit });
  const name = assetName(commit);
  const release = await api.release(ref);
  if (!release) throw new Error(`release ${ref} does not exist`);
  if (!(await api.upload(release, name, archive))) {
    if (findAsset(await api.release(ref), commit)) return `${name} is already on release ${ref}; it stays, and this run publishes it`;
    throw new Error(`release ${ref} refused ${name}`);
  }
  const asset = findAsset(await api.release(ref), commit);
  if (asset?.digest !== `sha256:${sha256(archive)}`) {
    throw new Error(`${name} on release ${ref} is not what was uploaded. Delete it there by hand, then run this again. ${GUIDE}`);
  }
  return `stored ${name} on release ${ref} (${asset.digest})`;
}

async function download({ ref, commit, api }) {
  const release = await api.release(ref);
  const asset = release && findAsset(release, commit);
  if (!asset) throw new Error(`${assetName(commit)} is not on release ${ref}. ${GUIDE}`);
  const archive = await api.download(asset);
  if (`sha256:${sha256(archive)}` !== asset.digest) {
    throw new Error(`the download of ${asset.name} from release ${ref} does not match its digest (${archive.length} of ${asset.size} bytes). Run it again. ${GUIDE}`);
  }
  return archive;
}

/** Downloads the stored intro into the empty folder `dir`; nothing is written unless every check passed. */
export async function fetchIntro({ dir, api, ...identity }) {
  const archive = await download({ ...identity, api });
  try {
    checkIntro(readArchive(archive), identity);
  } catch (error) {
    throw new Error(`${assetName(identity.commit)} on release ${identity.ref} cannot be used: ${error.message}. Delete it there by hand, then store the intro again. ${GUIDE}`);
  }
  return unpack(archive, dir, identity);
}

// --- The public site.

/** Public address → hash of the file that must answer it. */
export function expectedPages(dir) {
  return Object.fromEntries(
    Object.entries({ ...INTRO_PAGES, ...STORYBOOK_PAGES }).map(([url, path]) => {
      if (!existsSync(join(dir, path))) throw new Error(`the site to publish has no ${path}`);
      return [url, sha256(readFileSync(join(dir, path)))];
    }),
  );
}

/**
 * Polls until every page serves the expected bytes. Pages caches an answer for 600 s, and a query string does not get past that cache.
 * One poll sees one cache node, so a changed intro also waits `holdSeconds` (longer than the cache): after it no node can hand
 * the old `site-config.js` to the next push, which would bring the old intro back.
 */
export async function waitForLive({ siteUrl, expected, holdSeconds = 0, limitSeconds = 900, everySeconds = 10, http = fetch, wait = sleep, now = Date.now }) {
  const start = now();
  for (; ; ) {
    const old = [];
    for (const [page, hash] of Object.entries(expected)) {
      try {
        const response = await http(siteUrl + page, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) old.push(`/${page} (HTTP ${response.status})`);
        else if (sha256(Buffer.from(await response.arrayBuffer())) !== hash) old.push(`/${page} (other content)`);
      } catch (error) {
        old.push(`/${page} (${error.message})`);
      }
    }
    const seconds = Math.round((now() - start) / 1000);
    if (!old.length && seconds >= holdSeconds) return seconds;
    if (seconds >= limitSeconds) {
      throw new Error(`${siteUrl} does not serve what was deployed after ${seconds} s: ${old.join(', ')}. Re-run this job; if it fails again, run the workflow again. ${GUIDE}`);
    }
    await wait((old.length ? everySeconds : Math.max(1, holdSeconds - seconds)) * 1000);
  }
}

async function main([command, ...paths]) {
  const { EVENT, REF, COMMIT, SITE_URL, EXPECTED, HOLD_SECONDS, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_OUTPUT } = process.env;
  const identity = { ref: REF, commit: COMMIT };
  const api = github({ repo: GITHUB_REPOSITORY, token: GITHUB_TOKEN });
  const output = (values) => {
    const text = Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join('');
    process.stdout.write(text);
    if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, text);
  };
  const commands = {
    plan: [0, async () => output(await plan({ event: EVENT, ref: REF, siteUrl: SITE_URL, api }))],
    pack: [2, (site, archive) => {
      const bytes = pack(site, identity);
      writeFileSync(archive, bytes, { flag: 'wx' });
      console.log(`packed ${archive}: ${bytes.length} bytes, sha256:${sha256(bytes)}`);
    }],
    check: [1, (archive) => {
      const bytes = readFileSync(archive);
      const files = readArchive(bytes);
      checkIntro(files, identity);
      console.log(`${archive} is the intro of ${REF} (${COMMIT}): ${files.size} files, sha256:${sha256(bytes)}`);
    }],
    store: [1, async (archive) => console.log(await store({ archive: readFileSync(archive), ...identity, api }))],
    fetch: [1, async (site) => console.log(`unpacked ${await fetchIntro({ dir: site, ...identity, api })} files of the intro ${REF} (${COMMIT})`)],
    expect: [1, (site) => output({ expected: JSON.stringify(expectedPages(site)) })],
    live: [0, async () => console.log(`${SITE_URL} serves what was deployed (after ${await waitForLive({ siteUrl: SITE_URL, expected: JSON.parse(EXPECTED), holdSeconds: Number(HOLD_SECONDS) })} s)`)],
  };
  const [count, run] = commands[command] ?? [];
  if (!run || paths.length !== count) throw new Error(`usage: pages-intro.mjs ${Object.keys(commands).join('|')} (see the top of the file)`);
  await run(...paths);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(`pages-intro: ${error.message}`);
    process.exitCode = 1;
  });
}
