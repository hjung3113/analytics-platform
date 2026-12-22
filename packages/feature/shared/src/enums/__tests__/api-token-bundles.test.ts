import { describe, expect, it } from 'vitest';
import { API_TOKEN_SCOPE_BUNDLES, visibleApiTokenScopeBundles } from '../api-token-bundles.js';
import { CAPABILITIES, CAPABILITY_META, isCapability, isTokenOnlyScope } from '../../core/enums/capabilities.js';

describe('API token scope bundles', () => {
  it('includes knowledge draft creation in the write preset', () => {
    expect(API_TOKEN_SCOPE_BUNDLES.find(bundle => bundle.id === 'write')?.capabilities).toContain('knowledge.draft.create');
  });
  it('hides a whole bundle until every capability is registered', () => {
    expect(visibleApiTokenScopeBundles().map(b => b.id)).toEqual(['read', 'write']);
    expect(visibleApiTokenScopeBundles(['knowledge.catalog.manage']).map(b => b.id)).not.toContain('write');
  });
  it('offers the token-only 검증 작업자 bundle for service tokens only', () => {
    expect(visibleApiTokenScopeBundles(CAPABILITIES, { service: true }).map(b => b.id)).toEqual(['read', 'write', 'validation-worker']);
    expect(visibleApiTokenScopeBundles(CAPABILITIES, { service: false }).map(b => b.id)).not.toContain('validation-worker');
    expect(visibleApiTokenScopeBundles(['knowledge.catalog.manage'], { service: true }).map(b => b.id)).toEqual(['validation-worker']);
  });
  it('never offers a session-only capability and pins the token-callable menu write rights', () => {
    expect(API_TOKEN_SCOPE_BUNDLES.find(b => b.id === 'write')?.capabilities).toEqual([
      'knowledge.catalog.manage', 'knowledge.catalog.import', 'improvement.manage', 'knowledge.draft.create',
    ]);
    for (const bundle of visibleApiTokenScopeBundles(CAPABILITIES, { service: true })) for (const capability of bundle.capabilities) {
      if (isTokenOnlyScope(capability)) continue;
      expect(isCapability(capability) && CAPABILITY_META[capability].sessionOnly !== true).toBe(true);
    }
  });
});
