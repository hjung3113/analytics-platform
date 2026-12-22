// @vitest-environment node

import { Buffer } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformWithEsbuild } from 'vite';
import { describe, expect, it } from 'vitest';

const UI_ALLOWLIST_SOURCE = new URL('../../../../../packages/sdk/ui/src/rich-content/allowlist-local.ts', import.meta.url);
const FEATURE_ALLOWLIST_SOURCE = new URL(
  '../../../../../packages/feature/shared/src/core/rich-content/allowlist.ts',
  import.meta.url,
);
const COMMENT_ALLOWLIST_SOURCE = new URL(
  '../../../../../packages/sdk/contracts/src/rich-content/comment-allowlist.ts',
  import.meta.url,
);
const UI_FIXTURES_SOURCE = new URL('../../../../../packages/sdk/ui/src/rich-content/fixtures-local.ts', import.meta.url);
const FEATURE_FIXTURES_SOURCE = new URL(
  '../../../../../packages/feature/shared/src/rich-content/fixtures.ts',
  import.meta.url,
);

interface AttributeSchema {
  kind: string;
  required: boolean;
  nullable?: boolean;
  maxLen?: number;
  min?: number;
  max?: number;
  values?: readonly string[];
  schemes?: ReadonlySet<string>;
}

type AttributeGroups = Readonly<Record<string, Readonly<Record<string, AttributeSchema>>>>;

interface SurfaceAllowlist {
  nodes: ReadonlySet<string>;
  leafNodes: ReadonlySet<string>;
  marks: ReadonlySet<string>;
  nodeAttrs: AttributeGroups;
  markAttrs: AttributeGroups;
  allowedLinkSchemes: ReadonlySet<string>;
  maxTextBytes: number;
  maxDepth: number;
  maxNodes: number;
  maxMarks: number;
}

interface UiAllowlistModule {
  UI_SURFACES: readonly string[];
  UI_ALLOWLISTS: Readonly<Record<string, SurfaceAllowlist>>;
  UI_RICH_CONTENT_EXTENSION_CAPABILITIES: readonly string[];
  UI_SURFACE_EXTENSION_CAPABILITIES: Readonly<Record<string, readonly string[]>>;
}

interface FeatureAllowlistModule {
  FEATURE_SURFACES: readonly string[];
  SHARED_ALLOWLISTS: Readonly<Record<string, SurfaceAllowlist>>;
  SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES: readonly string[];
  SHARED_SURFACE_EXTENSION_CAPABILITIES: Readonly<Record<string, readonly string[]>>;
}

interface UiFixturesModule {
  UI_RICH_CONTENT_ERROR_CODES: readonly string[];
  UI_VALID_RICH_CONTENT_FIXTURES: Readonly<Record<string, unknown>>;
  UI_INVALID_RICH_CONTENT_FIXTURES: Readonly<Record<string, unknown>>;
}

interface FeatureFixturesModule {
  RICH_CONTENT_ERROR_CODES: readonly string[];
  validDocs: Readonly<Record<string, unknown>>;
  invalidDocs: Readonly<Record<string, unknown>>;
}

interface CommentAllowlistModule {
  COMMENT_ALLOWLIST: SurfaceAllowlist;
  COMMENT_EXTENSION_CAPABILITIES: readonly string[];
}

// The original the UI copies: the feature surfaces plus the SDK comment surface.
interface ComposedAllowlist {
  SHARED_SURFACES: readonly string[];
  SHARED_ALLOWLISTS: Readonly<Record<string, SurfaceAllowlist>>;
  SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES: readonly string[];
  SHARED_SURFACE_EXTENSION_CAPABILITIES: Readonly<Record<string, readonly string[]>>;
}

interface ParitySources {
  uiAllowlist: UiAllowlistModule;
  featureAllowlist: ComposedAllowlist;
  uiFixtures: UiFixturesModule;
  featureFixtures: FeatureFixturesModule;
}

