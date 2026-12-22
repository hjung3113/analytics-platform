// Static check of the production edge config (#1266 b1d). No nginx or Docker is reached.
// Run: node ops/platform-api/edge/nginx.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BROTLI_TYPES } from './precompress-brotli.mjs';

const conf = readFileSync(fileURLToPath(new URL('nginx.conf', import.meta.url)), 'utf8')
  .split('\n')
  .filter((line) => !line.trim().startsWith('#'))
  .join('\n');
const archiveLocation = '= /api/v1/platform/files/log-archive';
const longUploadLocations = ['= /api/v1/platform/files/data-file', archiveLocation];
const uploadLocations = ['= /api/v1/platform/files', ...longUploadLocations];

// Top-level `location` blocks of the server, in file order: [header, body].
function locations() {
  const found = [];
  const re = /^ {4}location\s+([^{]+?)\s*\{\n([\s\S]*?)^ {4}\}/gm;
  for (let m = re.exec(conf); m; m = re.exec(conf)) found.push([m[1].trim(), m[2]]);
  return found;
}

test('edge: routes are declared in the decided order', () => {
  assert.deepEqual(
    locations().map(([header]) => header),
    [
      ...uploadLocations,
      '@upload_relogin_required',
      '^~ /api/features/',
      '^~ /api/',
      '^~ /auth/',
      '^~ /assets/',
      '^~ /__brotli/',
      '= /index.html',
      '/',
    ],
  );
});

test('edge: the generic upload has multipart headroom and non-upload routes inherit 26m', () => {
  const byHeader = Object.fromEntries(locations());
  const upload = byHeader['= /api/v1/platform/files'];
  assert.match(upload, /proxy_pass http:\/\/\$backend_upstream;/);
  const limit = Number(upload.match(/client_max_body_size (\d+)m;/)?.[1]);
  // 32 MiB plus multipart overhead, and room for the one-byte-over file to reach the backend's own validation.
  assert.ok(limit > 32, 'upload route allows more than 32 MiB');
  assert.doesNotMatch(upload, /rewrite|try_files/);
  for (const [header, body] of locations()) {
    if (!uploadLocations.includes(header))
      assert.doesNotMatch(body, /client_max_body_size/, header);
  }
  assert.equal([...conf.matchAll(/client_max_body_size 26m;/g)].length, 1);
});

test('edge: the data-file upload route alone accepts 66m (64 MiB + overhead) and is not buffered', () => {
  const upload = Object.fromEntries(locations())['= /api/v1/platform/files/data-file'];
  assert.match(upload, /client_max_body_size 66m;/);
  assert.match(upload, /proxy_request_buffering off;/);
  assert.match(upload, /proxy_pass http:\/\/\$backend_upstream;/);
  assert.doesNotMatch(upload, /rewrite|try_files/);
  assert.equal([...conf.matchAll(/client_max_body_size 66m;/g)].length, 1);
});

test('edge: the log-archive route accepts 34m (32 MiB + overhead) and is streamed unchanged', () => {
  const upload = Object.fromEntries(locations())[archiveLocation];
  assert.ok(upload, 'exact archive route exists');
  assert.match(upload, /client_max_body_size 34m;/);
  assert.match(upload, /proxy_request_buffering off;/);
  assert.match(upload, /proxy_pass http:\/\/\$backend_upstream;/);
  assert.doesNotMatch(upload, /rewrite|try_files/);
});

test('edge: data-file and log-archive wait longer than the shared client upload budget', () => {
  const policy = readFileSync(
    fileURLToPath(
      new URL('../../../packages/sdk/contracts/src/adapter/data-file-policy.ts', import.meta.url),
    ),
    'utf8',
  );
  const clientSeconds =
    Number(
      policy.match(/export const DATA_FILE_UPLOAD_TIMEOUT_MS = ([\d_]+);/)?.[1].replaceAll('_', ''),
    ) / 1000;
  assert.ok(clientSeconds > 0, 'DATA_FILE_UPLOAD_TIMEOUT_MS found');
  const byHeader = Object.fromEntries(locations());
  for (const name of ['proxy_read_timeout', 'proxy_send_timeout']) {
    for (const [header, body] of Object.entries(byHeader)) {
      const directive = body.match(new RegExp(`${name} (\\d+)s;`));
      if (longUploadLocations.includes(header)) {
        assert.ok(Number(directive?.[1]) > clientSeconds, `${header}: ${name}`);
      } else {
        assert.equal(directive, null, `${header}: ${name}`);
      }
    }
  }
});

test('edge: /api/features/ is stripped, /api/ and /auth/ are forwarded unchanged', () => {
  const byHeader = Object.fromEntries(locations());
  assert.match(byHeader['^~ /api/features/'], /rewrite \^\/api\/features\/\(\.\*\)\$ \/\$1 break;/);
  assert.match(byHeader['^~ /api/features/'], /proxy_pass http:\/\/\$backend_upstream;/);
  for (const header of ['^~ /api/', '^~ /auth/']) {
    assert.match(byHeader[header], /proxy_pass http:\/\/\$backend_upstream;/, header);
    assert.doesNotMatch(byHeader[header], /rewrite/, header);
  }
  assert.match(conf, /set \$backend_upstream backend:3001;/);
});

test('edge: no SPA fallback on proxied locations and only upload redirects are intercepted', () => {
  let outsideUploads = conf;
  for (const [header, body] of locations()) {
    if (uploadLocations.includes(header)) {
      outsideUploads = outsideUploads.replace(`    location ${header} {\n${body}    }`, '');
    }
  }
  assert.doesNotMatch(outsideUploads, /proxy_intercept_errors\s+on|\berror_page\b/);
  for (const [header, body] of locations().filter(([, b]) => b.includes('proxy_pass'))) {
    assert.doesNotMatch(body, /try_files|index\.html/, header);
  }
});

test('edge: upload routes turn followable redirects into a JSON 401', () => {
  const byHeader = Object.fromEntries(locations());
  for (const header of uploadLocations) {
    const body = byHeader[header];
    assert.match(body, /proxy_intercept_errors on;/, header);
    assert.deepEqual(
      body.match(/\berror_page\b[^;]+;/g),
      ['error_page 301 302 303 307 308 =401 @upload_relogin_required;'],
      header,
    );
  }
  const response = byHeader['@upload_relogin_required'];
  assert.match(response, /default_type application\/json;/);
  assert.match(response, /add_header Cache-Control "no-store" always;/);
  const reply = response.match(/return 401 '([^']+)';/);
  assert.ok(reply);
  assert.deepEqual(JSON.parse(reply[1]), { code: 'upload_relogin_required' });
});

