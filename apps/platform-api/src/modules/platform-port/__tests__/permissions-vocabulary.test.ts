import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
  CAPABILITIES,
  CAPABILITY_META,
  DECLARED_CAPABILITY_PREFIX,
  NOT_FOR_USER_ROLE,
  TOKEN_ONLY_SCOPES,
  TOKEN_SCOPE_CAPABILITIES,
} from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';
import { eqvContribution } from '../../eqv/index.js';
import { improvementItemsContribution } from '../../improvement-items/item-endpoints.js';
import { logDatasetsContribution } from '../../log-datasets/index.js';
import { investigationContribution } from '../../log-explorer/index.js';
import { logKnowledgeContribution } from '../../log-knowledge/catalog-endpoints.js';
import { logLifecycleContribution } from '../../log-lifecycle/index.js';
import { loadDeclarationBundle } from '../../menu-dispatch/declarations-file.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import type { MenuDispatchContribution } from '../../menu-dispatch/types.js';
import { PLATFORM_PERMISSION_TABLE, createPlatformPermissionResolver } from '../permissions.js';
import { platformVocab } from './platform-vocab.js';

// platform ADR-0068 "one vocabulary": the kernel's own permissions (@ap/contracts/vocab.json `kernelPermissions`)
// and this module's table must not drift. The menu permissions of the business modules are not kernel ones: each module
// declares them in its contribution (#1667), and this file asserts what the shipped modules declare.
const kernelPermissions = (): string[] => platformVocab().kernelPermissions;

// Contribution factories only build declarations; none touches its deps until a request runs.
const stubDeps = { db: {}, checkService: {} } as never;
const shippedContributions = (): MenuDispatchContribution[] => [
  logKnowledgeContribution(stubDeps),
  improvementItemsContribution(stubDeps),
  logLifecycleContribution(stubDeps),
  investigationContribution(stubDeps),
  eqvContribution(stubDeps),
  logDatasetsContribution(stubDeps),
];
const declared = () => createMenuDispatchRegistry(shippedContributions()).permissions;

describe('platform permission table vs @ap/contracts KERNEL_PERMISSIONS', () => {
  it('lists every kernel permission exactly once and nothing else', () => {
    const vocabulary = kernelPermissions();
    expect(vocabulary.length).toBeGreaterThan(0);
    const tabled = PLATFORM_PERMISSION_TABLE.map((entry) => entry.permission as string);
    expect([...tabled].sort()).toEqual([...vocabulary].sort());
    for (const permission of vocabulary) {
      expect(
        tabled.filter((p) => p === permission),
        permission,
      ).toHaveLength(1);
    }
  });

  it('names the feature permission features:access and keeps no feedbackops:access fallback', () => {
    const tabled = PLATFORM_PERMISSION_TABLE.map((entry) => entry.permission as string);
    expect(tabled).toContain('features:access');
    expect(tabled).not.toContain('feedbackops:access');
    expect(kernelPermissions()).not.toContain('feedbackops:access');
  });
});

describe('menu permissions the modules declare (#1667)', () => {
  it.each([
    ['knowledge:catalog-manage', 'knowledge.catalog.manage'],
    ['knowledge:item-publish', 'knowledge.item.publish'],
    ['knowledge:spec-publish', 'knowledge.spec.publish'],
    ['improvement:manage', 'improvement.manage'],
    ['lifecycle:project-manage', 'lifecycle.project.manage'],
    ['lifecycle:round-manage', 'lifecycle.round.manage'],
    ['lifecycle:issue-contribute', 'lifecycle.issue.contribute'],
    ['lifecycle:issue-link', 'lifecycle.issue.link'],
    ['lifecycle:issue-triage', 'lifecycle.issue.triage'],
    ['lifecycle:gate-decide', 'lifecycle.gate.decide'],
    ['lifecycle:item-decide', 'lifecycle.item.decide'],
    ['lifecycle:followup-request', 'lifecycle.followup.request'],
    ['knowledge:draft-create', 'knowledge.draft.create'],
    ['explorer:investigate', 'explorer.investigate'],
    ['explorer:handoff', 'explorer.handoff'],
    ['dataset:manage', 'dataset.manage'],
    ['dataset:baseline-approve', 'dataset.baseline.approve'],
    ['dataset:suite-run', 'dataset.suite.run'],
    ['knowledge:access-manage', 'knowledge.access.manage'],
    ['eqv:view', 'eqv.view'],
    ['eqv-studio:view', 'eqv.view'],
    ['eqv-studio:layout-edit', 'eqv.layout.edit'],
    ['eqv-studio:layout-publish', 'eqv.layout.publish'],
    ['eqv-studio:rules-edit', 'eqv.rules.edit'],
    ['eqv-studio:dictionary-global-edit', 'eqv.dictionary.global_edit'],
    ['eqv-studio:mapping-publish', 'eqv.mapping.publish'],
    ['eqv-studio:window-import', 'eqv.window.import'],
  ] as const)('declares %s once, with the capability %s', (permission, capability) => {
    expect(declared().filter((d) => d.permission === permission)).toEqual([{ permission, capability }]);
    expect(kernelPermissions()).not.toContain(permission);
  });

  it('declares exactly the 27 menu permissions and none twice', () => {
    expect(declared()).toHaveLength(27);
  });

  it('lists the kernel permissions first, then the declared ones in registration order', () => {
    expect(createPlatformPermissionResolver(declared()).order()).toEqual([
      ...PLATFORM_PERMISSION_TABLE.map((e) => e.permission),
      ...declared().map((d) => d.permission),
    ]);
  });

  it('refuses a permission declared twice and a declaration that shadows a kernel permission', () => {
    const twice = { permissions: [{ permission: 'x:y', capability: 'eqv.view' }] } as const;
    expect(() => createMenuDispatchRegistry([twice, twice])).toThrow(/permission x:y: registered twice/);
    expect(() =>
      createMenuDispatchRegistry([{ permissions: [{ permission: 'platform:view', capability: 'eqv.view' }] }]),
    ).toThrow(/platform:view: is a kernel permission/);
  });
});