async function loadTypeScriptSource<T>(sourceUrl: URL, label: string): Promise<T> {
  const sourcePath = fileURLToPath(sourceUrl);
  if (!existsSync(sourcePath)) {
    throw new Error(
      `Required ${label} source is missing at ${sourcePath}. The packages/feature/shared directory must be present before running this parity test.`,
    );
  }

  const source = readFileSync(sourcePath, 'utf8');
  const { code } = await transformWithEsbuild(source, sourcePath, { loader: 'ts' });
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return await import(moduleUrl) as T;
}

async function loadParitySources(): Promise<ParitySources> {
  const [uiAllowlist, featureAllowlist, comment, uiFixtures, featureFixtures] = await Promise.all([
    loadTypeScriptSource<UiAllowlistModule>(UI_ALLOWLIST_SOURCE, '@ap/ui allowlist'),
    loadTypeScriptSource<FeatureAllowlistModule>(FEATURE_ALLOWLIST_SOURCE, 'feature allowlist'),
    loadTypeScriptSource<CommentAllowlistModule>(COMMENT_ALLOWLIST_SOURCE, 'comment allowlist'),
    loadTypeScriptSource<UiFixturesModule>(UI_FIXTURES_SOURCE, '@ap/ui fixtures'),
    loadTypeScriptSource<FeatureFixturesModule>(FEATURE_FIXTURES_SOURCE, 'feature fixtures'),
  ]);

  return {
    uiAllowlist,
    featureAllowlist: {
      SHARED_SURFACES: [...featureAllowlist.FEATURE_SURFACES, 'comment'],
      SHARED_ALLOWLISTS: { ...featureAllowlist.SHARED_ALLOWLISTS, comment: comment.COMMENT_ALLOWLIST },
      SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES: featureAllowlist.SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES,
      SHARED_SURFACE_EXTENSION_CAPABILITIES: {
        ...featureAllowlist.SHARED_SURFACE_EXTENSION_CAPABILITIES,
        comment: comment.COMMENT_EXTENSION_CAPABILITIES,
      },
    },
    uiFixtures,
    featureFixtures,
  };
}

let paritySourcesPromise: Promise<ParitySources> | undefined;

function getParitySources(): Promise<ParitySources> {
  paritySourcesPromise ??= loadParitySources();
  return paritySourcesPromise;
}

function normalizeAttributes(attributes: AttributeGroups): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(attributes)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([group, schemas]) => [
        group,
        Object.fromEntries(
          Object.entries(schemas)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([name, schema]) => [name, {
              ...schema,
              ...(schema.kind === 'url' ? { schemes: [...(schema.schemes ?? [])].sort() } : {}),
            }]),
        ),
      ]),
  );
}

function normalizeAllowlist(allowlist: SurfaceAllowlist | undefined): unknown {
  if (!allowlist) return undefined;

  return {
    nodes: [...allowlist.nodes].sort(),
    leafNodes: [...allowlist.leafNodes].sort(),
    marks: [...allowlist.marks].sort(),
    nodeAttrs: normalizeAttributes(allowlist.nodeAttrs),
    markAttrs: normalizeAttributes(allowlist.markAttrs),
    allowedLinkSchemes: [...allowlist.allowedLinkSchemes].sort(),
    maxTextBytes: allowlist.maxTextBytes,
    maxDepth: allowlist.maxDepth,
    maxNodes: allowlist.maxNodes,
    maxMarks: allowlist.maxMarks,
  };
}