test('edge: SPA fallback and cache headers', () => {
  const byHeader = Object.fromEntries(locations());
  assert.match(byHeader['/'], /try_files \$uri \/index\.html;/);
  assert.match(byHeader['= /index.html'], /Cache-Control "no-cache"/);
  assert.match(byHeader['^~ /assets/'], /try_files \$uri =404;/);
  assert.match(byHeader['^~ /assets/'], /add_header Cache-Control \$asset_cache_control;/);
});

test('edge: long immutable caching only on successful asset responses', () => {
  const map = conf.match(/map \$status \$asset_cache_control \{([\s\S]*?)\n\}/)[1];
  assert.match(map, /default ""/);
  assert.match(map, /^\s*200 "public, max-age=31536000, immutable";/m);
  assert.doesNotMatch(map, /\b(404|4\d\d|5\d\d)\b/);
  // No literal immutable header (which would need `always` to reach a 404) anywhere else.
  assert.doesNotMatch(conf.replace(map, ''), /immutable/);
  assert.doesNotMatch(
    locations().find(([h]) => h === '^~ /assets/')[1],
    /Cache-Control[^\n]*always/,
  );
});

// #4550: Brotli copies made at image build.
test('edge: only a request that accepts br is pointed at the Brotli copies', () => {
  const map = conf.match(/map \$http_accept_encoding \$asset_brotli_root \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(map, 'Accept-Encoding map exists');
  const rules = [...map.matchAll(/^\s*("[^"]*"|\S+)\s+(\S+);$/gm)].map((m) => [m[1], m[2]]);
  assert.equal(rules.length, 2);
  // The default names a path that cannot exist, so the file test below fails and the original is served.
  assert.deepEqual(rules[0], ['default', '/dev/null']);
  assert.equal(rules[1][1], '/usr/share/nginx/brotli');
  const accepts = new RegExp(rules[1][0].match(/^"~\*(.*)"$/)[1], 'i');
  for (const value of [
    'br',
    'gzip, br',
    'gzip,br',
    'br, gzip',
    'gzip, deflate, br, zstd',
    'BR',
    'br;q=1',
    'br;q=1.0',
    'br;q=0.5',
    'br ; q=0.001, gzip',
  ]) {
    assert.match(value, accepts);
  }
  for (const value of [
    '',
    'gzip',
    'identity',
    '*',
    'br;q=0',
    'br; q=0',
    'br;q=0.0',
    'br;q=0.000, gzip',
    'gzip, br;q=0',
    'brotli',
    'x-br',
    'gzip;q=0.5',
  ]) {
    assert.doesNotMatch(value, accepts);
  }
});

test('edge: Brotli copies are internal, never compressed again, and cached like the original', () => {
  const byHeader = Object.fromEntries(locations());
  const assets = byHeader['^~ /assets/'];
  const brotli = byHeader['^~ /__brotli/'];
  assert.ok(brotli, 'Brotli location exists');
  assert.match(
    assets,
    /if \(-f \$asset_brotli_root\$uri\) \{\s*rewrite \^ \/__brotli\$uri last;\s*\}/,
  );
  assert.match(brotli, /^\s*internal;/m);
  assert.match(brotli, /alias \/usr\/share\/nginx\/brotli\/;/);
  // The gzip filter does not see a Content-Encoding set by add_header: gzip on here would compress the body twice.
  assert.match(brotli, /^\s*gzip off;/m);
  assert.match(brotli, /add_header Content-Encoding br;/);
  // A multipart or 416 body made for a Range is not Brotli, but would carry that header. The plain files keep ranges.
  assert.match(brotli, /^\s*max_ranges 0;/m);
  assert.equal([...conf.matchAll(/max_ranges/g)].length, 1);
  const added = (body) =>
    body.match(/add_header [^\n]+/g).filter((h) => !/Content-Encoding/.test(h));
  assert.deepEqual(added(brotli), added(assets));
  for (const [header, body] of locations()) {
    if (header !== '^~ /__brotli/') assert.doesNotMatch(body, /Content-Encoding/, header);
  }
});

test('edge: asset answers vary by Accept-Encoding', () => {
  const byHeader = Object.fromEntries(locations());
  for (const header of ['^~ /assets/', '^~ /__brotli/']) {
    assert.match(byHeader[header], /add_header Vary "Accept-Encoding";/, header);
  }
});

test('edge image: the Brotli copies cover exactly the types gzip covers', () => {
  // nginx always compresses text/html, so gzip_types does not list it.
  const gzipTypes = conf.match(/gzip_types ([^;]+);/)[1].split(/\s+/);
  assert.deepEqual([...gzipTypes, 'text/html'].sort(), Object.values(BROTLI_TYPES).sort());
});

test('edge image: a build stage makes the copies outside the web root, on the API image Node', () => {
  const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  const dockerfile = read('../../../apps/platform-web/Dockerfile');
  const node = read('../../../apps/platform-api/Dockerfile').match(
    /^FROM (node:\S+) AS build$/m,
  )[1];
  // The output does not depend on the CPU, so the stage runs natively when the image is built for another platform.
  assert.ok(dockerfile.includes(`FROM --platform=$BUILDPLATFORM ${node} AS brotli\n`));
  assert.match(dockerfile, /^FROM nginx:1\.27\.5-alpine$/m);
  assert.match(dockerfile, /^COPY --from=brotli \S+ \/usr\/share\/nginx\/brotli$/m);
});

test('edge: access log is path-only and never logs query strings or referrers', () => {
  const format = conf.match(/log_format edge_safe ([\s\S]*?);/)[1];
  assert.match(format, /\$uri\b/);
  assert.match(format, /\$status\b/);
  assert.match(format, /\$body_bytes_sent\b/);
  assert.match(format, /\$request_time\b/);
  assert.match(format, /\$http_x_correlation_id\b/);
  assert.match(format, /\$http_x_forwarded_for\b/);
  assert.match(conf, /access_log \S+ edge_safe;/);
  // Not just the format: nothing in the config may log these, whatever the directive.
  assert.doesNotMatch(conf, /\$request\b(?!_)/);
  assert.doesNotMatch(
    conf,
    /\$args\b|\$query_string\b|\$request_uri\b|\$http_referer\b|\$is_args\b/,
  );
  assert.doesNotMatch(conf, /access_log [^\n]*\b(main|combined)\b/);
  assert.match(conf, /error_log \S+ crit;/);
});

const DOCUMENT_HEADERS = [
  /add_header Content-Security-Policy \$document_csp always;/,
  /add_header X-Content-Type-Options "nosniff" always;/,
  /add_header Referrer-Policy "no-referrer" always;/,
  /add_header X-Frame-Options "SAMEORIGIN" always;/,
];

test('edge: document locations carry the backend Helmet policy, proxied ones add no headers', () => {
  const csp = conf.match(/set \$document_csp "([^"]+)";/)[1];
  for (const directive of [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: ${PUBLIC_ATTACHMENT_ORIGIN}",
    "font-src 'self' data:",
    "connect-src 'self' ${PUBLIC_ATTACHMENT_ORIGIN}",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
  ]) {
    assert.ok(csp.split('; ').includes(directive), directive);
  }
  const byHeader = Object.fromEntries(locations());
  for (const header of ['^~ /assets/', '^~ /__brotli/', '= /index.html', '/']) {
    for (const re of DOCUMENT_HEADERS) assert.match(byHeader[header], re, `${header} ${re}`);
  }
  for (const header of ['^~ /api/features/', '^~ /api/', '^~ /auth/']) {
    assert.doesNotMatch(
      byHeader[header],
      /add_header|proxy_hide_header|proxy_set_header Content-Security/,
      header,
    );
  }
  // Server-level add_header would leak into the proxied locations.
  const serverLevel = conf.replace(/^ {4}location[\s\S]*?^ {4}\}/gm, '');
  assert.doesNotMatch(serverLevel, /add_header/);
});

test('edge: nginx-generated redirects are relative', () => {
  assert.match(conf, /^\s*absolute_redirect off;/m);
  assert.match(conf, /^\s*port_in_redirect off;/m);
});

test('edge image: template renders only PUBLIC_ATTACHMENT_ORIGIN, compose passes it', () => {
  const dockerfile = readFileSync(
    fileURLToPath(new URL('../../../apps/platform-web/Dockerfile', import.meta.url)),
    'utf8',
  );
  assert.match(dockerfile, /edge\/nginx\.conf \/etc\/nginx\/templates\/default\.conf\.template/);
  assert.match(dockerfile, /NGINX_ENVSUBST_FILTER='\^PUBLIC_ATTACHMENT_ORIGIN\$'/);
  assert.match(dockerfile, /ENV PUBLIC_ATTACHMENT_ORIGIN="'self'"/);
  // The only ${...} placeholder in the template is the one envsubst fills.
  assert.deepEqual([...new Set(conf.match(/\$\{[^}]*\}/g))], ['${PUBLIC_ATTACHMENT_ORIGIN}']);
  const compose = readFileSync(
    fileURLToPath(new URL('../docker-compose.production.yml', import.meta.url)),
    'utf8',
  );
  const edge = compose.match(/^ {2}edge:\n([\s\S]*?)(?=^ {2}\S|^\S)/m)[1];
  assert.match(edge, /PUBLIC_ATTACHMENT_ORIGIN: \$\{PUBLIC_ATTACHMENT_ORIGIN:-'self'\}/);
});

test('edge: forwarded headers, body limit and timeouts', () => {
  assert.match(conf, /proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/);
  assert.match(conf, /proxy_set_header X-Forwarded-Proto \$http_x_forwarded_proto;/);
  assert.doesNotMatch(conf, /X-Forwarded-Proto \$scheme/);
  assert.match(conf, /proxy_set_header Host \$http_host;/);
  assert.doesNotMatch(conf, /proxy_set_header (Cookie|X-Correlation-Id)\b/);
  assert.match(conf, /client_max_body_size 26m;/);
  for (const name of ['proxy_read_timeout', 'proxy_send_timeout']) {
    const seconds = Number(conf.match(new RegExp(`${name} (\\d+)s;`))?.[1]);
    assert.ok(seconds >= 60, name);
  }
});
