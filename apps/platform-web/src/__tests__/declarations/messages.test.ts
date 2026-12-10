/// <reference types="vite/client" />
// Each pair needs both ko and en keys with string values. A single blank value after trimming
// indicates a missing translation. Two blank values are allowed for deliberate no-text messages.
import { expect, it } from 'vitest';
import { isRecord } from '@ap/contracts';
import { registry } from '../../menus';

const modules = import.meta.glob<Record<string, unknown>>([
  '../../../../../menus/*/*/src/**/*.{ts,tsx}',
  '../../../../../platform/*/src/**/*.{ts,tsx}',
  '!**/__tests__/**',
  '!**/*.{test,spec,d}.{ts,tsx}',
  '!**/test-*.{ts,tsx}',
]);
const manifests = import.meta.glob<readonly { id: string }[]>([
  '../../../../../menus/*/*/src/index.ts',
  '../../../../../platform/*/src/index.ts',
], { import: 'manifests', eager: true });

const ownValue = (record: Record<string, unknown>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;

function* pairs(value: unknown, path: string, ancestors = new Set<object>()): Generator<[string, unknown, unknown]> {
  if (!isRecord(value) || ancestors.has(value)) return;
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
  ancestors.add(value);
  for (const [key, child] of Object.entries(value)) yield* pairs(child, `${path}.${key}`, ancestors);
  ancestors.delete(value);
}

it('pairs ko and en across registered menu text and runtime dictionaries', async () => {
  const ids = new Set(registry.menus.map(menu => menu.id));
  const checked = registry.menus.flatMap((menu): [string, unknown, unknown][] => [
    [`${menu.id}.label`, ownValue(menu.label, 'ko'), ownValue(menu.label, 'en')],
    [`${menu.id}.description`, ownValue(menu.description, 'ko'), ownValue(menu.description, 'en')],
  ]);
  const covered = new Set<string>();
  const files = new Set<string>();
  const tables = new Set<object>();
  const ownedModules = Object.entries(modules).flatMap(([path, load]) => {
    const root = path.split('/src/')[0];
    const owners = manifests[`${root}/src/index.ts`]?.map(menu => menu.id).filter(id => ids.has(id)) ?? [];
    return owners.length ? [{ path, load, owners }] : [];
  });
  // Inspect exported runtime values, including dictionaries shared by several menus in a package.
  for (const { path, load, owners } of ownedModules) {
    for (const [name, value] of Object.entries(await load())) {
      if (!isRecord(value) || tables.has(value)) continue;
      const entries = [...pairs(value, `${owners.join(', ')} · ${path.split('/src/')[1]}.${name}`)];
      if (!entries.length) continue;
      tables.add(value);
      files.add(path);
      owners.forEach(id => covered.add(id));
      checked.push(...entries);
    }
  }
  console.info(`ko/en: ${ids.size} registered menus, ${covered.size} menu owners of ${tables.size} tables in ${files.size} modules, ${checked.length} pairs`);
  expect(checked.length).toBeGreaterThan(ids.size * 2);
  expect(files.size).toBeGreaterThan(0);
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
}, 30_000);
