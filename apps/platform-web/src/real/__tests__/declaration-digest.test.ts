// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapHttpAdapter } from '@ap/http-adapter';
import { build, type Rollup } from 'vite';
import { afterEach, expect, it, vi } from 'vitest';
import { menuDeclarationSnapshot } from '../../../scripts/menu-declaration-snapshot';

afterEach(() => vi.unstubAllGlobals());

// The tag's name is written in two packages (`@ap/contracts/build` and `@ap/http-adapter`): this checks that they agree.
it('sends the digest the build wrote into the page (#4459)', { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'declaration-digest-'));
  let html = '';
  try {
    await writeFile(join(root, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
    const { output } = await build({ root, configFile: false, logLevel: 'silent', plugins: [menuDeclarationSnapshot()], build: { write: false } }) as Rollup.RollupOutput;
    const page = output.find(item => item.fileName === 'index.html');
    if (page?.type === 'asset') html = String(page.source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  const digest = /sha256:[0-9a-f]{64}/.exec(html)?.[0];
  expect(digest).toBeDefined();

  vi.stubGlobal('document', {
    querySelector: (selector: string) => {
      const name = /^meta\[name="([\w-]+)"\]$/.exec(selector)?.[1];
      const content = new RegExp(`<meta name="${name}" content="([^"]*)">`).exec(html)?.[1];
      return content === undefined ? null : { content };
    },
  });
  const sent: unknown[] = [];
  const booted = await bootstrapHttpAdapter({
    fetch: async (input, init) => {
      if (String(input).endsWith('/menu-query')) sent.push(new Headers(init?.headers).get('X-Platform-Declarations'));
      return Response.json({ session: { user: { id: 'u', name: 'U', title: { ko: 'U', en: 'U' }, permissions: [] }, scopes: [] }, publishedMetrics: [], defaultRangeTo: '2026-10-02T09:00:00', sessionVersion: 'v1', csrfToken: 't' });
    },
  });
  if (booted.kind !== 'ready') throw new Error(`bootstrap was ${booted.kind}`);
  await booted.adapter.menuQuery({ endpoint: 'e', context: {}, params: {} });
  expect(sent).toEqual([digest]);
});
