#!/usr/bin/env node
// Writes the Brotli copies the production edge serves from /assets/ (#4550). Runs in a build stage of
// apps/platform-web/Dockerfile, so nginx compresses nothing per request and needs no module.
// Usage: node precompress-brotli.mjs <web root> <output root>
// <web root>/assets/a/b.js becomes <output root>/assets/a/b.js: the name is unchanged, so nginx still derives the MIME type
// from the extension. A file whose copy would not be smaller gets none, and nginx falls back to the original.
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { constants, brotliCompress } from 'node:zlib';

const compress = promisify(brotliCompress);

/** Extensions to compress, with the MIME type nginx gives them. nginx.test.mjs keeps the types equal to what gzip covers. */
export const BROTLI_TYPES = Object.freeze({
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
});

export const BROTLI_QUALITY = 11;

/** The Brotli copy of `source`, or null when it would not be smaller. */
export async function brotliCopy(source, quality = BROTLI_QUALITY) {
  const packed = await compress(source, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: quality,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
    },
  });
  return packed.length < source.length ? packed : null;
}

/** Paths under `<root>/assets` that are compressible, relative to `root`. */
export async function compressibleAssets(root) {
  const assets = join(root, 'assets');
  if (!existsSync(assets)) return [];
  const entries = await readdir(assets, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && Object.hasOwn(BROTLI_TYPES, extname(entry.name)))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

export async function precompress(webRoot, outputRoot, quality = BROTLI_QUALITY) {
  // Always present, so the Dockerfile can copy it even when nothing was compressible.
  await mkdir(join(outputRoot, 'assets'), { recursive: true });
  const total = { files: 0, skipped: 0, originalBytes: 0, brotliBytes: 0 };
  // Everything is queued at once: libuv's thread pool bounds the compressions that run together.
  await Promise.all(
    (await compressibleAssets(webRoot)).map(async (path) => {
      const from = join(webRoot, path);
      const source = await readFile(from);
      const packed = await brotliCopy(source, quality);
      if (!packed) {
        total.skipped += 1;
        return;
      }
      const to = join(outputRoot, path);
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, packed);
      // Same Last-Modified as the original, and an ETag that does not change with the build time.
      const { atime, mtime } = await stat(from);
      await utimes(to, atime, mtime);
      total.files += 1;
      total.originalBytes += source.length;
      total.brotliBytes += packed.length;
    }),
  );
  return total;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const [webRoot, outputRoot, ...rest] = process.argv.slice(2);
  if (!webRoot || !outputRoot || rest.length > 0) {
    process.stderr.write('usage: precompress-brotli.mjs <web root> <output root>\n');
    process.exit(2);
  }
  const total = await precompress(webRoot, outputRoot);
  process.stdout.write(
    `precompress-brotli: ${total.files} files, ${total.originalBytes} -> ${total.brotliBytes} bytes, ` +
      `${total.skipped} left out (not smaller)\n`,
  );
}
