// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createPageNavigation } from '../pageNavigation';

describe('detail focus claim (#356)', () => {
  it('does not claim on first load when focus= is already present', () => {
    expect(createPageNavigation('/equipment?v=1&focus=EQ1').claimsDetailFocus()).toBe(false);
    expect(createPageNavigation('/equipment?v=1&focus=').claimsDetailFocus()).toBe(false);
    expect(createPageNavigation('/equipment?v=1').claimsDetailFocus()).toBe(true);
  });

  it('lets a page or return arrival with focus= keep the title', () => {
    const navigation = createPageNavigation('/?v=1');
    navigation.advance('/equipment?v=1&focus=EQ1', 'page');
    expect(navigation.claimsDetailFocus()).toBe(false);
    navigation.requestReturn('/equipment?v=1&focus=EQ1');
    expect(navigation.claimsDetailFocus()).toBe(false);
  });

  it('claims when the same screen or history creates focus=, and not when a filter keeps it', () => {
    const navigation = createPageNavigation('/equipment?v=1');
    navigation.advance('/equipment?v=1&focus=EQ1');
    expect(navigation.claimsDetailFocus()).toBe(true);
    navigation.advance('/equipment?v=1&focus=EQ1&note=1');
    expect(navigation.claimsDetailFocus()).toBe(true);
    navigation.advance('/equipment?v=1');
    expect(navigation.claimsDetailFocus()).toBe(true);
    navigation.advance('/equipment?v=1&focus=EQ1', 'page');
    expect(navigation.claimsDetailFocus()).toBe(false);
    navigation.advance('/equipment?v=1&focus=EQ1&note=1');
    expect(navigation.claimsDetailFocus()).toBe(false);
    navigation.advance('/equipment?v=1&focus=EQ1&drillRoom=A', 'drill');
    expect(navigation.claimsDetailFocus()).toBe(true);
  });

  it('keeps an arrival claim across a same-path materialize', () => {
    const navigation = createPageNavigation('/equipment?v=1');
    navigation.advance('/equipment?v=1&focus=EQ1', 'page');
    navigation.materialize('/equipment?v=1&focus=EQ1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
    expect(navigation.claimsDetailFocus()).toBe(false);
    navigation.advance('/equipment?v=1&focus=EQ1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&note=1');
    expect(navigation.claimsDetailFocus()).toBe(false);
  });

  it('does not let a mismatched return overwrite the claim', () => {
    const navigation = createPageNavigation('/detail?v=1');
    navigation.advance('/equipment?v=1', 'page');
    expect(navigation.claimsDetailFocus()).toBe(true);
    navigation.requestReturn('/elsewhere?v=1&focus=EQ1');
    expect(navigation.claimsDetailFocus()).toBe(true);
    expect(navigation.consume('/equipment')).toBeNull();
  });

  // What the provider does on a cross-menu Back/Forward (popstate): pathname changed, so it advances
  // with a `page` request (06 §26) and the carried `focus=` must not claim the detail panel.
  it('treats a cross-menu history step as a page arrival, not a same-screen open', () => {
    const navigation = createPageNavigation('/equipment/EQ1?v=1');
    navigation.advance('/equipment?v=1&focus=EQ1', 'page');
    expect(navigation.claimsDetailFocus()).toBe(false);
    expect(navigation.consume('/equipment')).toBe('page');
  });

  it('keeps the same-screen history claim with no pending request', () => {
    const navigation = createPageNavigation('/equipment?v=1');
    navigation.advance('/equipment?v=1&focus=EQ1');
    expect(navigation.claimsDetailFocus()).toBe(true);
    expect(navigation.consume('/equipment')).toBeNull();
  });
});

describe('return focus through a legacy-form returnTo (ADR-0093)', () => {
  const canonicalHref = (href: string) => href.replace(/^\/source(?=[?]|$)/, '/mars/source');

  it('gives the shown page focus on request, once, and tells the screens that wait for it', () => {
    const navigation = createPageNavigation('/equipment?v=1&focus=EQ1');
    const told = vi.fn();
    navigation.subscribe(told);
    navigation.requestPage();
    expect([told.mock.calls.length, navigation.consume('/equipment'), navigation.consume('/equipment')]).toEqual([1, 'page', null]);
  });

  it('requests the return focus when the legacy href names the current canonical address', () => {
    const navigation = createPageNavigation('/mars/source?v=1', undefined, canonicalHref);
    navigation.requestReturn('/source?v=1');
    expect(navigation.consume('/mars/source')).toBe('return');
  });

  it('still ignores a href that is another page, legacy or canonical', () => {
    const navigation = createPageNavigation('/mars/source?v=1', undefined, canonicalHref);
    navigation.requestReturn('/other?v=1');
    expect(navigation.consume('/mars/source')).toBeNull();
  });

  it('a redirect keeps a pending request and moves it to the canonical path', () => {
    const navigation = createPageNavigation('/source?v=1', undefined, canonicalHref);
    navigation.advance('/source?v=1&x=1', 'page');
    navigation.redirect('/mars/source?v=1&x=1');
    expect(navigation.consume('/mars/source')).toBe('page');
  });
});

describe('blocked main-screen arrival (#1893)', () => {
  it.each(['page', 'return', 'drill'] as const)('keeps only page arrival when content is blocked (%s)', focus => {
    const navigation = createPageNavigation('/home?v=1');
    navigation.subscribe(() => {});
    navigation.advance('/locked?v=1', focus);
    navigation.cancel(true);
    expect(navigation.consume('/locked')).toBe(focus === 'page' ? 'page' : null);
  });

  it('keeps a gated page arrival until the dialog releases it, while default cancel still drops it', () => {
    let blocked = true;
    const navigation = createPageNavigation('/home?v=1', () => blocked);
    navigation.subscribe(() => {});
    navigation.advance('/locked?v=1', 'page');
    navigation.cancel(true);
    expect(navigation.consume('/locked')).toBeNull();
    blocked = false;
    expect(navigation.consume('/locked')).toBe('page');
    navigation.advance('/other?v=1', 'page');
    navigation.cancel();
    expect(navigation.consume('/other')).toBeNull();
  });

  it('cancels page arrival when no screen subscribes to consume it, including after unmount', () => {
    const navigation = createPageNavigation('/home?v=1');
    navigation.advance('/locked?v=1', 'page');
    navigation.cancel(true);
    expect(navigation.consume('/locked')).toBeNull();
    const unsubscribe = navigation.subscribe(() => {});
    unsubscribe();
    navigation.advance('/locked?v=1', 'page');
    navigation.cancel(true);
    expect(navigation.consume('/locked')).toBeNull();
  });

  it('expires a kept page arrival when its subscriber leaves before the gate opens (#1893)', () => {
    let blocked = true;
    const navigation = createPageNavigation('/home?v=1', () => blocked);
    const unsubscribe = navigation.subscribe(() => {});
    navigation.advance('/locked?v=1', 'page');
    navigation.cancel(true);
    unsubscribe();
    blocked = false;
    expect(navigation.consume('/locked')).toBeNull();
  });

  it.each([
    ['a StrictMode effect re-run', '/locked?v=1'],
    ['a same-screen URL rewrite', '/locked?v=1&from=2026-09-25T09:00:00'],
  ])('keeps a kept page arrival when its owner subscribes again after %s (#1893)', (_case, rewritten) => {
    let blocked = true;
    const navigation = createPageNavigation('/home?v=1', () => blocked);
    const owner = Symbol('blocked screen');
    const unsubscribe = navigation.subscribe(() => {}, owner);
    navigation.advance('/locked?v=1', 'page');
    navigation.cancel(true);
    navigation.materialize(rewritten);
    unsubscribe();
    expect(navigation.consume('/locked')).toBeNull();
    navigation.subscribe(() => {}, owner);
    navigation.cancel(true);
    blocked = false;
    expect(navigation.consume('/locked')).toBe('page');
  });

  it('expires a kept page arrival when a different screen subscribes in its place (#1893)', () => {
    let blocked = true;
    const navigation = createPageNavigation('/home?v=1', () => blocked);
    const unsubscribe = navigation.subscribe(() => {}, Symbol('blocked screen'));
    navigation.advance('/locked?v=1', 'page');
    navigation.cancel(true);
    unsubscribe();
    navigation.subscribe(() => {}, Symbol('ordinary screen'));
    navigation.subscribe(() => {});
    blocked = false;
    expect(navigation.consume('/locked')).toBeNull();
  });
});
