import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageConditionCategory } from '@ap/contracts';
import { I18nProvider, type PageConditionValues } from '@ap/kernel';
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
    const inherited = Object.create(proto) as FacetedSetValue['rule'];
    expect(rulePicks(inherited, 'color')).toEqual([]);
    expect(getterCalled).toBe(false);

    const ownUndefined: FacetedSetValue['rule'] = {};
    Object.defineProperty(ownUndefined, 'color', { value: undefined, enumerable: true });
    expect(rulePicks(ownUndefined, 'color')).toBeUndefined();
    expect(() => sameFacetedRule(ownUndefined, { color: ['red'] })).toThrow(TypeError);
  });
});
