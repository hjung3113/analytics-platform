/// <reference types="vite/client" />
// Each pair needs both ko and en keys with string values. A single blank value after trimming
// indicates a missing translation. Two blank values are allowed for deliberate no-text messages.
import { expect, it } from 'vitest';
import { isRecord } from '@ap/contracts';
import { registry } from '../../menus';

const messages = import.meta.glob<Record<string, unknown>>([
  '../../../../../menus/*/*/src/**/messages.ts',
  '../../../../../menus/*/*/src/**/*-messages.ts',
  '../../../../../menus/*/*/src/**/copy.ts',
  '../../../../../platform/*/src/**/messages.ts',
  '../../../../../platform/*/src/**/*-messages.ts',
  '../../../../../platform/*/src/**/copy.ts',
  '!**/__tests__/**',
], { eager: true });
const manifests = import.meta.glob<readonly { id: string }[]>([
  '../../../../../menus/*/*/src/index.ts',
  '../../../../../platform/*/src/index.ts',
], { import: 'manifests', eager: true });

const ownValue = (record: Record<string, unknown>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;

function* pairs(value: unknown, path: string): Generator<[string, unknown, unknown]> {
  if (!isRecord(value)) return;
  if (Object.hasOwn(value, 'ko') || Object.hasOwn(value, 'en')) {
    const ko = ownValue(value, 'ko');
    const en = ownValue(value, 'en');
    if (isRecord(ko) || isRecord(en)) {
      const korean = isRecord(ko) ? ko : {};
      const english = isRecord(en) ? en : {};
      for (const key of new Set([...Object.keys(korean), ...Object.keys(english)])) {
        yield [`${path}.${key}`, ownValue(korean, key), ownValue(english, key)];
      }
    } else {
      yield [path, ko, en];
    }
    return;
  }
  for (const [key, child] of Object.entries(value)) yield* pairs(child, `${path}.${key}`);
}

it('pairs ko and en across registered menu text and runtime dictionaries', () => {
  const ids = new Set(registry.menus.map(menu => menu.id));
  const checked = registry.menus.flatMap((menu): [string, unknown, unknown][] => [
    [`${menu.id}.label`, ownValue(menu.label, 'ko'), ownValue(menu.label, 'en')],
    [`${menu.id}.description`, ownValue(menu.description, 'ko'), ownValue(menu.description, 'en')],
  ]);
  const covered = new Set<string>();
  let files = 0;
  for (const [path, table] of Object.entries(messages)) {
    const root = path.split('/src/')[0];
    const owners = manifests[`${root}/src/index.ts`]?.map(menu => menu.id).filter(id => ids.has(id)) ?? [];
    if (!owners.length) continue;
    files += 1;
    owners.forEach(id => covered.add(id));
    checked.push(...pairs(table, `${owners.join(', ')} · ${path.split('/src/')[1]}`));
  }
  console.info(`ko/en: ${ids.size} registered menus, ${covered.size} menu owners of ${files} dictionary files, ${checked.length} pairs`);
  expect(checked.length).toBeGreaterThan(ids.size * 2);
  expect(files).toBeGreaterThan(0);
  expect(checked.flatMap(([key, ko, en]) => {
    if (typeof ko !== 'string' || typeof en !== 'string') {
      return [
        ...(typeof ko === 'string' ? [] : [`${key}: ko must be a string`]),
        ...(typeof en === 'string' ? [] : [`${key}: en must be a string`]),
      ];
    }
    const koBlank = ko.trim() === '';
    const enBlank = en.trim() === '';
    return koBlank === enBlank ? [] : [`${key}: ${koBlank ? 'ko' : 'en'} is blank`];
  })).toEqual([]);
});
