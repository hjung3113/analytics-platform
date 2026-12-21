import { expect, it } from 'vitest';
import { migrate } from '../migrate';

const group = (id: string) => ({ type: 'group', panels: [id], active: id });
const layout = { mode: 'fit', root: group('a') };
const canonical = { version: 2, preset: 'p', layout };

it.each([
  ['inherited version', { '': true, preset: 'p', layout }, { version: 2 }],
  ['hidden version', Object.defineProperty({ '': true, preset: 'p', layout }, 'version', { value: 2 }), null],
  ['inherited preset', { '': true, version: 2, layout }, { preset: 'p' }],
  ['inherited layout', { '': true, version: 2, preset: 'p' }, { layout }],
] as const)('materializes %s even when a blank key fills the enumerable key count', (_field, raw, prototype) => {
  const input = prototype ? Object.assign(Object.create(prototype), raw) : raw;
  const result = migrate(input);
  expect(Object.keys(result!)).toEqual(['version', 'preset', 'layout']);
  expect(migrate(JSON.parse(JSON.stringify(result)))).toEqual(canonical);
});

it.each(['x', 'y'] as const)('discards a box whose %s coordinate changes type while being validated', coordinate => {
  const box = { x: 20, y: 30, width: 200, height: 100 };
  const original = box[coordinate];
  let reads = 0;
  Object.defineProperty(box, coordinate, { get: () => reads++ === 1 ? String(original) : original });
  expect(migrate({ ...canonical, panels: { a: { place: { at: 'float', box } } } })).toEqual(canonical);
});

it('keeps the layout when an optional departures getter starts out absent', () => {
  let reads = 0;
  const memory = {
    marked: ['a'],
    get departures() { return reads++ === 0 ? undefined : []; },
  };
  expect(migrate({ ...canonical, memory })).toEqual({ ...canonical, memory: { marked: ['a'] } });
});