describe('rich-content allowlist parity with the feature-screens source', () => {
  it('matches surface names, allowlist rules, and extension-capability tables', async () => {
    const { uiAllowlist, featureAllowlist } = await getParitySources();
    // Project every key each side actually exports (not only the original's surface list), so an extra surface
    // on either side shows up as a difference.
    const project = (
      allowlists: Readonly<Record<string, SurfaceAllowlist>>,
      capabilities: Readonly<Record<string, readonly string[]>>,
    ) => ({
      allowlistKeys: Object.keys(allowlists).sort(),
      capabilityKeys: Object.keys(capabilities).sort(),
      allowlists: Object.fromEntries(
        Object.entries(allowlists)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([surface, allowlist]) => [surface, normalizeAllowlist(allowlist)]),
      ),
      capabilities,
    });

    expect({
      surfaces: uiAllowlist.UI_SURFACES,
      extensionCapabilities: uiAllowlist.UI_RICH_CONTENT_EXTENSION_CAPABILITIES,
      ...project(uiAllowlist.UI_ALLOWLISTS, uiAllowlist.UI_SURFACE_EXTENSION_CAPABILITIES),
    }).toEqual({
      surfaces: featureAllowlist.SHARED_SURFACES,
      extensionCapabilities: featureAllowlist.SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES,
      ...project(featureAllowlist.SHARED_ALLOWLISTS, featureAllowlist.SHARED_SURFACE_EXTENSION_CAPABILITIES),
    });
  });

  // One `document` format (#3764): both sides carry the same membership, not only equal copies of each other.
  it.each(['ui', 'source'] as const)('%s side: internal surfaces carry the structural set, external ones tables and code blocks', async (side) => {
    const { uiAllowlist, featureAllowlist } = await getParitySources();
    const allowlists = side === 'ui' ? uiAllowlist.UI_ALLOWLISTS : featureAllowlist.SHARED_ALLOWLISTS;
    const capabilities = side === 'ui' ? uiAllowlist.UI_SURFACE_EXTENSION_CAPABILITIES : featureAllowlist.SHARED_SURFACE_EXTENSION_CAPABILITIES;
    const structuralNodes = ['heading', 'blockquote', 'horizontalRule', 'taskList', 'taskItem', 'table', 'tableRow', 'tableHeader', 'tableCell',
      'details', 'detailsSummary', 'detailsContent', 'tableOfContents'];
    const structuralMarks = ['underline', 'strike', 'highlight', 'textStyle'];
    const tableNodes = ['table', 'tableRow', 'tableHeader', 'tableCell'];

    for (const surface of ['comment', 'internal-comment', 'voc-description']) {
      const allowlist = allowlists[surface];
      expect(structuralNodes.filter((node) => !allowlist?.nodes.has(node)), `${surface} missing nodes`).toEqual([]);
      expect(structuralMarks.filter((mark) => !allowlist?.marks.has(mark)), `${surface} missing marks`).toEqual([]);
      expect(capabilities[surface], surface).toEqual(expect.arrayContaining(['heading', 'table', 'taskList', 'details', 'codeBlock']));
      expect(allowlist?.nodeAttrs.codeBlock?.language?.kind, surface).toBe('string');
    }
    for (const surface of ['public-update', 'reporter-reply']) {
      const allowlist = allowlists[surface];
      expect([...tableNodes, 'codeBlock'].filter((node) => !allowlist?.nodes.has(node)), `${surface} missing nodes`).toEqual([]);
      expect(allowlist?.nodes.has('mention'), surface).toBe(false);
      expect(capabilities[surface], surface).toEqual(expect.arrayContaining(['table', 'codeBlock']));
    }
    // Provider-dependent nodes stay with the surfaces whose write path validates them.
    expect(allowlists['comment']?.nodes.has('mention')).toBe(false);
    expect(allowlists['comment']?.nodes.has('attachmentRef')).toBe(false);
    expect(allowlists['comment']?.nodes.has('image')).toBe(false);
    expect(allowlists['internal-comment']?.nodes.has('mention')).toBe(true);
    expect(allowlists['internal-comment']?.nodes.has('attachmentRef')).toBe(true);
  });

  it('matches the feature-screens valid and invalid fixture corpus and error codes', async () => {
    const { uiFixtures, featureFixtures } = await getParitySources();

    expect({
      errorCodes: uiFixtures.UI_RICH_CONTENT_ERROR_CODES,
      validFixtures: uiFixtures.UI_VALID_RICH_CONTENT_FIXTURES,
      invalidFixtures: uiFixtures.UI_INVALID_RICH_CONTENT_FIXTURES,
    }).toEqual({
      errorCodes: featureFixtures.RICH_CONTENT_ERROR_CODES,
      validFixtures: featureFixtures.validDocs,
      invalidFixtures: featureFixtures.invalidDocs,
    });
  });
});
