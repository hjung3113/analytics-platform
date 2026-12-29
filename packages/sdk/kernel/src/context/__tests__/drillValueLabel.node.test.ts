import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrillLevel, Pair } from '@ap/contracts';
import { drillPlace, drillValueLabel } from '../drillValueLabel';

const level = (key: string, valueLabel: DrillLevel['valueLabel']): DrillLevel => ({ key, label: { ko: key, en: key }, valueLabel });

describe('drillValueLabel development warning (#2714)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('warns once per level and value when valueLabel returns an empty string, and shows the raw value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const empty = level('drillEmpty', () => '');
    expect(drillValueLabel(empty, 'A', 'ko')).toEqual({ valueLabel: 'A' });
    expect(drillValueLabel(empty, 'A', 'en')).toEqual({ valueLabel: 'A' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('"drillEmpty"');
    expect(warn.mock.calls[0]?.[0]).toContain('"A"');
    drillValueLabel(empty, 'B', 'ko');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('warns once when valueLabel throws, and shows the raw value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const throws = level('drillThrows', () => {
      throw new Error('bad');
    });
    expect(drillValueLabel(throws, 'X', 'ko')).toEqual({ valueLabel: 'X' });
    expect(drillValueLabel(throws, 'X', 'ko')).toEqual({ valueLabel: 'X' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('threw');
  });

  it('does not warn for a valid label', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(drillValueLabel(level('drillOk', v => `L ${v}`), 'A', 'ko')).toEqual({ valueLabel: 'L A' });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    // Only NODE_ENV: a production build replaces it statically; `import.meta.env.PROD` passed as a value is not (#2951).
    ['NODE_ENV', 'production'],
  ] as const)('stays silent in production (%s)', (name, value) => {
    vi.stubEnv(name, value as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(drillValueLabel(level(`drillProd${name}`, () => ''), 'A', 'ko')).toEqual({ valueLabel: 'A' });
    expect(drillValueLabel(level(`drillProdThrow${name}`, () => { throw new Error('x'); }), 'A', 'ko')).toEqual({ valueLabel: 'A' });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the place a page shows (#4748)', () => {
  const drill: Parameters<typeof drillPlace>[0] = {
    levels: [level('type', undefined), { ...level('module', value => `${value}호`), basisKey: 'basis', bases: [{ id: 'day', label: lang => ({ ko: '일별', en: 'By day' })[lang] }, { id: 'bad', label: () => { throw new Error('bad'); } }] }],
    viewKeys: ['view'],
    viewLabel: (page, lang) => { const view = page.find(([key]) => key === 'view')?.[1]; if (view === 'bad') throw new Error('bad'); if (view === 'blank') return ' '; return view && { ko: '원본', en: 'Source' }[lang]; },
  };
  it.each<[string, typeof drill | undefined, Pair[], string[] | null]>([
    ['the first step', drill, [], []],
    ['a step with an empty value', drill, [['type', '']], []],
    ['its steps, with the basis', drill, [['type', 'PM'], ['module', '1'], ['basis', 'day']], ['PM', '1호 · 일별']],
    ['a basis the menu does not know', drill, [['type', 'PM'], ['module', '1'], ['basis', 'old']], ['PM', '1호']],
    ['its view after the steps', drill, [['type', 'PM'], ['view', 'x']], ['PM', '원본']],
    ['the view of the first step', drill, [['view', 'x']], ['원본']],
    ['a view whose name throws', drill, [['type', 'PM'], ['view', 'bad']], ['PM']],
    ['a view whose name is blank', drill, [['type', 'PM'], ['view', 'blank']], ['PM']],
    ['a basis whose name throws', drill, [['type', 'PM'], ['module', '1'], ['basis', 'bad'], ['view', 'x']], ['PM', '1호', '원본']],
    ['a path with a gap', drill, [['module', '1']], null],
    ['a menu without steps', undefined, [['type', 'PM']], null],
  ])('tells %s', (_, of, page, place) => { expect(drillPlace(of, page, 'ko')).toEqual(place); });
});
