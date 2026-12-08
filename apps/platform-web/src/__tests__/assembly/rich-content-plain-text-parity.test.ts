// @vitest-environment node
//
// The UI keeps its own `richContentPlainText` at the package boundary. Its
// composer counter and the server's length rule
// must count the same text (#3763). This loads both source copies, as the
// allowlist parity test next to it does, runs both over the shared fixtures, and
// holds the two executable bodies identical so a change outside the fixtures
// cannot land in one copy only.

import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformWithEsbuild } from 'vite';
import { describe, expect, it } from 'vitest';

const RICH_CONTENT_ROOT = '../../../../../packages/';
const UI_PLAIN_TEXT_SOURCE = new URL(`${RICH_CONTENT_ROOT}sdk/ui/src/rich-content/plain-text.ts`, import.meta.url);
const CONTRACT_PLAIN_TEXT_SOURCE = new URL(`${RICH_CONTENT_ROOT}sdk/contracts/src/rich-content/plain-text.ts`, import.meta.url);
const UI_COMMENT_LIMIT_SOURCE = new URL(`${RICH_CONTENT_ROOT}sdk/ui/src/rich-content/comment-limit.ts`, import.meta.url);
const CONTRACT_COMMENT_LIMIT_SOURCE = new URL(`${RICH_CONTENT_ROOT}sdk/contracts/src/rich-content/comment-limit.ts`, import.meta.url);
const UI_FIXTURES_SOURCE = new URL(`${RICH_CONTENT_ROOT}sdk/ui/src/rich-content/fixtures-local.ts`, import.meta.url);
const FEATURE_FIXTURES_SOURCE = new URL(`${RICH_CONTENT_ROOT}feature/shared/src/rich-content/fixtures.ts`, import.meta.url);

interface PlainTextFixture {
  doc: unknown;
  text: string;
}

type DerivePlainText = (doc: never) => string;

interface UiFixturesModule {
  UI_RICH_CONTENT_PLAIN_TEXT_FIXTURES: readonly PlainTextFixture[];
}

interface FeatureFixturesModule {
  PLAIN_TEXT_FIXTURES: readonly PlainTextFixture[];
}

async function transformTypeScriptSource(sourceUrl: URL): Promise<string> {
  const sourcePath = fileURLToPath(sourceUrl);
  const source = readFileSync(sourcePath, 'utf8');
  const { code } = await transformWithEsbuild(source, sourcePath, { loader: 'ts' });
  return code;
}

async function loadTypeScriptSource<T>(sourceUrl: URL): Promise<T> {
  const code = await transformTypeScriptSource(sourceUrl);
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return await import(moduleUrl) as T;
}

describe('richContentPlainText parity between @ap/ui and @ap/contracts', () => {
  it('gives the same text on both sides for every shared fixture', async () => {
    const [uiDerive, featureDerive] = await Promise.all([
      loadTypeScriptSource<{ richContentPlainText: DerivePlainText }>(UI_PLAIN_TEXT_SOURCE),
      loadTypeScriptSource<{ richContentPlainText: DerivePlainText }>(CONTRACT_PLAIN_TEXT_SOURCE),
    ]);
    const { PLAIN_TEXT_FIXTURES } = await loadTypeScriptSource<FeatureFixturesModule>(FEATURE_FIXTURES_SOURCE);
    expect(PLAIN_TEXT_FIXTURES.length).toBeGreaterThan(0);

    for (const [index, { doc, text }] of PLAIN_TEXT_FIXTURES.entries()) {
      expect(featureDerive.richContentPlainText(doc as never), `contracts fixture ${index}`).toBe(text);
      expect(uiDerive.richContentPlainText(doc as never), `@ap/ui fixture ${index}`).toBe(text);
    }
  });

  it('copies the plain-text fixture list into @ap/ui', async () => {
    const [uiFixtures, featureFixtures] = await Promise.all([
      loadTypeScriptSource<UiFixturesModule>(UI_FIXTURES_SOURCE),
      loadTypeScriptSource<FeatureFixturesModule>(FEATURE_FIXTURES_SOURCE),
    ]);
    expect(uiFixtures.UI_RICH_CONTENT_PLAIN_TEXT_FIXTURES).toEqual(featureFixtures.PLAIN_TEXT_FIXTURES);
  });

  it('keeps the executable code of both copies identical', async () => {
    const [uiCode, featureCode] = await Promise.all([
      transformTypeScriptSource(UI_PLAIN_TEXT_SOURCE),
      transformTypeScriptSource(CONTRACT_PLAIN_TEXT_SOURCE),
    ]);
    expect(uiCode).toBe(featureCode);
  });

  it('keeps one comment length limit in both copies (#3808)', async () => {
    const [uiCode, contractCode] = await Promise.all([
      transformTypeScriptSource(UI_COMMENT_LIMIT_SOURCE),
      transformTypeScriptSource(CONTRACT_COMMENT_LIMIT_SOURCE),
    ]);
    expect(uiCode).toBe(contractCode);
    const { COMMENT_BODY_MAX } = await loadTypeScriptSource<{ COMMENT_BODY_MAX: number }>(UI_COMMENT_LIMIT_SOURCE);
    expect(COMMENT_BODY_MAX).toBe(4000);
  });
});
