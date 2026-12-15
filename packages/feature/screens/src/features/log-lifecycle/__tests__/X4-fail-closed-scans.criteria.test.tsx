// @vitest-environment jsdom
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { HeldRegion } from '../presentation';
import { evaluateSubject, proveRead, type SubjectHandle } from '../readAdmission';

const menu = 'menus/log-dev/log-models/src/pages/';
const feature = 'packages/feature/screens/src/features/log-lifecycle/';
const root = existsSync(resolve(menu)) ? process.cwd() : resolve('../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const migrated = [
  `${feature}ModelsScreen.tsx`, `${menu}RegistrationPage.tsx`, `${menu}useRegistrationStart.ts`,
  `${menu}StartBoardPage.tsx`, `${menu}StartBoardStatus.tsx`, `${menu}vf-item/VfItemDetail.tsx`,
];

it.each([undefined, { key: 'forged', isHeld: true, value: 'protected' }])(
  'protected A entry requires a valid subject without fallback (%j)', invalid => {
    const children = vi.fn(() => <p>Protected upload controls</p>);
    const region = vi.fn();
    expect(() => render(<HeldRegion ui={{ region }} subject={invalid as SubjectHandle<string>} outcome={null}>
      {children}
    </HeldRegion>)).toThrow('Protected lifecycle entry requires a valid subject');
    expect(region).not.toHaveBeenCalled();
    expect(children).not.toHaveBeenCalled();
  },
);

it('refuses raw lifecycle answers without issued read metadata', () => {
  const raw = { status: 'done' as const, data: { id: 'protected' }, retry: vi.fn() };
  expect(evaluateSubject('owner', proveRead(raw, value => value)).isLost).toBe(true);
  const malformed = { ...raw, protection: { key: 'owner', gateClosed: false, refreshEpoch: 0, outcome: undefined } };
  expect(evaluateSubject('owner', proveRead(malformed as typeof raw, value => value)).isLost).toBe(true);
});

it('X4 protected A scan keeps one SDK drawer importer and the owner bindings explicit', () => {
  const files = readdirSync(resolve(root, menu), { encoding: 'utf8', recursive: true })
    .filter(file => /\.tsx?$/.test(file) && !file.startsWith('__tests__/'));
  const imports = files.filter(file => /import\s*\{[^}]*\bDetailDrawer\b[^}]*\}\s*from\s*['"]@ap\/components['"]/.test(read(menu + file)));
  expect(imports).toEqual(['LifecycleDetailDrawer.tsx']);
  expect(read(`${menu}LifecycleDetailDrawer.tsx`)).toMatch(/assertSubject\(subject\)/);
  expect(read(`${menu}LifecyclePage.tsx`)).toMatch(/<ProtectedModelsScreen[^>]+api=\{protectedLifecycleApi\}/);
  expect(read(`${menu}vf-item/VfItemViewBody.tsx`)).toMatch(/<ProtectedVfItemDetail\s+api=\{protectedLifecycleApi\}/);
  const retiredHooks = /\b(?:ProtectedListBox|useHeldSubject|useRegionAdmission)\b/;
  const admissionComparison = /(?:===|!==)\s*['"](?:proving|blocked|lost|send|wait|discard)['"]|['"](?:proving|blocked|lost|send|wait|discard)['"]\s*(?:===|!==)/;
  for (const path of migrated) {
    expect(read(path), path).not.toMatch(retiredHooks);
    expect(read(path), path).not.toMatch(admissionComparison);
  }
});
