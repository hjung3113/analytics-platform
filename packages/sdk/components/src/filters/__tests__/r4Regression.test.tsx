import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageConditionCategory } from '@ap/contracts';
import { I18nProvider, type PageConditionValue, type PageConditionValues } from '@ap/kernel';
import { FacetedSetDialog } from '../FacetedSetDialog';
import { rulePicks, sameFacetedRule, type FacetedSetValue } from '../facetedSet';
import { PageConditionCategories } from '../PageConditionCategories';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('review round 4 filter regressions', () => {
  it('C8: preserves own undefined values in PageConditionCategories for absent: all', () => {
    const category: PageConditionCategory = {
      id: 'many',
      label: { ko: '대상', en: 'Target' },
      kind: {
        type: 'multi',
        key: 'many',
        absent: 'all',
        options: { static: [{ value: 'a', label: { ko: 'Alpha', en: 'Alpha' } }] },
      },
    };
    const values: PageConditionValues = {};
    Object.defineProperty(values, 'many', { value: undefined, enumerable: true });
    render(
      <I18nProvider>
        <PageConditionCategories
          declaration={{ categories: [category] }}
          values={values}
          inputsKey="s:1"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
  });

  it('C8: preserves own keys present before getters run when an earlier getter deletes a later key', async () => {
    const category: PageConditionCategory = {
      id: 'checks',
      label: { ko: '묶음', en: 'Checks' },
      kind: {
        type: 'groupedChecks',
        source: 'choices',
        absent: 'all',
        lists: [
          { id: 'module', key: 'modules', label: { ko: 'Module', en: 'Module' } },
          { id: 'motion', key: 'motions', label: { ko: 'Motion', en: 'Motion' } },
        ],
      },
    };
    const loadOptions = vi.fn().mockResolvedValue({
      groups: [{
        id: 'g1',
        label: { ko: 'G1', en: 'G1' },
        lists: {
          module: [{ value: 'a', label: { ko: 'Alpha', en: 'Alpha' } }],
          motion: [{ value: 'b', label: { ko: 'Beta', en: 'Beta' } }],
        },
      }],
    });
    const { rerender } = render(
      <I18nProvider>
        <PageConditionCategories
          declaration={{ categories: [category] }}
          values={{ modules: ['a'], motions: ['b'] }}
          loadOptions={loadOptions}
          inputsKey="s:1"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByRole('checkbox', { name: 'Beta' })).toBeChecked();

    const deletingValues: Record<string, PageConditionValue> = {};
    Object.defineProperty(deletingValues, 'modules', {
      get() {
        delete deletingValues.motions;
        return ['a'];
      },
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(deletingValues, 'motions', {
      value: ['b'],
      enumerable: true,
      configurable: true,
      writable: true,
    });
    rerender(
      <I18nProvider>
        <PageConditionCategories
          declaration={{ categories: [category] }}
          values={deletingValues}
          loadOptions={loadOptions}
          inputsKey="s:1"
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('checkbox', { name: 'Beta' })).not.toBeChecked();
  });

  it('C9: FacetedSetDialog throws TypeError when raw value.rule has own undefined picks', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const rule: FacetedSetValue['rule'] = {};
    Object.defineProperty(rule, 'color', { value: undefined, enumerable: true });
    expect(() => render(
      <I18nProvider>
        <FacetedSetDialog
          open
          onOpenChange={vi.fn()}
          title="Choose"
          facets={[{ id: 'color', label: 'Color' }]}
          items={[{ id: '1', facets: { color: 'red' } }]}
          value={{ rule, fixed: null }}
          onApply={vi.fn()}
        />
      </I18nProvider>,
    )).toThrow(TypeError);
  });

  it('C9: rulePicks ignores inherited properties and returns own undefined; sameFacetedRule throws on own undefined', () => {
    let getterCalled = false;
    const proto = {};
    Object.defineProperty(proto, 'color', {
      get() {
        getterCalled = true;
        return ['red'];
      },
      enumerable: true,
    });
    const inherited: FacetedSetValue['rule'] = {};
    Object.setPrototypeOf(inherited, proto);
    expect(rulePicks(inherited, 'color')).toEqual([]);
    expect(getterCalled).toBe(false);

    const ownUndefined: FacetedSetValue['rule'] = {};
    Object.defineProperty(ownUndefined, 'color', { value: undefined, enumerable: true });
    expect(rulePicks(ownUndefined, 'color')).toBeUndefined();
    expect(() => sameFacetedRule(ownUndefined, { color: ['red'] })).toThrow(TypeError);
  });

  it('C9: sameFacetedRule re-reads left[facet] between length and every checks', () => {
    let reads = 0;
    const left: FacetedSetValue['rule'] = {};
    Object.defineProperty(left, 'color', {
      get() {
        reads += 1;
        return reads === 1 ? ['red'] : ['blue'];
      },
      enumerable: true,
    });
    expect(sameFacetedRule(left, { color: ['red'] })).toBe(false);
    expect(reads).toBe(2);
  });

  it('C9: FacetedSetDialog expands a facet whose raw rule entry has truthy negative length', () => {
    const rule: FacetedSetValue['rule'] = {};
    Object.defineProperty(rule, 'color', {
      value: {
        length: -1,
        *[Symbol.iterator]() {},
      },
      enumerable: true,
    });
    render(
      <I18nProvider>
        <FacetedSetDialog
          open
          onOpenChange={vi.fn()}
          title="Choose"
          facets={[{ id: 'color', label: 'Color' }]}
          items={[{ id: '1', facets: { color: 'red' } }]}
          value={{ rule, fixed: null }}
          onApply={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('button', { name: /Color/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('C9: FacetedSetDialog passes undefined first pick to valueLabel for sparse picks without throwing', () => {
    const valueLabel = vi.fn((_facet: string, value: string) => String(value));
    render(
      <I18nProvider>
        <FacetedSetDialog
          open
          onOpenChange={vi.fn()}
          title="Choose"
          facets={[{ id: 'color', label: 'Color', values: ['red'] }]}
          items={[{ id: '1', facets: { color: 'red' } }]}
          value={{ rule: { color: new Array<string>(1) }, fixed: null }}
          valueLabel={valueLabel}
          onApply={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(valueLabel).toHaveBeenCalledWith('color', undefined);
  });
});