describe('declaration bundle vocabulary (ADR-0146, the deployment config the loader reads)', () => {
  // The fixture is synthetic (ADR-0146 decision 6): it exercises the vocabulary rule, not a real in-house menu.
  const bundle = () =>
    loadDeclarationBundle(new URL('../../menu-dispatch/__tests__/fixtures/declaration-bundle.json', import.meta.url).pathname);

  it('declares no permission that shadows a kernel permission', async () => {
    const vocabulary = kernelPermissions();
    const declaredInBundle = (await bundle()).permissions.map((row) => row.permission);
    expect(declaredInBundle.length).toBeGreaterThan(0);
    for (const permission of declaredInBundle) expect(vocabulary, permission).not.toContain(permission);
  });

  // ADR-0157 decision 1: a platform capability or one the bundle itself declares, and a declared one only under the
  // reserved prefix. The loader refuses anything else; this pins the fixture against both vocabularies.
  it('names only platform capabilities or capabilities the bundle declares', async () => {
    const loaded = await bundle();
    const declared = new Set((loaded.capabilities ?? []).map((row) => row.id));
    for (const id of declared) expect(id.startsWith(DECLARED_CAPABILITY_PREFIX), id).toBe(true);
    for (const row of loaded.permissions) {
      expect((CAPABILITIES as readonly string[]).includes(row.capability) || declared.has(row.capability), row.capability).toBe(true);
    }
  });
});

interface FullPermissionsFixture {
  capabilities: Array<{ id: string; meta: Record<string, unknown>; excludesUserRole: boolean }>;
  tokenScopeCapabilities: string[];
  tokenOnlyScopes: string[];
  kernelPermissions: Array<{ permission: string; rule: string }>;
}

const fullPermissionsFixture = (): FullPermissionsFixture =>
  JSON.parse(readFileSync(new URL('./fixtures/full-permissions.json', import.meta.url), 'utf8')) as FullPermissionsFixture;

const permissionItemLabel = (item: unknown): string => {
  if (typeof item === 'string') return ` id=${item}`;
  if (item && typeof item === 'object') {
    const rec = item as Record<string, unknown>;
    if (typeof rec.id === 'string') return ` id=${rec.id}`;
    if (typeof rec.permission === 'string') return ` permission=${rec.permission}`;
  }
  return '';
};

const expectOrderedStrictEqual = (section: string, actual: readonly unknown[], expected: readonly unknown[]): void => {
  const minLen = Math.min(actual.length, expected.length);
  for (let i = 0; i < minLen; i++) {
    if (!isDeepStrictEqual(actual[i], expected[i])) {
      const label = permissionItemLabel(expected[i]) || permissionItemLabel(actual[i]);
      expect(actual[i], `permissions-vocabulary [${section}] first mismatch at index ${i}${label}`).toStrictEqual(expected[i]);
    }
  }
  if (actual.length !== expected.length) {
    const extra = actual.length > expected.length ? actual[expected.length] : expected[actual.length];
    const label = permissionItemLabel(extra);
    expect(actual.length, `permissions-vocabulary [${section}] length mismatch at index ${minLen}${label}`).toBe(expected.length);
  }
};

describe('permissions vocabulary parity inventory (P)', () => {
  it('P: matches the ordered capability, token scope and kernel permission data', () => {
    const fixture = fullPermissionsFixture();
    const capabilities = CAPABILITIES.map((id) => ({
      id,
      meta: CAPABILITY_META[id],
      excludesUserRole: NOT_FOR_USER_ROLE.has(id),
    }));
    expectOrderedStrictEqual('capabilities', capabilities, fixture.capabilities);
    expectOrderedStrictEqual('tokenScopeCapabilities', TOKEN_SCOPE_CAPABILITIES, fixture.tokenScopeCapabilities);
    expectOrderedStrictEqual('tokenOnlyScopes', TOKEN_ONLY_SCOPES, fixture.tokenOnlyScopes);
    expectOrderedStrictEqual('kernelPermissions', PLATFORM_PERMISSION_TABLE, fixture.kernelPermissions);
  });
});
