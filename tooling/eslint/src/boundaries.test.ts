// turbo-cross-reads: names-only — most repo paths here are ESLint `lintText` targets. Package manifests,
// ESLint configs and the design-system lint inputs (components.json, its stylesheets,
// and UI components) are `test` inputs in tooling/eslint/turbo.json.
import { ESLint } from 'eslint';
import type { Linter, Rule } from 'eslint';
import { glob, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  app,
  appHost,
  components,
  contractSchemas,
  contracts,
  eqvCore,
  eqvMenu,
  eqvUi,
  featureBridgePreset,
  featureBridgeMenuPreset,
  featureScreensPreset,
  featureServerUntypedPreset,
  featureSharedPreset,
  hostModule,
  hostModuleDir,
  httpAdapter,
  kernel,
  menu,
  mockServer,
  serverConformance,
  shell,
  storybook,
  ui,
} from './index.js';
import { PACKAGE_PREFIX } from './prefix.js';
import * as allPresets from './index.js';
import { featureBridgeEntrySources, featureBridgeEntrySubpaths } from './feature-bridge-entries.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');

const PRESETS: Record<string, Linter.Config[]> = {
  'packages/sdk/contracts': contracts,
  'packages/sdk/contract-schemas': contractSchemas,
  'packages/sdk/ui': ui,
  'packages/sdk/kernel': kernel,
  'packages/sdk/components': components,
  'packages/sdk/shell': shell,
  'packages/host/app-host': appHost,
  'packages/host/mock-server': mockServer,
  'packages/host/http-adapter': httpAdapter,
  'modules/fixture': hostModule,
  'packages/host/server-conformance': serverConformance,
  'platform/home': menu,
  'menus/mars/analytics': menu,
  'menus/mars/hw-time': menu,
  'menus/bravo/metrics': menu,
  'packages/feature/bridge': featureBridgePreset,
  'platform/my-activity': featureBridgeMenuPreset,
  'platform/voc': featureBridgeMenuPreset,
  'menus/log-dev/log-models': featureBridgeMenuPreset,
  'menus/log-dev/log-analysis': menu,
  'menus/log-dev/log-knowledge': menu,
  'menus/log-dev/log-cross': menu,
  'menus/log-dev/log-my-work': menu,
  'menus/tools/topview-studio': eqvMenu,
  'menus/tools/topview': eqvMenu,
  'apps/platform-web': app,
  'tooling/storybook': storybook,
};

async function lint(relFile: string, code: string): Promise<Linter.LintMessage[]> {
  const pkgDir = relFile.split('/').slice(0, relFile.startsWith('menus/') || /^packages\/(sdk|host|feature)\//.test(relFile) ? 3 : 2).join('/');
  const preset = PRESETS[pkgDir];
  if (!preset) throw new Error(`no preset mapped for ${pkgDir}`);
  const eslint = new ESLint({
    cwd: path.join(REPO_ROOT, pkgDir),
    overrideConfigFile: true,
    overrideConfig: preset,
  });
  const results = await eslint.lintText(code, { filePath: path.join(REPO_ROOT, relFile) });
  return results[0]?.messages ?? [];
}

const EQV = path.join(HERE, 'fixtures', 'eqv-module');

/** The shell package with its fixture module directory under hostModuleDir, as packages/sdk/shell/eslint.config.js composes it. */
const SHELL_FIXTURE_DIR = 'src/__fixtures__/module-fixture';
async function lintShellFixture(relFile: string, code: string): Promise<Linter.LintMessage[]> {
  const cwd = path.join(REPO_ROOT, 'packages/sdk/shell');
  const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: [...shell, ...hostModuleDir(SHELL_FIXTURE_DIR)] });
  const results = await eslint.lintText(code, { filePath: path.join(cwd, relFile) });
  return results[0]?.messages ?? [];
}

/** hostModule on an external package whose name is not in the platform scope (fixtures/eqv-module). */
async function lintExternal(relFile: string, code: string): Promise<Linter.LintMessage[]> {
  const eslint = new ESLint({ cwd: EQV, overrideConfigFile: true, overrideConfig: hostModule });
  const results = await eslint.lintText(code, { filePath: path.join(EQV, relFile) });
  return results[0]?.messages ?? [];
}

interface Row {
  /** Repo-relative file path; space and group segments pick menu packages; packages/sdk, packages/host and packages/feature packages use three, other packages two. */
  file: string;
  code: string;
  /** Expected rule id; '' means the code must lint clean; null is a linter report with no rule (an unused disable directive). */
  rule: string | null;
  /** Distinct substring of the expected message, to pin which selector fired. */
  token?: string;
}

const MENU = 'platform/home/src/pages/x.tsx';

const rows: Row[] = [
  // --- layer allowlists (1-19) ---
  { file: 'packages/sdk/contracts/src/x.ts', code: `import type { X } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contracts/src/x.ts', code: `import type { ReactNode } from 'react';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contracts/src/x.ts', code: `export const n = 1;`, rule: '' },
  // --- storybook (#2828): public SDK entries plus the kernel test entry; no deep path, no menu ---
  { file: 'tooling/storybook/src/x.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'tooling/storybook/src/x.tsx', code: `import { Button } from '@ap/ui/src/components/Button';`, rule: 'no-restricted-imports' },
  { file: 'tooling/storybook/src/x.tsx', code: `import { x } from '@ap/menu-home';`, rule: 'no-restricted-imports' },
  { file: 'tooling/storybook/src/states/CommandPaletteHostPreview.tsx', code: `import { CommandPalette } from '@ap/shell';`, rule: '' },
  { file: 'tooling/storybook/src/states/CommandPaletteHostPreview.tsx', code: `import { usePlatformHost } from '@ap/kernel/host';`, rule: '' },
  { file: 'tooling/storybook/src/states/other.tsx', code: `import { CommandPalette } from '@ap/shell';`, rule: 'no-restricted-imports' },
  { file: 'tooling/storybook/src/states/other.tsx', code: `import('@ap/kernel/host');`, rule: 'ap/restricted-import-source' },
  { file: 'tooling/storybook/src/states/CommandPaletteHostPreview.tsx', code: `import { CommandPalette } from '@ap/shell/src/routing/CommandPalette';`, rule: 'no-restricted-imports' },
  { file: 'tooling/storybook/src/states/CommandPaletteHostPreview.tsx', code: `import('@ap/shell/src/routing/CommandPalette');`, rule: 'ap/restricted-import-source' },
  { file: 'tooling/storybook/src/states/CommandPaletteHostPreview.tsx', code: `import { CommandPalette } from '../../../../packages/sdk/shell/src/routing/CommandPalette';`, rule: 'ap/no-relative-package-escape' },
  { file: 'tooling/storybook/src/states/CommandPaletteHostPreview.tsx', code: `import { x } from '@ap/menu-home';`, rule: 'no-restricted-imports' },
  { file: 'tooling/storybook/src/other/CommandPaletteHostPreview.tsx', code: `import { AppShell } from '@ap/shell';`, rule: 'no-restricted-imports' },
  { file: 'tooling/storybook/src/other/CommandPaletteHostPreview.tsx', code: `import('@ap/kernel/host');`, rule: 'ap/restricted-import-source' },
  { file: 'tooling/storybook/src/states/__tests__/StateCollection.test.tsx', code: `import { mockEchartsCanvas } from '@ap/components/testing/engines';`, rule: '' },
  { file: 'tooling/storybook/src/states/Collection.stories.tsx', code: `import { mockEchartsCanvas } from '@ap/components/testing/engines';`, rule: 'no-restricted-imports' },
  { file: 'tooling/storybook/src/states/__tests__/StateCollection.test.tsx', code: `import { x } from '@ap/components/src/chart/EChart';`, rule: 'no-restricted-imports' },
  { file: 'tooling/storybook/src/states/__tests__/StateCollection.test.tsx', code: `import { x } from '../../../../../packages/sdk/components/src/chart/EChart';`, rule: 'ap/no-relative-package-escape' },
  // --- contractSchemas (ADR-0096): zod only in src; tests may read @ap/contracts and its vocab.json ---
  { file: 'packages/sdk/contract-schemas/src/x.ts', code: `import { z } from 'zod/v4';`, rule: '' },
  { file: 'packages/sdk/contract-schemas/src/x.ts', code: `import type { X } from '@ap/contracts';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contract-schemas/src/x.ts', code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contract-schemas/src/x.ts', code: `import type { ReactNode } from 'react';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contract-schemas/src/x.test.ts', code: `import type { Trust } from '@ap/contracts';`, rule: '' },
  { file: 'packages/sdk/contract-schemas/src/x.test.ts', code: `import vocab from '@ap/contracts/vocab.json';`, rule: '' },
  { file: 'packages/sdk/contract-schemas/src/x.test.ts', code: `import { menuDeclarationSnapshot } from '@ap/contracts/build';`, rule: '' },
  { file: 'packages/sdk/contract-schemas/src/x.ts', code: `import { menuDeclarationSnapshot } from '@ap/contracts/build';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contract-schemas/src/x.test.ts', code: `import { lineChartConfig } from '@ap/contracts/testing/saved-view-panels';`, rule: '' },
  { file: 'packages/sdk/contract-schemas/src/x.ts', code: `import { lineChartConfig } from '@ap/contracts/testing/saved-view-panels';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contract-schemas/src/x.test.ts', code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contract-schemas/src/x.test.ts', code: `import { x } from '@ap/contracts/src/url';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/ui/src/x.ts', code: `import { x } from '@ap/contracts';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/ui/src/utils/motionPreference.ts', code: `import { parseMotionPreference } from '@ap/contracts';`, rule: '' },
  { file: 'packages/sdk/ui/src/identity/personLabel.ts', code: `export { personFallbackLabel } from '@ap/contracts';`, rule: '' },
  { file: 'packages/sdk/ui/src/theme/themePreference.ts', code: `import { parseThemePreference } from '@ap/contracts';`, rule: '' },
  { file: 'packages/sdk/ui/src/theme/checkTheme.ts', code: `import { themeValueProblems } from '@ap/contracts';`, rule: '' },
  { file: 'packages/sdk/ui/src/theme/themeColors.ts', code: `import { x } from '@ap/contracts';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/ui/src/identity/other.ts', code: `import { personFallbackLabel } from '@ap/contracts';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/ui/src/utils/motionPreference.ts', code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/ui/src/x.ts', code: `import * as React from 'react';`, rule: '' },
  { file: 'packages/sdk/ui/src/x.ts', code: `import { cn } from './utils/cn';`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { x } from '@ap/shell';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { x } from '@ap/menu-home';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { x } from '@ap/contracts';`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { x } from '@ap/contracts/src/url';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { x } from '@ap/shell';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { x } from '@ap/kernel';`, rule: '' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { cn } from '@ap/ui';`, rule: '' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { readColorToken } from '@ap/ui/theme';`, rule: '' },
  { file: MENU, code: `import tokens from '@ap/ui/theme-tokens.json';`, rule: '' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { readColorToken } from '@ap/ui/theme';`, rule: '' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import tokens from '@ap/ui/theme-tokens.json';`, rule: '' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import tokens from '@ap/ui/src/styles/tokens.css';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { readColorToken } from '@ap/ui/theme';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import tokens from '@ap/ui/theme-tokens.json';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import tokens from '@ap/ui/src/styles/tokens.css';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { x } from '@ap/components';`, rule: '' },
  // #2174: ko/en copy comes from a message table, never a language ternary (kernel, shell and components so far).
  { file: 'packages/sdk/shell/src/frame/AppRail.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'packages/sdk/shell/src/frame/AppRail.tsx', code: `const a = 'en' !== lang ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'packages/sdk/shell/src/frame/AppRail.tsx', code: `const a = i18n.lang === 'en' ? \`\${n} more\` : \`\${n}개 더\`;`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'packages/sdk/shell/src/frame/AppRail.tsx', code: `const ko = lang === 'ko'; const a = ko ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'packages/sdk/shell/src/frame/AppRail.tsx', code: `const ko = lang === 'ko'; const a = !ko ? 'Help' : '도움말';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'packages/sdk/kernel/src/i18n.tsx', code: `const a = lang === 'ko' ? { info: '알림' } : { info: 'Notice' };`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'packages/sdk/kernel/src/i18n.tsx', code: `const a = stored === 'en' ? 'en' : 'ko';`, rule: '' },
  // A locale-tag switch is not copy; since #2181 the 'ko-KR' tag itself is the only report.
  { file: 'packages/sdk/shell/src/frame/AppRail.tsx', code: `const a = lang === 'ko' ? 'ko-KR' : 'en-US';`, rule: 'ap/no-direct-locale-format', token: "'ko-KR'" },
  { file: 'packages/sdk/shell/src/frame/AppRail.tsx', code: `let ko = lang === 'ko'; const a = ko ? '도움말' : 'Help';`, rule: '' },
  { file: 'packages/sdk/shell/src/frame/AppRail.test.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: '' },
  { file: 'packages/sdk/components/src/table/x.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'menus/bravo/metrics/src/x.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'menus/tools/topview/src/x.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'platform/home/src/pages/x.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'platform/voc/src/x.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'apps/platform-web/src/dev/x.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: 'ap/no-lang-copy-ternary', token: 'messages.ts' },
  { file: 'platform/home/src/pages/x.test.tsx', code: `const a = lang === 'ko' ? '도움말' : 'Help';`, rule: '' },
  // #2955: SDK packages support React 19.0+, so no useEffectEvent (19.2) in any import or member form; menus run on the app's React.
  { file: 'packages/sdk/ui/src/x.tsx', code: `import { useEffectEvent } from 'react';`, rule: 'no-restricted-syntax', token: 'useInsertionEffect' },
  { file: 'packages/sdk/kernel/src/x.tsx', code: `import { useEffectEvent as later } from 'react';`, rule: 'no-restricted-syntax', token: 'React 19.2' },
  { file: 'packages/sdk/components/src/x.tsx', code: `import * as React from 'react'; export const later = React.useEffectEvent;`, rule: 'no-restricted-syntax', token: 'React 19.2' },
  { file: 'packages/sdk/shell/src/x.test.tsx', code: `import { useEffectEvent } from 'react';`, rule: 'no-restricted-syntax', token: 'useLatestRef' },
  { file: 'packages/sdk/ui/src/x.ts', code: `export { useEffectEvent } from 'react';`, rule: 'no-restricted-syntax', token: 'React 19.2' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import * as React from 'react'; export const { useEffectEvent: later } = React;`, rule: 'no-restricted-syntax', token: 'React 19.2' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import * as React from 'react'; export const { 'useEffectEvent': later } = React;`, rule: 'no-restricted-syntax', token: 'React 19.2' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import * as React from 'react'; export const later = React['useEffectEvent'];`, rule: 'no-restricted-syntax', token: 'React 19.2' },
  { file: 'menus/bravo/metrics/src/x.tsx', code: `import { useEffectEvent } from 'react';`, rule: '' },
  // #3028: SDK source never calls isDevelopment() (Vite 8 keeps the guarded code); its tests and the menus may.
  { file: 'packages/sdk/components/src/x.tsx', code: `import { isDevelopment } from '@ap/ui'; if (isDevelopment()) console.warn('x');`, rule: 'no-restricted-syntax', token: 'inline' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { isDevelopment } from '@ap/ui'; export const dev = isDevelopment();`, rule: 'no-restricted-syntax', token: '#3028' },
  { file: 'packages/sdk/ui/src/utils/x.ts', code: `import { isDevelopment } from './isDevelopment'; export const dev = isDevelopment();`, rule: 'no-restricted-syntax', token: '#3028' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { isDevelopment as dev } from '@ap/ui'; export const on = dev();`, rule: 'no-restricted-syntax', token: '#3028' },
  { file: 'packages/sdk/components/src/x.ts', code: `import * as ui from '@ap/ui'; export const on = ui.isDevelopment();`, rule: 'no-restricted-syntax', token: '#3028' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import * as ui from '@ap/ui'; const { isDevelopment: dev } = ui; export const on = dev();`, rule: 'no-restricted-syntax', token: '#3028' },
  { file: 'packages/sdk/ui/src/x.ts', code: `export { isDevelopment } from './utils/isDevelopment';`, rule: '' },
  { file: 'packages/sdk/ui/src/utils/x.test.ts', code: `import { isDevelopment } from './isDevelopment'; export const dev = isDevelopment();`, rule: '' },
  { file: 'menus/bravo/metrics/src/x.tsx', code: `import { isDevelopment } from '@ap/ui'; export const dev = isDevelopment();`, rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex flex-wrap items-start gap-2"><FormField>{control => <Input {...control} />}</FormField><Button className="mt-6" /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: `export const A = () => <div className="flex flex-wrap items-start gap-2"><FormField label="Name" className="w-48">{control => <Input {...control} />}</FormField><Button type="submit" className={fullLine ? 'basis-full' : 'mt-6'}>Save</Button></div>;`, rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex flex-wrap items-start gap-2"><FormField label="Name" className="w-48">{control => <Input {...control} />}</FormField><Button type="submit" className={cn(fullLine && "basis-full", "mt-6")}>Save</Button></div>;', rule: 'ap/form-field-action' },
  { file: 'packages/sdk/components/src/x.tsx', code: 'export const A = () => <div className="flex items-end">{show && <FormField />}<Button /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="inline-flex"><FormField /><Button className="self-end" /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex! gap-2"><FormField /><Button className="mt-6" /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField /><button className="pt-4" /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex flex-col gap-2"><FormField /><Button className="self-end" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <form className="flex items-end"><FormField /><FormField /><Button type="submit" /><button type="reset" /></form>;', rule: '' },
  { file: MENU, code: 'export const A = () => <form><FormField /><div className="flex items-end"><Button type="submit" /></div></form>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex items-center"><FormField /><Button /><button className="mt-0 pt-0" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField />{shown && <Button className="mt-6" />}</div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex">{shown ? <FormField /> : null}{shown ? <Button className={active ? "mt-6" : ""} /> : null}</div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField /><Button className={cn("shrink-0", active && "mt-6")} /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex">{shown ? <FormField /> : <Button className="mt-6" />}</div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField /><Button className={cn({ "mt-6": active })} /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField /><Button className={cn({ "mt-6": false })} /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField /><Button className={cn(["shrink-0", "mt-6"])} /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField /><button className={`pt-4 ${extra}`} /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex flex-col md:flex-row"><FormField /><Button className="md:self-end" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex md:flex-col"><FormField /><Button className="md:self-end" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className={horizontal ? "flex" : "flex flex-col items-end"}><FormField /><Button /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <section className="mt-2 flex gap-2"><FormField action={<Button />} /></section>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField /><Button className={cn("mt-0", active && "mt-6")} /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: '/* eslint-disable shadcn/require-static-classes -- exercise the FormField guard on a class fallback */\nexport const A = () => <div className="flex"><FormField /><Button className={cls || "mt-6"} /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex gap-2"><FormField /><Button className="mt-6 md:mt-0" /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex items-end gap-2"><FormField /><Button /></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex"><><FormField /><Button className="-mt-1" /></></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className={stacked ? "flex flex-col" : "flex items-center"}><FormField /><Button className={stacked ? "mt-6" : ""} /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className={stacked ? "block" : "flex items-center"}><FormField /><Button className={stacked ? "mt-6" : ""} /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <fieldset className="flex flex-wrap items-end gap-2"><FormField /><VisibilityOptionsPicker /><Button type="submit" /></fieldset>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex items-end"><FormField /><div><Label /><Input /></div><Button /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex [flex-direction:column]"><FormField /><Button className="mt-6" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className={cn("flex gap-2", className)}><FormField /><Button className="mt-6" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className={cn("flex items-center", active && "items-end")}><FormField /><Button /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex max-md:flex-col"><FormField /><Button className="max-md:mt-6" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="md:flex"><FormField /><Button className="mt-6" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex flex-wrap gap-2"><FormField label="Name">{control => <Input {...control} />}</FormField><Button type="submit" className="basis-full max-sm:mt-4">Save</Button></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex flex-wrap items-start gap-2"><FormField label="Name" className="w-48">{control => <Input {...control} />}</FormField><Button type="submit" className="basis-full md:basis-auto md:mt-6">Save</Button></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: '/* eslint-disable shadcn/no-restyle -- exercise the FormField guard with the reported opacity class */\nexport const A = () => <div className="flex flex-wrap gap-2"><FormField label="Name" className="w-48">{control => <Input {...control} />}</FormField><Button type="submit" className={cn("basis-full max-sm:mt-4", pending && "opacity-70")}>Save</Button></div>;', rule: 'ap/form-field-action' },
  { file: MENU, code: 'export const A = () => <div className="flex flex-col gap-2"><div className="flex flex-wrap gap-2"><FormField label="Name">{control => <Input {...control} />}</FormField></div><Button type="submit" className="mt-4">Save</Button></div>;', rule: '' },
  { file: MENU, code: '/* eslint-disable shadcn/require-static-classes -- exercise the FormField guard on a partial class word */\nexport const A = () => <div className="flex"><FormField /><Button className={`mt-${n}`} /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <div className="flex"><FormField /><Button className="self-start" /><Button className="self-center" /></div>;', rule: '' },
  { file: MENU, code: 'export const A = () => <form><FormField /><Button className="mt-4" type="submit" /></form>;', rule: '' },
  // #2215: a text field's Enter handler goes through useImeEnterGuard().isComposingEnter (ui, components, shell, menu, app).
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export const A = () => <input onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: 'ap/ime-enter-guard', token: 'confirms a Korean composition' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export function A() { function down(e) { switch (e.key) { case \'Enter\': go(); } } return <input onKeyDown={down} />; }', rule: 'ap/ime-enter-guard', token: 'confirms a Korean composition' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export const A = () => <input onKeyDown={e => { if (e.key === \'Enter\' && !e.nativeEvent.isComposing) go(); }} />;', rule: 'ap/ime-enter-guard', token: 'Safari' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export const A = () => <textarea onKeyDownCapture={e => { if (e.key === \'Enter\' && e.keyCode !== 229) go(); }} />;', rule: 'ap/ime-enter-guard', token: 'Safari' },
  { file: 'packages/sdk/components/src/x.tsx', code: 'export const A = () => <div role="combobox" onKeyDown={e => { if ([\'Enter\', \' \'].includes(e.key)) go(); }} />;', rule: 'ap/ime-enter-guard' },
  { file: 'packages/sdk/shell/src/x.tsx', code: 'export const A = () => <div contentEditable onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: 'ap/ime-enter-guard' },
  { file: MENU, code: 'export const A = () => <Input onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: 'ap/ime-enter-guard' },
  { file: 'menus/log-dev/log-models/src/x.tsx', code: 'export const A = () => <SearchInput onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: 'ap/ime-enter-guard' },
  { file: 'apps/platform-web/src/x.tsx', code: 'export const A = () => <Textarea onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: 'ap/ime-enter-guard' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export function A() { const down = useCallback(e => { if (e.key === \'Enter\') go(); }, []); return <input onKeyDown={down} />; }', rule: 'ap/ime-enter-guard', token: 'confirms a Korean composition' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export function A() { const ime = useImeEnterGuard(); return <input onKeyDown={e => { if (ime.isComposingEnter(e)) return; if (e.key === \'Enter\') go(); }} />; }', rule: 'ap/ime-enter-guard', token: 'onCompositionEnd' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export function A() { const ime = useImeEnterGuard(); return <form onCompositionEnd={ime.onCompositionEnd}><input onKeyDown={e => { if (ime.isComposingEnter(e)) return; if (e.key === \'Enter\') go(); }} /></form>; }', rule: '' },
  // Guarded, passed through, or no composition there: containers, buttons (a combobox trigger too), non-text inputs, tests.
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export function A() { const ime = useImeEnterGuard(); return <input onCompositionEnd={ime.onCompositionEnd} onKeyDown={e => { if (ime.isComposingEnter(e)) return; if (e.key === \'Enter\') go(); }} />; }', rule: '' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export function A({ onKeyDown }) { return <input onKeyDown={onKeyDown} />; }', rule: '' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export const A = () => <button role="combobox" onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: '' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export const A = () => <input type="checkbox" onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: '' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export const A = () => <tr tabIndex={0} onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: '' },
  { file: 'packages/sdk/ui/src/x.tsx', code: 'export const A = () => <input onKeyDown={e => { if (e.key === \'Escape\') go(); }} />;', rule: '' },
  // Not caught on purpose: dialog content that receives the Enter bubbling from a field inside it is a review finding (MappingTab).
  { file: MENU, code: 'export const A = () => <DialogContent onKeyDown={e => { if (e.key === \'Enter\') go(); }}><Input /></DialogContent>;', rule: '' },
  { file: 'packages/sdk/ui/src/x.test.tsx', code: 'export const A = () => <input onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: '' },
  // The EV menus too (#2216).
  { file: 'menus/tools/topview-studio/src/x.tsx', code: 'export const A = () => <input onKeyDown={e => { if (e.key === \'Enter\') go(); }} />;', rule: 'ap/ime-enter-guard' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if (group.id === 'overview') render();`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if ('home' === menu.id) render();`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if (group.id === selectedGroupId) render();`, rule: '' },
  // Registry ids are rejected whatever the local name or syntax (Codex review on #206, Opus P2-1).
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if (item.id === 'home') render();`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `const a = registry.groups.filter(g => g.id === 'overview');`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `const a = menus.filter(m => m.group === 'overview');`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if (group?.id === 'overview') render();`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if (route.menu.id === 'home') render();`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: 'if (group.id === `overview`) render();', rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `switch (group.id) { case 'overview': break; }`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if (['overview'].includes(group.id)) render();`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `const g = registry.groupById('overview');`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if (r.menuId === 'home') render();`, rule: 'ap/no-shell-id-literal-comparison', token: 'Registry' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `const g = registry.groupById(route.menu.group);`, rule: '' },
  { file: 'packages/sdk/shell/src/frame/AppSidebar.tsx', code: `if (tst.tone === 'danger') render();`, rule: '' },
  // Only `usePanes` gives the focus to a screen of the tab (#4523).
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: `document.getElementById('platform-main')?.focus({ preventScroll: true });`, rule: 'ap/no-direct-pane-focus', token: 'usePanes' },
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: `document.getElementById(paneElementId(id))?.focus();`, rule: 'ap/no-direct-pane-focus', token: 'usePanes' },
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: `const card = document.getElementById(paneElementId(id)); card?.focus();`, rule: 'ap/no-direct-pane-focus', token: 'usePanes' },
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: `document.querySelector<HTMLElement>('#platform-main')?.focus();`, rule: 'ap/no-direct-pane-focus', token: 'usePanes' },
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: 'document.getElementById(`platform-side-${id}`)?.focus();', rule: 'ap/no-direct-pane-focus', token: 'usePanes' },
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: `const target = opener?.isConnected ? opener : document.getElementById('platform-main'); target?.focus();`, rule: 'ap/no-direct-pane-focus', token: 'usePanes' },
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: `document.getElementById(paneElementId(id))?.querySelector<HTMLElement>('[data-pane-maximize]')?.focus();`, rule: '' },
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: `document.getElementById('platform-nav')?.focus();`, rule: '' },
  { file: 'packages/sdk/shell/src/frame/usePanes.ts', code: `document.getElementById(paneElementId(id))?.focus();`, rule: '' },
  { file: 'packages/host/mock-server/src/x.ts', code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/mock-server/src/x.ts', code: `import type { X } from 'react';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/mock-server/src/x.ts', code: `import { x } from '@ap/contracts';`, rule: '' },
  { file: 'packages/host/mock-server/src/x.test.ts', code: `import { storedPanelCases } from '@ap/contracts/testing/saved-view-panels';`, rule: '' },
  { file: 'packages/host/mock-server/src/x.ts', code: `import { storedPanelCases } from '@ap/contracts/testing/saved-view-panels';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/http-adapter/src/x.test.ts', code: `import { storedPanelCases } from '@ap/contracts/testing/saved-view-panels';`, rule: '' },
  { file: 'packages/host/http-adapter/src/x.ts', code: `import { storedPanelCases } from '@ap/contracts/testing/saved-view-panels';`, rule: 'no-restricted-imports' },

  // --- hostModule (ADR-0053): contracts and ui (with CSS subpaths) only ---
  { file: 'modules/fixture/src/x.ts', code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'modules/fixture/src/x.ts', code: `import { x } from '@ap/shell';`, rule: 'no-restricted-imports' },
  { file: 'modules/fixture/src/x.ts', code: `import { x } from '@ap/components';`, rule: 'no-restricted-imports' },
  { file: 'modules/fixture/src/x.ts', code: `import { x } from '@ap/menu-home';`, rule: 'no-restricted-imports' },
  { file: 'modules/fixture/src/x.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'modules/fixture/src/x.ts', code: `import { x } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'modules/fixture/src/x.ts', code: `import type { ModuleHost } from '@ap/contracts';`, rule: '' },
  { file: 'modules/fixture/src/x.ts', code: `import { cn } from '@ap/ui';`, rule: '' },
  { file: 'modules/fixture/src/x.ts', code: `import '@ap/ui/styles.css';`, rule: '' },
  { file: 'modules/fixture/src/x.ts', code: `import '@ap/ui/styles/tokens.css';`, rule: '' },
  { file: 'modules/fixture/src/x.ts', code: `import { x } from '@ap/ui/src/index';`, rule: 'no-restricted-imports' },

  // --- menu mock-server carve-out (20-28) ---
  { file: MENU, code: `import { x } from '@ap/menu-equipment';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `import { x } from '@ap/shell';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/api.test.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  // #132 removed the src/api.ts migration carve-out: mock-server is legal only under src/mock/**.
  { file: 'platform/home/src/api.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `import { x } from '@ap/components';`, rule: '' },
  { file: MENU, code: `import '@ap/ui/styles.css';`, rule: 'no-restricted-imports' },

  // --- ADR-0040 (#381): `@ap/kernel/testing` is test-only; production files and other deep subpaths stay banned ---
  { file: MENU, code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `const m = await import('@ap/kernel/testing');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/pages/x.test.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'platform/home/src/pages/x.test.tsx', code: `const m = await import('@ap/kernel/testing');`, rule: '' },
  { file: 'platform/home/src/pages/x.test.tsx', code: `import { x } from '@ap/kernel/src/platform';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/test-support.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'packages/sdk/components/src/archetypes/PlatformPage.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/components/src/archetypes/__tests__/PlatformPage.test.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'packages/sdk/shell/src/frame/AppShell.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/frame/__tests__/AppShell.test.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'packages/sdk/shell/src/test-setup.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.test.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.test.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/server-conformance/src/x.test.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },

  // --- #413 (ADR-0040 extension): `@ap/components/testing` is test-only, for the layers above components ---
  { file: MENU, code: `import { stubCompactTableGeometry } from '@ap/components/testing';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `const m = await import('@ap/components/testing');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/pages/x.test.tsx', code: `import { stubCompactTableGeometry } from '@ap/components/testing';`, rule: '' },
  { file: 'platform/home/src/pages/x.test.tsx', code: `const m = await import('@ap/components/testing');`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { stubCompactTableGeometry } from '@ap/components/testing';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.test.ts', code: `import { stubCompactTableGeometry } from '@ap/components/testing';`, rule: '' },
  { file: 'packages/sdk/shell/src/frame/__tests__/AppShell.test.tsx', code: `import { stubCompactTableGeometry } from '@ap/components/testing';`, rule: '' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { stubCompactTableGeometry } from '@ap/components/testing';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/components/src/x.test.tsx', code: `import { stubCompactTableGeometry } from '@ap/components/testing';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/components/src/x.test.tsx', code: `import { stubCompactTableGeometry } from './testing';`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.test.ts', code: `import { stubCompactTableGeometry } from '@ap/components/testing';`, rule: 'no-restricted-imports' },

  // --- #160: the table engine is components-internal; menus ban it statically and dynamically ---
  { file: MENU, code: `import type { ColumnDef } from '@tanstack/react-table';`, rule: 'no-restricted-imports', token: 'table engine' },
  { file: MENU, code: `import { x } from '@tanstack/react-table';`, rule: 'no-restricted-imports', token: 'table engine' },
  { file: MENU, code: `import '@tanstack/react-virtual';`, rule: 'no-restricted-imports', token: 'table engine' },
  { file: MENU, code: `import type { ColumnDef } from '@tanstack/table-core';`, rule: 'no-restricted-imports', token: 'table engine' },
  { file: MENU, code: `import '@tanstack/virtual-core';`, rule: 'no-restricted-imports', token: 'table engine' },
  { file: MENU, code: `const m = await import('@tanstack/table-core');`, rule: 'ap/restricted-import-source' },
  { file: MENU, code: `import { x } from '@tanstack/react-table/dist/cjs';`, rule: 'no-restricted-imports', token: 'table engine' },
  { file: MENU, code: `const m = await import('@tanstack/react-table');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { x } from '@tanstack/react-table';`, rule: 'no-restricted-imports', token: 'table engine' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@tanstack/react-table';`, rule: '' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { x } from '@tanstack/react-table';`, rule: '' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { x } from '@tanstack/react-table';`, rule: '' },

  // --- ADR-0086: the Kernel's query engine is kernel-internal; menus, components, shell and the app ban it statically and dynamically, kernel and the feature-bridge package pass ---
  { file: MENU, code: `import { useQuery } from '@tanstack/react-query';`, rule: 'no-restricted-imports', token: 'query engine' },
  { file: MENU, code: `import { useQuery } from '@tanstack/react-query/build/modern';`, rule: 'no-restricted-imports', token: 'query engine' },
  { file: MENU, code: `const m = await import('@tanstack/react-query');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { useQuery } from '@tanstack/react-query';`, rule: 'no-restricted-imports', token: 'query engine' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { useQuery } from '@tanstack/react-query';`, rule: 'no-restricted-imports', token: 'query engine' },
  { file: 'packages/sdk/components/src/x.ts', code: `const m = await import('@tanstack/react-query');`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { useQuery } from '@tanstack/react-query';`, rule: 'no-restricted-imports', token: 'query engine' },
  { file: 'packages/sdk/shell/src/x.ts', code: `const m = await import('@tanstack/react-query');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { useQuery } from '@tanstack/react-query';`, rule: 'no-restricted-imports', token: 'query engine' },
  { file: 'apps/platform-web/src/menus.ts', code: `const m = await import('@tanstack/react-query');`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { useQuery } from '@tanstack/react-query';`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `const m = await import('@tanstack/react-query');`, rule: '' },
  { file: 'packages/feature/bridge/src/nav-counts.tsx', code: `import { useQuery } from '@tanstack/react-query'; export function useProbe() { return useQuery({ queryKey: ['counts'] }); }`, rule: '' },
  { file: 'packages/feature/bridge/src/pages/SavedViews.tsx', code: `import { useQuery } from '@tanstack/react-query'; export function useProbe() { return useQuery({ queryKey: ['views'] }); }`, rule: '' },
  { file: 'packages/feature/bridge/src/probe.tsx', code: `import { useQuery } from '@tanstack/react-query';`, rule: 'ap/no-direct-query-hook' },
  { file: 'packages/feature/bridge/src/nav-counts.tsx', code: `import { useQuery } from '@tanstack/react-query'; export function useProbe() { return [useQuery({ queryKey: ['a'] }), useQuery({ queryKey: ['b'] })]; }`, rule: 'ap/no-direct-query-hook' },

  // --- ADR-0067 (#575): `@ap/components/dock` is a host-only entry (shell, app); the dock engine is components-internal ---
  { file: 'packages/sdk/shell/src/x.ts', code: `import { DockLayout } from '@ap/components/dock';`, rule: '' },
  { file: 'packages/sdk/shell/src/x.ts', code: `const m = await import('@ap/components/dock');`, rule: '' },
  { file: 'packages/sdk/shell/src/x.test.tsx', code: `import { DockLayout } from '@ap/components/dock';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { DockLayout } from '@ap/components/dock';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `const m = await import('@ap/components/dock');`, rule: '' },
  { file: MENU, code: `import { DockLayout } from '@ap/components/dock';`, rule: 'no-restricted-imports', token: 'host-only' },
  { file: MENU, code: `const m = await import('@ap/components/dock');`, rule: 'ap/restricted-import-source', },
  { file: 'platform/home/src/pages/x.test.tsx', code: `import { DockLayout } from '@ap/components/dock';`, rule: 'no-restricted-imports', token: 'host-only' },
  { file: 'modules/fixture/src/x.ts', code: `import { DockLayout } from '@ap/components/dock';`, rule: 'no-restricted-imports', token: 'host-only' },
  { file: 'modules/fixture/src/x.ts', code: `const m = await import('@ap/components/dock');`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { x } from '@ap/components/dock/src/DockEngine';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/components/dock/src/DockEngine';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import 'dockview-react/dist/styles/dockview.css';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { x } from 'dockview';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { x } from 'dockview-core';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'packages/sdk/shell/src/x.ts', code: `const m = await import('dockview-react');`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/shell/src/x.test.tsx', code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: MENU, code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: MENU, code: `const m = await import('dockview-react');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'apps/platform-web/src/menus.ts', code: `const m = await import('dockview-react');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'packages/sdk/ui/src/x.ts', code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'modules/fixture/src/x.ts', code: `import { DockviewReact } from 'dockview-react';`, rule: 'no-restricted-imports', token: 'ADR-0067' },
  { file: 'packages/sdk/components/src/dock/DockEngine.tsx', code: `import { DockviewReact } from 'dockview-react';`, rule: '' },
  { file: 'packages/sdk/components/src/dock/DockEngine.tsx', code: `import 'dockview-react/dist/styles/dockview.css';`, rule: '' },
  { file: 'packages/sdk/components/src/dock/DockEngine.tsx', code: `const m = await import('dockview-react');`, rule: '' },
  { file: 'packages/sdk/components/src/dock/DockLayout.test.tsx', code: `import { x } from 'dockview-core';`, rule: '' },
  // --- ADR-0076: `@ap/kernel/host` is the shell, components and app surface; menus use usePlatform() from `@ap/kernel` ---
  { file: 'packages/sdk/shell/src/x.ts', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: 'packages/sdk/shell/src/x.ts', code: `const m = await import('@ap/kernel/host');`, rule: '' },
  { file: 'packages/sdk/shell/src/x.test.tsx', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: 'packages/sdk/components/src/x.test.tsx', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: MENU, code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: 'no-restricted-imports', token: 'ADR-0076' },
  { file: MENU, code: `const m = await import('@ap/kernel/host');`, rule: 'ap/restricted-import-source', token: 'ADR-0076' },
  { file: 'platform/home/src/pages/x.test.tsx', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: 'no-restricted-imports', token: 'ADR-0076' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: 'no-restricted-imports', token: 'ADR-0076' },
  { file: 'modules/fixture/src/x.ts', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: 'no-restricted-imports', token: 'ADR-0076' },
  { file: 'modules/fixture/src/x.ts', code: `const m = await import('@ap/kernel/host');`, rule: 'ap/restricted-import-source', token: 'ADR-0076' },

  // --- #4934: `@ap/components/host` opens the chart action list to the shell's settings folder only ---
  { file: 'packages/sdk/shell/src/settings/x.ts', code: `import { CHART_ACTIONS } from '@ap/components/host';`, rule: '' },
  { file: 'packages/sdk/shell/src/settings/x.tsx', code: `const m = await import('@ap/components/host');`, rule: '' },
  { file: 'packages/sdk/shell/src/settings/__tests__/x.test.tsx', code: `import { CHART_ACTIONS } from '@ap/components/host';`, rule: '' },
  { file: 'packages/sdk/shell/src/settings/__tests__/x.test.tsx', code: `import { mockEchartsCanvas } from '@ap/components/testing/engines';`, rule: '' },
  { file: 'packages/sdk/shell/src/settings/test-support.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'packages/sdk/shell/src/settings/test-setup.ts', code: `const m = await import('@ap/kernel/testing');`, rule: '' },
  { file: 'packages/sdk/shell/src/settings/__tests__/x.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/settings/x.ts', code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: 'packages/sdk/shell/src/settings/x.ts', code: `import { x } from '@ap/components/src/chart/input/chartKeymap';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/settings/x.ts', code: `import { useQuery } from '@tanstack/react-query';`, rule: 'no-restricted-imports', token: 'query engine' },
  { file: 'packages/sdk/shell/src/frame/x.ts', code: `import { CHART_ACTIONS } from '@ap/components/host';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/frame/x.ts', code: `const m = await import('@ap/components/host');`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/shell/src/frame/__tests__/x.test.tsx', code: `import { CHART_ACTIONS } from '@ap/components/host';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `import { CHART_ACTIONS } from '@ap/components/host';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `const m = await import('@ap/components/host');`, rule: 'ap/restricted-import-source' },

  // --- app mock-server carve-out / D2 (29-36) ---
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/links/url-contract.test.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/links/return-to.test.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  // #153: the composition root carries no mock — mock-server, menu /mock and ./dev live in src/dev/** only.
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { equipmentMock } from '@ap/menu-equipment/mock';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/menu-equipment/mock');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { DevTools } from './dev/DevTools';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/main.tsx', code: `import './dev';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('./dev/mock-assembly');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { createAssembly } from '#platform-assembly';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from './devices';`, rule: '' },
  // #153 review P3-2: Vite root-absolute /src/dev and case variants are banned too, static and dynamic.
  { file: 'apps/platform-web/src/main.tsx', code: `import '/src/dev/DevTools';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('/src/dev/mock-assembly');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from './DEV/x';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('./DEV/x');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '/src/devices';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { DevTools } from './dev/DevTools';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  // #153 follow-up: the conformance test reads MOCK_ENDPOINTS from the mock assembly — that exact module only.
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `import { MOCK_ENDPOINTS } from '../../dev/mock-assembly';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `import { DevTools } from '../../dev/DevTools';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `import { x } from '../../dev/mock-assembly.tsx';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `await import('../../dev/DevTools');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/__tests__/links/url-contract.test.ts', code: `import { MOCK_ENDPOINTS } from '../../dev/mock-assembly';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/__tests__/query/published-metrics.test.ts', code: `import { x } from '../../dev/DevTools';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/dev/mock-assembly.tsx', code: `import { equipmentMock } from '@ap/menu-equipment/mock';`, rule: '' },
  { file: 'apps/platform-web/src/dev/mock-assembly.tsx', code: `import { DevTools } from './DevTools';`, rule: '' },
  { file: 'apps/platform-web/src/dev/DevTools.tsx', code: `import { x } from '@ap/mock-server';`, rule: '' },
  // #4493: in the ability suite each entry is open only to the files that need it. A test menu gets none of them.
  { file: 'apps/platform-web/src/dev/__tests__/abilities/truth.ts', code: `import { generateSyntheticDataset } from '@ap/server-conformance/datasets';`, rule: '' },
  { file: 'apps/platform-web/src/dev/__tests__/abilities/menus/intervalStepsData.ts', code: `import { generateSyntheticDataset } from '@ap/server-conformance/datasets';`, rule: '' },
  { file: 'apps/platform-web/src/dev/__tests__/abilities/test-support.tsx', code: `import { memoryStorage } from '@ap/kernel/testing';`, rule: '' },
  { file: 'apps/platform-web/src/dev/__tests__/abilities/screen.ts', code: `import type { mockEchartsCanvas } from '@ap/components/testing/engines';`, rule: '' },
  { file: 'apps/platform-web/src/dev/__tests__/abilities/abilities.ts', code: `import { generateSyntheticDataset } from '@ap/server-conformance/datasets';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/dev/__tests__/abilities/menus/intervalSteps.tsx', code: `import { generateSyntheticDataset } from '@ap/server-conformance/datasets';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/dev/__tests__/abilities/menus/intervalSteps.tsx', code: `import { memoryStorage } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/dev/__tests__/abilities/menus/intervalSteps.tsx', code: `await import('@ap/components/testing/engines');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/dev/DevTools.tsx', code: `import { generateSyntheticDataset } from '@ap/server-conformance/datasets';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/query/published-metrics.test.ts', code: `import { x } from '@ap/mock-server';`, rule: '' },
  // #1702h: the saved-view assembly test keeps the mock-server exemption plus the app test entries (kernel/host, kernel/testing), and nothing more.
  { file: 'apps/platform-web/src/__tests__/saved-view/saved-view-assembly.test.tsx', code: `import { createLocalSavedViewStore } from '@ap/mock-server';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/saved-view/saved-view-assembly.test.tsx', code: `import { x } from '@ap/kernel/host';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/saved-view/saved-view-assembly.test.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/saved-view/saved-view-assembly.test.tsx', code: `import { mock } from '@ap/menu-home/mock';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/saved-view/saved-view-assembly.test.tsx', code: `await import('@ap/menu-home/mock');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/__tests__/saved-view/saved-view-assembly.test.tsx', code: `import { DevTools } from '../../dev/DevTools';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/__tests__/saved-view/saved-view-assembly.test.tsx', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  // #801, #1659: the viewer's synthetic endpoint data (the menu-topview mock-data subpath) is a dev-assembly and conformance-test import only.
  { file: 'apps/platform-web/src/dev/mock-assembly.tsx', code: `import { eqvMockContext } from '@ap/menu-topview/mock-data';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `import { EQV_MOCK_WINDOW } from '@ap/menu-topview/mock-data';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { eqvMockContext } from '@ap/menu-topview/mock-data';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/menu-topview/mock-data');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { manifests } from '@ap/menu-topview';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/menu-home';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/menu-home/src/index';`, rule: 'no-restricted-imports' },

  // --- composition-root menu subpath allowance (issue #60): main.tsx ONLY ---
  { file: 'apps/platform-web/src/main.tsx', code: `import { LentTrendPanel } from '@ap/menu-hw-time/lent-panels';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { LentTrendPanel } from '@ap/menu-hw-time/lent-panels';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `await import('@ap/menu-hw-time/lent-panels');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-notice-voc/styles.css';`, rule: 'no-restricted-imports' },
  // #145/#153: the server conformance test takes its endpoints from the mock assembly's MOCK_ENDPOINTS, so it no
  // longer reaches a menu `/mock` subpath itself; only src/dev/** does.
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `import { equipmentMock } from '@ap/menu-equipment/mock';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `import { createMockAdapter } from '@ap/mock-server';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/query/endpoint-outcomes.test.tsx', code: `import { MOCK_ENDPOINTS } from '../../dev/mock-assembly';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/query/endpoint-outcomes.test.tsx', code: `import { setEndpointOutcome } from '@ap/mock-server';`, rule: '' },
  // The survey shared by the endpoint outcome files is one exact path; a per-family file reaches the assembly only through it.
  { file: 'apps/platform-web/src/__tests__/query/test-support.tsx', code: `import { MOCK_ENDPOINTS } from '../../dev/mock-assembly';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/query/test-support.tsx', code: `import { createMockAdapter } from '@ap/mock-server';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/query/endpoint-outcomes.hw-time.test.tsx', code: `import { createMockAdapter } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/declarations/message-pairs.test.ts', code: `import { MOCK_ENDPOINTS } from '../../dev/mock-assembly';`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/declarations/message-pairs.test.ts', code: `import { DevTools } from '../../dev/DevTools';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/__tests__/query/menu-query-contract.test.ts', code: `import { createMockAdapter } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/links/url-contract.test.ts', code: `import { equipmentMock } from '@ap/menu-equipment/mock';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `await import('@ap/menu-equipment/mock');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/__tests__/query/published-metrics.test.ts', code: `import { equipmentMock } from '@ap/menu-equipment/mock';`, rule: 'no-restricted-imports' },
  // #145: the conformance kit is adapter-agnostic — contracts only, never the mock it judges, never React.
  { file: 'packages/host/server-conformance/src/x.ts', code: `import { x } from '@ap/contracts';`, rule: '' },
  { file: 'packages/host/server-conformance/src/x.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/server-conformance/src/x.ts', code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/server-conformance/src/x.ts', code: `import React from 'react';`, rule: 'no-restricted-imports' },

  // --- relative package escape (37-41) ---
  { file: MENU, code: `import { x } from '../../../../packages/sdk/contracts/src/url';`, rule: 'ap/no-relative-package-escape' },
  { file: 'platform/home/src/index.ts', code: `import { x } from '../../../analytics/equipment/src/index';`, rule: 'ap/no-relative-package-escape' },
  { file: 'platform/home/src/index.ts', code: `import { x } from '../../dashboard/src/index';`, rule: 'ap/no-relative-package-escape' },
  { file: MENU, code: `import { x } from '../api';`, rule: '' },
  { file: 'packages/sdk/kernel/src/platform.tsx', code: `import { x } from './registry';`, rule: '' },
  { file: 'packages/sdk/kernel/src/platform.tsx', code: `import('../../platform/home/src/index');`, rule: 'ap/no-relative-package-escape' },
  { file: 'packages/sdk/kernel/vitest.config.ts', code: `import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { splitNodeAndJsdomProjects } from '../../../../tooling/test-support/vitest-projects.mjs';`, rule: 'ap/no-relative-package-escape' },
  { file: 'packages/sdk/kernel/vitest.config.ts', code: `import { testLimits } from '../../../tooling/test-support/test-limits.mjs';`, rule: '' },
  { file: 'apps/platform-web/vite.config.ts', code: `import { testLimits } from '../../tooling/test-support/test-limits.mjs';`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { testLimits } from '../../../../tooling/test-support/test-limits.mjs';`, rule: 'ap/no-relative-package-escape' },
  // #5053: the shared test limits are read by a Vitest config directly in the package root (an extra one too) and by the web app's
  // combined Vite/Vitest config. A nested `vite.config.ts` (the pixel fixture builds only) and a source file with such a name stay refused.
  { file: 'packages/sdk/contract-schemas/vitest.endpoints.config.mjs', code: `import { testLimits } from '../../../tooling/test-support/test-limits.mjs';`, rule: '' },
  { file: 'apps/platform-web/src/dev/fixtures/timeline-pixels/vite.config.ts', code: `import { testLimits } from '../../../../../../tooling/test-support/test-limits.mjs';`, rule: 'ap/no-relative-package-escape' },
  { file: 'packages/sdk/kernel/src/vitest.config.ts', code: `import { testLimits } from '../../../../tooling/test-support/test-limits.mjs';`, rule: 'ap/no-relative-package-escape' },

  // --- hand-built query strings in menus (42-55) ---
  { file: MENU, code: `<a href="/equipment?v=1" />`, rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: `<a href={'/equipment?v=1&scopeId=MEM'} />`, rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: '<a href={`/equipment?v=${id}`} />', rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: `<a href={'/equipment' + '?' + 'v=1'} />`, rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: `navigate('/equipment?v=1');`, rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: 'navigate(`/equipment?v=${id}`);', rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: `<a href={linkTo('home')} />`, rule: '' },
  { file: MENU, code: `<a href={r.url} />`, rule: '' },
  { file: MENU, code: `<a href="/equipment" />`, rule: '' },
  { file: MENU, code: `const label = 'Roles & access';`, rule: '' },
  { file: MENU, code: `navigate(linkTo('home'));`, rule: '' },
  { file: MENU, code: `const u = '/equipment?v=1'; <a href={u} />`, rule: '' },
  { file: 'packages/sdk/contracts/src/x.ts', code: `export const q = '?' + params.toString();`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `navigate(pathname + buildQuery(global));`, rule: '' },

  // --- web storage in menus (56-63) ---
  { file: MENU, code: `sessionStorage.getItem('k');`, rule: 'no-restricted-globals' },
  { file: MENU, code: `localStorage.setItem('k', 'v');`, rule: 'no-restricted-globals' },
  { file: MENU, code: `window.sessionStorage.getItem('k');`, rule: 'no-restricted-syntax', token: 'web storage' },
  { file: MENU, code: `globalThis.localStorage.setItem('k', 'v');`, rule: 'no-restricted-syntax', token: 'web storage' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `localStorage.setItem('k', 'v');`, rule: '' },
  { file: 'packages/sdk/shell/src/x.ts', code: `localStorage.getItem('k');`, rule: '' },
  { file: 'packages/sdk/components/src/x.ts', code: `localStorage.setItem('k', 'v');`, rule: '' },
  { file: 'packages/host/mock-server/src/x.ts', code: `localStorage.getItem('k');`, rule: '' },

  // --- location writes and reads (64-73) ---
  { file: MENU, code: `window.location.href = '/x';`, rule: 'no-restricted-syntax', token: 'window.location' },
  { file: MENU, code: `window.location.assign('/x');`, rule: 'no-restricted-syntax', token: 'window.location' },
  { file: MENU, code: `window.location.replace('/x');`, rule: 'no-restricted-syntax', token: 'window.location' },
  { file: MENU, code: `location.href = '/x';`, rule: 'no-restricted-syntax', token: 'window.location' },
  { file: MENU, code: `window.location = '/x';`, rule: 'no-restricted-syntax', token: 'window.location' },
  { file: MENU, code: `void window.location.origin;`, rule: '' },
  { file: MENU, code: `anchor.replace('T', ' ');`, rule: '' },
  { file: MENU, code: `a.href = URL.createObjectURL(blob);`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `window.history.replaceState(null, '', next);`, rule: '' },
  { file: MENU, code: `window?.location?.assign('/x');`, rule: '' },

  // --- F1: dynamic import / import() type / require must obey boundaries ---
  { file: 'platform/home/src/api.test.ts', code: `const m = await import('@ap/mock-server');`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `await import('@ap/shell');`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/contracts/src/x.ts', code: `type X = import('react').ReactNode;`, rule: 'ap/restricted-import-source' },
  { file: MENU, code: `require('@ap/mock-server');`, rule: 'ap/restricted-import-source' },
  { file: MENU, code: `require('../../../../packages/sdk/contracts/src/url');`, rule: 'ap/no-relative-package-escape' },
  { file: 'apps/platform-web/src/main.tsx', code: `import('@ap/mock-server/src/server');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/mock-server');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/api.ts', code: `import('@ap/mock-server/src/server');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/api.ts', code: `await import('@ap/mock-server');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/dev/DevTools.tsx', code: `await import('@ap/mock-server');`, rule: '' },
  { file: MENU, code: `lazy(() => import('./pages/X'));`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `await import('@ap/contracts');`, rule: '' },
  { file: MENU, code: `lazy(() => import('@ap/menu-equipment'));`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `await import('@ap/mock-server');`, rule: 'ap/restricted-import-source' },

  // --- F1: globalThis.location writes ---
  { file: MENU, code: `globalThis.location.href = '/x';`, rule: 'no-restricted-syntax', token: 'window.location' },
  { file: MENU, code: `globalThis.location.assign('/x');`, rule: 'no-restricted-syntax', token: 'window.location' },

  // --- F2: builder input and non-URL text inside href/navigate stay legal ---
  { file: MENU, code: `navigate(ok ? '/a?x=1' : linkTo('home'));`, rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: `navigate(linkTo('home', { page: { q: '왜?' } }));`, rule: '' },
  { file: MENU, code: `<a href={linkTo('home', { page: { q: 'R&D' } })} />`, rule: '' },
  { file: MENU, code: `navigate(confirm('이동할까요?') ? linkTo('home') : linkTo('equipment'));`, rule: '' },

  // --- N1: URL values hidden in ??/||, template substitutions, satisfies ---
  { file: MENU, code: `navigate((preferred ? '/equipment?x=1' : null) ?? linkTo('home'));`, rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: 'navigate(`/equipment${ok ? \'?x=1\' : \'\'}`);', rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: `navigate('/equipment?x=1' satisfies string);`, rule: 'ap/no-hand-built-url', token: 'query string' },
  { file: MENU, code: 'navigate(`${linkTo(\'home\')}`);', rule: '' },
  { file: MENU, code: `navigate(ok && linkTo('home'));`, rule: '' },
  { file: MENU, code: `navigate(linkTo('home') ?? linkTo('equipment'));`, rule: '' },

  // --- N2: relative sources in TS import type / import-equals escape ---
  { file: MENU, code: `type X = typeof import('../../../../../packages/host/mock-server/src/index');`, rule: 'ap/no-relative-package-escape' },
  { file: MENU, code: `import x = require('../../../../../packages/host/mock-server/src/index');`, rule: 'ap/no-relative-package-escape' },
  { file: MENU, code: `type X = typeof import('../api');`, rule: '' },

  // --- menu mock handlers and composition-root registration (#113) ---
  { file: 'platform/home/src/mock/handlers.ts', code: `import { x } from '@ap/mock-server';`, rule: '' },
  { file: 'platform/home/src/mock/handlers.ts', code: `await import('@ap/mock-server');`, rule: '' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import type { X } from '@ap/contracts';`, rule: '' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { x } from '../endpoints';`, rule: '' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { x } from './sibling';`, rule: '' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { x } from '@ap/mock-server/src/x';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/mock/handlers.ts', code: `await import('@ap/mock-server/src/x');`, rule: 'ap/restricted-import-source' },
  { file: MENU, code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports', token: 'src/mock/**' },
  { file: MENU, code: `await import('@ap/mock-server');`, rule: 'ap/restricted-import-source', token: 'src/mock/**' },

  { file: MENU, code: `import { x } from '../mock/handlers';`, rule: 'ap/no-menu-mock-import', token: '@ap/menu-home/mock' },
  { file: MENU, code: `import { x } from '../mock';`, rule: 'ap/no-menu-mock-import' },
  { file: MENU, code: `await import('../mock/handlers');`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/index.ts', code: `export { x } from './mock';`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/pages/deep/New.tsx', code: `import { x } from '../../mock/y';`, rule: 'ap/no-menu-mock-import' },
  { file: MENU, code: `require('../mock/x');`, rule: 'ap/no-menu-mock-import' },
  { file: MENU, code: `type X = typeof import('../mock/x');`, rule: 'ap/no-menu-mock-import' },
  // src/mock/** cannot import react (denyReact), and relative imports there are
  // allowlisted (fix round 2): `../api` is rejected wholesale.
  { file: 'platform/home/src/mock/a.ts', code: `import React from 'react';`, rule: 'no-restricted-imports', token: 'react' },

  { file: 'apps/platform-web/src/main.tsx', code: `import { mock } from '@ap/menu-home/mock';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/menu-home/mock');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/dev/DevTools.tsx', code: `import { mock } from '@ap/menu-home/mock';`, rule: '' },
  { file: 'apps/platform-web/src/dev/DevTools.tsx', code: `await import('@ap/menu-home/mock');`, rule: '' },
  { file: 'apps/platform-web/src/__tests__/query/published-metrics.test.ts', code: `import { mock } from '@ap/menu-home/mock';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/query/published-metrics.test.ts', code: `await import('@ap/menu-home/mock');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { mock } from '@ap/menu-home/mock';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { mock } from '@ap/menu-home/mock/deep';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/menu-home/mock/deep');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { mock } from '@ap/menu-home/src/mock';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/menu-home/src/mock');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-home/mocks';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `import { mock } from '@ap/menu-analytics/mock';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `await import('@ap/menu-analytics/mock');`, rule: 'ap/restricted-import-source' },

  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/menu-home/launcher';`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `await import('@ap/menu-home/launcher');`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/menu-home/launcher/x';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `await import('@ap/menu-home/launcher/x');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/menu-home/src/launcher';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `await import('@ap/menu-home/src/launcher');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/menu-analytics/launcher';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `await import('@ap/menu-analytics/launcher');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-home/launcher';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/menu-home/launcher');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/dev/DevTools.tsx', code: `import { x } from '@ap/menu-home/launcher';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/dev/DevTools.tsx', code: `await import('@ap/menu-home/launcher');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/menus.test.ts', code: `import { x } from '@ap/menu-home/launcher';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.test.ts', code: `await import('@ap/menu-home/launcher');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/pages/Other.tsx', code: `import { x } from '@ap/menu-home/launcher';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/pages/Other.tsx', code: `await import('@ap/menu-home/launcher');`, rule: 'ap/restricted-import-source' },
  { file: 'menus/mars/analytics/src/pages/Other.tsx', code: `import { x } from '@ap/menu-home/launcher';`, rule: 'no-restricted-imports' },
  { file: 'menus/mars/analytics/src/pages/Other.tsx', code: `await import('@ap/menu-home/launcher');`, rule: 'ap/restricted-import-source' },

  // --- fix round 2 / P2: mock handler relative-import allowlist ---
  // A file under src/mock/** may relatively import only src/mock/** and this menu's src/endpoints.
  { file: 'platform/home/src/mock/a.ts', code: `import { x } from '../api';`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `import { x } from '../index';`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `export { x } from '../api';`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `export * from '../index';`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `await import('../index');`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `require('../index');`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `type X = typeof import('../api');`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `import x = require('../api');`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `import { x } from '../../package.json';`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `import { x } from '../styles.css';`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/a.ts', code: `import { x } from './b';`, rule: '' },
  { file: 'platform/home/src/mock/a.ts', code: `import { x } from '../endpoints';`, rule: '' },
  // #127 closed the temporary step-5 allowance: mock handlers no longer reach into pages.
  { file: 'platform/home/src/mock/a.ts', code: `import { x } from '../pages/x';`, rule: 'ap/no-menu-mock-import' },
  { file: 'platform/home/src/mock/deep/b.ts', code: `import { x } from '../../endpoints';`, rule: '' },

  // --- generated menu-query scaffold is lint-clean as generated (#126) ---
  // The exact import surface gen-menu emits: endpoints.ts → contracts only;
  // src/mock/index.ts → mock-server + own ../endpoints; page → kernel/components + own
  // ../endpoints (never mock). The generator test pins the same set textually.
  { file: 'platform/home/src/endpoints.ts', code: `import { defineEndpoint } from '@ap/contracts';`, rule: '' },
  { file: 'platform/home/src/endpoints.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  {
    file: 'platform/home/src/mock/index.ts',
    code: [
      `import { defineMockEndpoint, type AnyMockEndpoint } from '@ap/mock-server';`,
      `import { sampleEndpoint } from '../endpoints';`,
      `export const homeMock: readonly AnyMockEndpoint[] = [defineMockEndpoint(sampleEndpoint, { handle: () => ({ ready: true }) })];`,
    ].join('\n'),
    rule: '',
  },
  {
    file: 'platform/home/src/pages/Sample.tsx',
    code: [
      `import { useI18n, useMenuQuery } from '@ap/kernel';`,
      `import { PlatformPage, QueryView } from '@ap/components';`,
      `import { sampleEndpoint } from '../endpoints';`,
      `export default function SampleScreen() { return <PlatformPage />; }`,
    ].join('\n'),
    rule: '',
  },
  { file: 'platform/home/src/pages/Sample.tsx', code: `import { sampleMock } from '../mock';`, rule: 'ap/no-menu-mock-import' },
  // --- #154: the real-server adapter is contracts-only and reaches the app through src/real/** only ---
  { file: 'packages/host/http-adapter/src/x.ts', code: `import { PortError } from '@ap/contracts';`, rule: '' },
  { file: 'packages/host/http-adapter/src/x.ts', code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/http-adapter/src/x.ts', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/http-adapter/src/x.ts', code: `import type { ReactNode } from 'react';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/mock-server/src/x.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'packages/host/server-conformance/src/x.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/mock/handlers.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports', token: 'src/real' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports', token: 'src/real' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/http-adapter');`, rule: 'ap/restricted-import-source', token: 'src/real' },
  { file: 'apps/platform-web/src/menus.test.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/dev/mock-assembly.tsx', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/dev/mock-assembly.tsx', code: `await import('@ap/http-adapter');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/__tests__/query/server-conformance.test.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/__tests__/query/published-metrics.test.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/scripts/menu-declaration-snapshot.ts', code: `import { menuDeclarationSnapshotPlugin } from '@ap/contracts/build';`, rule: '' },
  { file: 'apps/platform-web/scripts/__tests__/menu-declaration-snapshot.test.ts', code: `import { menuDeclarationSnapshotPlugin } from '@ap/contracts/build';`, rule: '' },
  { file: 'apps/platform-web/src/x.ts', code: `import { menuDeclarationSnapshotPlugin } from '@ap/contracts/build';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/real/http-assembly.tsx', code: `import { bootstrapHttpAdapter } from '@ap/http-adapter';`, rule: '' },
  { file: 'apps/platform-web/src/real/http-assembly.tsx', code: `const m = await import('@ap/http-adapter');`, rule: '' },
  { file: 'apps/platform-web/src/real/deep/x.ts', code: `import { bootstrapHttpAdapter } from '@ap/http-adapter';`, rule: '' },
  { file: 'apps/platform-web/src/real/__tests__/http-assembly.test.tsx', code: `import { bootstrapHttpAdapter } from '@ap/http-adapter';`, rule: '' },
  { file: 'apps/platform-web/src/real/__tests__/http-assembly.test.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: 'apps/platform-web/src/real/http-assembly.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/real/http-assembly.tsx', code: `import { x } from '@ap/http-adapter/src/index';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/real/http-assembly.tsx', code: `await import('@ap/http-adapter/src/index');`, rule: 'ap/restricted-import-source' },
  // The production assembly stays free of mock and dev code (ADR-0009).
  { file: 'apps/platform-web/src/real/http-assembly.tsx', code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/real/http-assembly.tsx', code: `import { DevTools } from '../dev/DevTools';`, rule: 'no-restricted-imports', token: 'ADR-0009' },
  { file: 'apps/platform-web/src/real/http-assembly.tsx', code: `await import('../dev/mock-assembly');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/realm/x.ts', code: `import { x } from '@ap/http-adapter';`, rule: 'no-restricted-imports' },
];

// No platform package imports feature packages any more: the design system moved into @ap/ui (ADR-0046, #441), @ap/ui included.
// Exercise the root entry and deep imports through both static and dynamic syntax in each platform layer.
const FEATURE_BOUNDARY_FILES = [
  'packages/sdk/ui/src/x.ts',
  'packages/sdk/kernel/src/x.ts',
  'packages/sdk/components/src/x.ts',
  'packages/sdk/shell/src/x.ts',
  MENU,
  'apps/platform-web/src/menus.ts',
  'apps/platform-web/src/main.tsx',
];

for (const file of FEATURE_BOUNDARY_FILES) {
  rows.push(
  );
}

// Rule 8 exception (ADR-0071): the bridge menu imports exactly @ap/feature-screens/global-screens and its /core subpath; every other menu still cannot.
const BRIDGE = 'platform/my-activity/src/pages/x.tsx';
const GLOBAL_SCREENS = '@ap/feature-screens/global-screens';
const GLOBAL_SCREENS_CORE = '@ap/feature-screens/global-screens/core';
const SCOPE_PICKER = '@ap/feature-screens/operator-screens/scope-picker';
const OPERATOR_DASHBOARD = '@ap/feature-screens/operator-screens/dashboard';
rows.push(
  { file: BRIDGE, code: `import { InboxPanel } from '${GLOBAL_SCREENS}';`, rule: '' },
  { file: BRIDGE, code: `void import('${GLOBAL_SCREENS}');`, rule: '' },
  { file: BRIDGE, code: `import { InboxPanel } from '${GLOBAL_SCREENS_CORE}';`, rule: '' },
  { file: BRIDGE, code: `void import('${GLOBAL_SCREENS_CORE}');`, rule: '' },
  { file: BRIDGE, code: `import { ManagedSystemScopeControl } from '${SCOPE_PICKER}';`, rule: '' },
  { file: BRIDGE, code: `void import('${SCOPE_PICKER}');`, rule: '' },
  { file: MENU, code: `import { ManagedSystemScopeControl } from '${SCOPE_PICKER}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: MENU, code: `void import('${SCOPE_PICKER}');`, rule: 'ap/restricted-import-source', token: '@ap/ui' },
  { file: MENU, code: `import { InboxPanel } from '${GLOBAL_SCREENS_CORE}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: MENU, code: `import { InboxPanel } from '${GLOBAL_SCREENS}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: MENU, code: `void import('${GLOBAL_SCREENS}');`, rule: 'ap/restricted-import-source', token: '@ap/ui' },
  // The operator dashboard entry (#759): a bridge menu may import it, a non-bridge menu and the feature-bridge runtime's eager code may not.
  { file: BRIDGE, code: `import { DashboardScreen } from '${OPERATOR_DASHBOARD}';`, rule: '' },
  { file: BRIDGE, code: `void import('${OPERATOR_DASHBOARD}');`, rule: '' },
  { file: MENU, code: `import { DashboardScreen } from '${OPERATOR_DASHBOARD}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: MENU, code: `void import('${OPERATOR_DASHBOARD}');`, rule: 'ap/restricted-import-source', token: '@ap/ui' },
  { file: `${'packages/feature/bridge/src'}/feature/session.ts`, code: `import { x } from '${OPERATOR_DASHBOARD}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
);
// The operator VOC entries (#761): the feature VOC bridge menu may import them (static and dynamic); a non-bridge menu and the feature-bridge runtime's eager code may not.
const FEATURE_VOC = 'platform/voc/src/pages/x.tsx';
// The entry list is `packages/feature/screens/package.json` `exports` (one list, #1640): adding an entry there adds its rows here.
for (const source of featureBridgeEntrySources().filter((entry) => entry.startsWith('@ap/feature-screens/operator-screens/'))) {
  rows.push(
    { file: FEATURE_VOC, code: `import { x } from '${source}';`, rule: '' },
    { file: FEATURE_VOC, code: `void import('${source}');`, rule: '' },
    { file: MENU, code: `import { x } from '${source}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
    { file: MENU, code: `void import('${source}');`, rule: 'ap/restricted-import-source', token: '@ap/ui' },
    { file: `${'packages/feature/bridge/src'}/feature/session.ts`, code: `import { x } from '${source}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  );
}
for (const source of ['@ap/feature-screens', '@ap/feature-screens/src/main', '@ap/feature-screens/global-screens/FeatureScreenRoot', '@ap/feature-shared']) {
  rows.push(
    { file: BRIDGE, code: `import { x } from '${source}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
    { file: BRIDGE, code: `void import('${source}');`, rule: 'ap/restricted-import-source', token: '@ap/ui' },
  );
}

// `@ap/feature-bridge` (ADR-0071, ADR-0081): bridge runtime, importable by bridge menus (root) and the app; `/core` only, lazy pages may see the screen barrel.
const FEATURE_PKG = 'packages/feature/bridge/src';
for (const source of ['@ap/kernel', '@ap/components', '@ap/ui', '@ap/contracts']) {
  rows.push({ file: `${FEATURE_PKG}/feature/session.ts`, code: `import { x } from '${source}';`, rule: '' });
}
rows.push(
  { file: `${FEATURE_PKG}/feature/session.ts`, code: `import { x } from '${GLOBAL_SCREENS_CORE}';`, rule: '' },
  { file: `${FEATURE_PKG}/feature/session.ts`, code: `void import('${GLOBAL_SCREENS_CORE}');`, rule: '' },
  { file: `${FEATURE_PKG}/feature/session.ts`, code: `import { x } from '${GLOBAL_SCREENS}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: `${FEATURE_PKG}/home-todo-slot.tsx`, code: `import { x } from '${GLOBAL_SCREENS}';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: `${FEATURE_PKG}/home-todo-slot.tsx`, code: `void import('${GLOBAL_SCREENS}');`, rule: 'ap/restricted-import-source', token: '@ap/ui' },
  { file: `${FEATURE_PKG}/pages/HomeTodo.tsx`, code: `import { HomeTodoPanel } from '${GLOBAL_SCREENS}';`, rule: '' },
  // The notifications panel entry: only a lazy page (and a bridge menu) may import it, never the eagerly loaded slot.
  { file: `${FEATURE_PKG}/pages/RecentInbox.tsx`, code: `import { InboxPanel } from '@ap/feature-screens/global-screens/inbox-panel';`, rule: '' },
  { file: `${FEATURE_PKG}/notifications-slot.tsx`, code: `import { InboxPanel } from '@ap/feature-screens/global-screens/inbox-panel';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: `${FEATURE_PKG}/notifications-slot.tsx`, code: `void import('@ap/feature-screens/global-screens/inbox-panel');`, rule: 'ap/restricted-import-source', token: '@ap/ui' },
  { file: MENU, code: `import { InboxPanel } from '@ap/feature-screens/global-screens/inbox-panel';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: `${FEATURE_PKG}/feature/session.ts`, code: `import { x } from '@ap/feature-screens/global-screens/FeatureScreenRoot';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: `${FEATURE_PKG}/feature/session.ts`, code: `import { x } from '@ap/shell';`, rule: 'no-restricted-imports' },
  { file: `${FEATURE_PKG}/feature/session.ts`, code: `import { x } from '@ap/menu-home';`, rule: 'no-restricted-imports' },
  { file: `${FEATURE_PKG}/feature/session.ts`, code: `import { x } from '@ap/mock-server';`, rule: 'no-restricted-imports' },
  // A bridge menu imports the bridge root; a non-bridge menu, and every layer below the menus, may not.
  { file: BRIDGE, code: `import { featureQueryClient } from '@ap/feature-bridge';`, rule: '' },
  { file: MENU, code: `import { featureQueryClient } from '@ap/feature-bridge';`, rule: 'no-restricted-imports' },
  { file: MENU, code: `void import('@ap/feature-bridge');`, rule: 'ap/restricted-import-source' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { featureQueryClient } from '@ap/feature-bridge';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/components/src/x.ts', code: `import { featureQueryClient } from '@ap/feature-bridge';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { featureQueryClient } from '@ap/feature-bridge';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/ui/src/x.ts', code: `import { featureQueryClient } from '@ap/feature-bridge';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/contracts/src/x.ts', code: `import { featureQueryClient } from '@ap/feature-bridge';`, rule: 'no-restricted-imports' },
  // Bridge subpaths: only the app's main.tsx (slots), and bridge-menu tests (slots and lazy pages); production menu files see the root only.
  { file: BRIDGE, code: `import { setFeatureApi } from '@ap/feature-bridge/feature-api';`, rule: 'no-restricted-imports' },
  { file: 'platform/my-activity/src/pages/x.test.tsx', code: `import { setFeatureApi } from '@ap/feature-bridge/feature-api';`, rule: '' },
  { file: 'platform/my-activity/src/pages/x.test.tsx', code: `import HomeTodo from '@ap/feature-bridge/home-todo-page';`, rule: '' },
  { file: 'platform/my-activity/src/pages/x.test.tsx', code: `import { x } from '@ap/feature-bridge/src/feature-api';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { featureQueryClient } from '@ap/feature-bridge';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/feature-bridge/home-todo-page';`, rule: 'no-restricted-imports' },
);

// FEA-6: feature internals must be reached through declared public entries.
for (const file of ['nav-counts.tsx', 'pages/SavedViews.tsx']) {
  rows.push(
    { file: `${FEATURE_PKG}/${file}`, code: `import { x } from '@/lib/api/nav';`, rule: 'no-restricted-imports' },
    { file: `${FEATURE_PKG}/${file}`, code: `void import('@/lib/api/nav');`, rule: 'ap/restricted-import-source' },
    { file: `${FEATURE_PKG}/${file}`, code: `import { x } from '../../../../../../packages/feature/screens/src/lib/api/nav';`, rule: 'ap/no-relative-package-escape' },
  );
}

// A bridge menu's src/mock/** tests keep the mock policy (contracts + mock-server only): the bridge test-entry override must not replace it.
const BRIDGE_MOCK_TEST = 'platform/my-activity/src/mock/x.test.ts';
rows.push(
  { file: BRIDGE_MOCK_TEST, code: `import { x } from '@ap/mock-server';`, rule: '' },
  { file: BRIDGE_MOCK_TEST, code: `await import('@ap/mock-server');`, rule: '' },
  { file: BRIDGE_MOCK_TEST, code: `import type { X } from '@ap/contracts';`, rule: '' },
  { file: BRIDGE_MOCK_TEST, code: `import React from 'react';`, rule: 'no-restricted-imports' },
  { file: BRIDGE_MOCK_TEST, code: `void import('react');`, rule: 'ap/restricted-import-source' },
  { file: BRIDGE_MOCK_TEST, code: `import { x } from '@ap/kernel';`, rule: 'no-restricted-imports' },
  { file: BRIDGE_MOCK_TEST, code: `void import('@ap/kernel');`, rule: 'ap/restricted-import-source' },
  { file: BRIDGE_MOCK_TEST, code: `import { x } from '@ap/feature-bridge';`, rule: 'no-restricted-imports' },
  { file: BRIDGE_MOCK_TEST, code: `void import('@ap/feature-bridge');`, rule: 'ap/restricted-import-source' },
  { file: BRIDGE_MOCK_TEST, code: `import { x } from '@ap/feature-screens/global-screens';`, rule: 'no-restricted-imports' },
  { file: BRIDGE_MOCK_TEST, code: `void import('@ap/feature-screens/global-screens');`, rule: 'ap/restricted-import-source' },
);

// The screen API slot (feature-api) is main.tsx-only.
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { setFeatureApi } from '@ap/feature-bridge/feature-api';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `void import('@ap/feature-bridge/feature-api');`, rule: '' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { setFeatureApi } from '@ap/feature-bridge/feature-api';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/feature-bridge/src/feature-api';`, rule: 'no-restricted-imports' },
);

// The notifications slot is main.tsx-only as well (#652); `src/slots.ts` receives the value as a parameter.
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { notificationsSlot } from '@ap/feature-bridge/notifications-slot';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `void import('@ap/feature-bridge/notifications-slot');`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { notificationsSlot } from '@ap/feature-bridge/notifications-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { notificationsSlot } from '@ap/feature-bridge/notifications-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/feature-bridge/src/notifications-slot';`, rule: 'no-restricted-imports' },
  { file: 'platform/my-activity/src/feature/test-support.tsx', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
);

// The VOC compose slot is main.tsx-only too (#656); `src/slots.ts` receives the value as a parameter.
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { vocComposeSlot } from '@ap/feature-bridge/voc-compose-slot';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { vocComposeSlot } from '@ap/feature-bridge/voc-compose-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/feature-bridge/src/voc-compose-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { accessRequestSlot } from '@ap/feature-bridge/access-request-slot';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { accessRequestSlot } from '@ap/feature-bridge/access-request-slot';`, rule: 'no-restricted-imports' },
);

// Improvement assignments enter home only through the app composition root (#1328 e2).
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-improvement-items/home-todo-slot';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/menu-improvement-items/home-todo-slot');`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { x } from '@ap/menu-improvement-items/home-todo-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/slots.ts', code: `await import('@ap/menu-improvement-items/home-todo-slot');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/pages/Home.tsx', code: `import { x } from '@ap/menu-improvement-items/home-todo-slot';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/pages/Home.tsx', code: `await import('@ap/menu-improvement-items/home-todo-slot');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-improvement-items/home-todo-slot/x';`, rule: 'no-restricted-imports' },
);

// Analysis actions are injected only by the app composition root (#1408).
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-improvement-items/analysis-actions';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `await import('@ap/menu-improvement-items/analysis-actions');`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { x } from '@ap/menu-improvement-items/analysis-actions';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/slots.ts', code: `await import('@ap/menu-improvement-items/analysis-actions');`, rule: 'ap/restricted-import-source' },
  { file: 'platform/home/src/pages/Home.tsx', code: `import { x } from '@ap/menu-improvement-items/analysis-actions';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/pages/Home.tsx', code: `await import('@ap/menu-improvement-items/analysis-actions');`, rule: 'ap/restricted-import-source' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-improvement-items/analysis-actions/x';`, rule: 'no-restricted-imports' },
);

// The Round tab (#1475): the app joins menu-log-analysis's body to menu-log-models's slot in main.tsx only; the menus never import each other, and no other app file or subpath is open.
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { RoundSourceView } from '@ap/menu-log-analysis/view';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { setRoundSourceView } from '@ap/menu-log-models/round-source-slot';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { RoundSourceView } from '@ap/menu-log-analysis/view';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { setRoundSourceView } from '@ap/menu-log-models/round-source-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-log-analysis/src/view';`, rule: 'no-restricted-imports' },
  { file: 'menus/log-dev/log-models/src/pages/LifecyclePage.tsx', code: `import { RoundSourceView } from '@ap/menu-log-analysis/view';`, rule: 'no-restricted-imports' },
  { file: 'menus/log-dev/log-analysis/src/view.tsx', code: `import { setRoundSourceView } from '@ap/menu-log-models/round-source-slot';`, rule: 'no-restricted-imports' },
);
// The model profile Top View (#1656): the app joins EV's read-only body to menu-log-knowledge's slot in main.tsx only (the second ADR-0128 slot).
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { ModelTopView } from '@ap/menu-topview/model-topview';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { setModelTopView } from '@ap/menu-log-knowledge/model-topview-slot';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { setModelTopView } from '@ap/menu-log-knowledge/model-topview-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-log-knowledge/src/model-topview-slot';`, rule: 'no-restricted-imports' },
  { file: 'menus/log-dev/log-models/src/pages/LifecyclePage.tsx', code: `import { setModelTopView } from '@ap/menu-log-knowledge/model-topview-slot';`, rule: 'no-restricted-imports' },
  { file: 'menus/log-dev/log-models/src/pages/LifecyclePage.tsx', code: `import { ModelTopView } from '@ap/menu-topview/model-topview';`, rule: 'no-restricted-imports' },
);
// The queue VF item view (#3809): the app joins menu-log-models's view to the two queue slots in main.tsx only (the third ADR-0128 join).
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { VfItemView } from '@ap/menu-log-models/vf-item-view';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { setVfItemView } from '@ap/menu-log-cross/vf-item-slot';`, rule: '' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { setVfItemView } from '@ap/menu-log-my-work/vf-item-slot';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { VfItemView } from '@ap/menu-log-models/vf-item-view';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { setVfItemView } from '@ap/menu-log-cross/vf-item-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { setVfItemView } from '@ap/menu-log-my-work/vf-item-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-log-cross/src/vf-item-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/menu-log-my-work/src/vf-item-slot';`, rule: 'no-restricted-imports' },
  { file: 'menus/log-dev/log-models/src/pages/LifecyclePage.tsx', code: `import { setVfItemView } from '@ap/menu-log-cross/vf-item-slot';`, rule: 'no-restricted-imports' },
  { file: 'menus/log-dev/log-cross/src/pages/DefectsPage.tsx', code: `import { VfItemView } from '@ap/menu-log-models/vf-item-view';`, rule: 'no-restricted-imports' },
  { file: 'menus/log-dev/log-my-work/src/pages/MyQueuePage.tsx', code: `import { VfItemView } from '@ap/menu-log-models/vf-item-view';`, rule: 'no-restricted-imports' },
  { file: 'menus/log-dev/log-my-work/src/pages/MyQueuePage.tsx', code: `import { setVfItemView } from '@ap/menu-log-cross/vf-item-slot';`, rule: 'no-restricted-imports' },
);
describe('Log Dev start board review source', () => {
  it.each([
    ['@ap/menu-log-models/start-board-review-slot', 'setStartBoardReviewSource', 'menus/log-dev/log-my-work/src/index.ts'],
    ['@ap/menu-log-my-work/start-board-review', 'startBoardReviewSource', 'menus/log-dev/log-models/src/index.ts'],
  ])('joins %s only at the platform composition root', async (source, binding, otherMenu) => {
    const statement = `import { ${binding} } from '${source}';`;
    const composition = await lint('apps/platform-web/src/main.tsx', statement);
    expect(composition.some(message => message.ruleId === 'no-restricted-imports')).toBe(false);
    for (const file of [otherMenu, 'apps/platform-web/src/slots.ts']) {
      const blocked = await lint(file, statement);
      expect(blocked.some(message => message.ruleId === 'no-restricted-imports')).toBe(true);
    }
  });
});

// The home 내 할 일 slot is main.tsx-only too (#657); `src/slots.ts` receives the value as a parameter.
rows.push(
  { file: 'apps/platform-web/src/main.tsx', code: `import { homeTodoSlot } from '@ap/feature-bridge/home-todo-slot';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { homeTodoSlot } from '@ap/feature-bridge/home-todo-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/feature-bridge/src/home-todo-slot';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { scopeControlSlot } from '@ap/feature-bridge/scope-control';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { scopeControlSlot } from '@ap/feature-bridge/scope-control';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/feature-bridge/src/scope-control';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { navCountsSlot } from '@ap/feature-bridge/nav-counts';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { navCountsSlot } from '@ap/feature-bridge/nav-counts';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/feature-bridge/src/nav-counts';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { savedViewsSlot } from '@ap/feature-bridge/saved-views';`, rule: '' },
  { file: 'apps/platform-web/src/slots.ts', code: `import { savedViewsSlot } from '@ap/feature-bridge/saved-views';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { x } from '@ap/feature-bridge/src/saved-views';`, rule: 'no-restricted-imports' },
);

// The feature-bridge menu test harness (#951): `kernel/testing` for exactly `packages/feature/bridge/src/testing.tsx`; `@ap/feature-bridge/testing` for bridge-menu test and test-support files only.
rows.push(
  { file: `${FEATURE_PKG}/testing.tsx`, code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: `${FEATURE_PKG}/testing.tsx`, code: `const m = await import('@ap/kernel/testing');`, rule: '' },
  { file: `${FEATURE_PKG}/feature/FeatureScreenPage.tsx`, code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: `${FEATURE_PKG}/feature/FeatureScreenPage.tsx`, code: `const m = await import('@ap/kernel/testing');`, rule: 'ap/restricted-import-source' },
  { file: `${FEATURE_PKG}/index.ts`, code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'platform/voc/src/test-support.tsx', code: `import { createFeatureMenuHarness } from '@ap/feature-bridge/testing';`, rule: '' },
  { file: 'platform/voc/src/pages/x.test.tsx', code: `import { createFeatureMenuHarness } from '@ap/feature-bridge/testing';`, rule: '' },
  { file: 'platform/voc/src/pages/x.test.tsx', code: `const m = await import('@ap/feature-bridge/testing');`, rule: '' },
  { file: 'platform/voc/src/pages/FeatureInbox.tsx', code: `import { createFeatureMenuHarness } from '@ap/feature-bridge/testing';`, rule: 'no-restricted-imports' },
  { file: 'platform/voc/src/pages/FeatureInbox.tsx', code: `const m = await import('@ap/feature-bridge/testing');`, rule: 'ap/restricted-import-source' },
  { file: BRIDGE, code: `import { createFeatureMenuHarness } from '@ap/feature-bridge/testing';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/pages/x.test.tsx', code: `import { createFeatureMenuHarness } from '@ap/feature-bridge/testing';`, rule: 'no-restricted-imports' },
  { file: 'platform/home/src/test-support.tsx', code: `import { createFeatureMenuHarness } from '@ap/feature-bridge/testing';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/menus.ts', code: `import { createFeatureMenuHarness } from '@ap/feature-bridge/testing';`, rule: 'no-restricted-imports' },
  { file: 'apps/platform-web/src/main.tsx', code: `import { createFeatureMenuHarness } from '@ap/feature-bridge/testing';`, rule: 'no-restricted-imports' },
);

rows.push(
  { file: `${FEATURE_PKG}/feature/FeatureBridge.tsx`, code: `import { useLinkEquipmentSelectionNotice } from '@ap/kernel/host';`, rule: '' },
  { file: `${FEATURE_PKG}/feature/session.ts`, code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: `${FEATURE_PKG}/feature/links.tsx`, code: `import { useHostPlatform } from '@ap/kernel/host';`, rule: '' },
  { file: `${FEATURE_PKG}/feature/__tests__/session.test.tsx`, code: `vi.mock('@ap/kernel/host', () => ({}));`, rule: '' },
  { file: `${FEATURE_PKG}/feature/FeatureScreenPage.tsx`, code: `import { useLinkEquipmentSelectionNotice } from '@ap/kernel/host';`, rule: 'no-restricted-imports', token: 'ADR-0076' },
);

rows.push(
  { file: 'packages/sdk/ui/src/x.ts', code: `import { x } from '@ap/feature-shared';`, rule: 'no-restricted-imports', token: '@ap/ui' },
  { file: 'packages/sdk/ui/src/x.ts', code: `void import('@ap/feature-shared');`, rule: 'ap/restricted-import-source', token: '@ap/ui' },
);

// #228 design-system rules (options mirror feature .oxlintrc.json). Shared components may style their own markup
// but not restyle a primitive they import (#236 review).
const COMPONENT_FILE = 'packages/sdk/components/src/X.tsx';
rows.push(
  { file: COMPONENT_FILE, code: `import { Input } from '@ap/ui';\nexport const X = () => <Input className="rounded-pill bg-accent-primary" />;`, rule: 'shadcn/no-restyle' },
  { file: COMPONENT_FILE, code: `export const X = () => <section className="rounded-md bg-surface-card p-3 text-xs" />;`, rule: '' },
  { file: COMPONENT_FILE, code: `import { DialogHeader } from '@ap/ui';\nexport const X = () => <DialogHeader className="px-4" />;`, rule: '' },
  { file: COMPONENT_FILE, code: `import { TabsList } from '@ap/ui';\nexport const X = () => <TabsList className="px-4" />;`, rule: 'shadcn/no-restyle' },
  // ADR-0023 accessibility floor: the control boundary and the aria-disabled look are the only non-layout classes kept.
  { file: COMPONENT_FILE, code: `import { Checkbox } from '@ap/ui';\nexport const X = () => <Checkbox className="border-border-control" />;`, rule: '' },
  { file: COMPONENT_FILE, code: `import { Checkbox } from '@ap/ui';\nexport const X = () => <Checkbox className="border-border-strong" />;`, rule: 'shadcn/no-restyle' },
  { file: COMPONENT_FILE, code: `import { Button } from '@ap/ui';\nexport const X = () => <Button className="aria-disabled:opacity-50 aria-disabled:pointer-events-none" />;`, rule: '' },
  { file: COMPONENT_FILE, code: `import { Button } from '@ap/ui';\nexport const X = () => <Button className="text-xs" />;`, rule: 'shadcn/no-restyle' },
  { file: COMPONENT_FILE, code: `import { DropdownMenuItem } from '@ap/ui';\nexport const X = () => <DropdownMenuItem className="focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring" />;`, rule: '' },
  { file: COMPONENT_FILE, code: `import { DropdownMenuRadioItem } from '@ap/ui';\nexport const X = () => <DropdownMenuRadioItem value="a" className="focus:bg-accent-primary-soft" />;`, rule: 'shadcn/no-restyle' },
  { file: MENU.replace('x.tsx', 'X.tsx'), code: `export const X = () => <div className="w-[320px]" />;`, rule: '' },
  { file: MENU.replace('x.tsx', 'X.tsx'), code: `export const X = () => <div className="text-[12px]" />;`, rule: 'shadcn/no-arbitrary-values' },
  { file: MENU.replace('x.tsx', 'X.tsx'), code: `const TONE = 'text-red-500';\nexport const X = () => <div className={TONE} />;`, rule: 'shadcn/no-raw-colors' },
  // Review follow-up (2026-10-22): class constants in .ts files are checked too (not only .tsx), every UI preset.
  { file: 'platform/home/src/tone.ts', code: `export const TONE = 'text-red-500';`, rule: 'shadcn/no-raw-colors' },
  { file: 'packages/sdk/shell/src/chip.ts', code: `export const CHIP = 'text-[12px]';`, rule: 'shadcn/no-arbitrary-values' },
  { file: 'packages/sdk/components/src/tone.ts', code: `export const TONE = 'bg-red-500';`, rule: 'shadcn/no-raw-colors' },
  { file: 'apps/platform-web/src/tone.ts', code: `export const TONE = 'bg-surface-card text-xs';`, rule: '' },
  { file: 'packages/sdk/shell/src/chip.test.ts', code: `export const CHIP = 'text-[12px]';`, rule: '' },
  { file: 'packages/sdk/ui/src/theme/tokens.generated.ts', code: `export const T = ['text-primary'];`, rule: '' },
  // The --color-* variable shorthand bypasses both color rules; local layout variables stay allowed.
  { file: MENU.replace('x.tsx', 'X.tsx'), code: `export const X = () => <div className="bg-(--color-red-500)" />;`, rule: 'ap/no-color-var-shorthand' },
  { file: 'packages/sdk/shell/src/chip.ts', code: 'export const C = `hover:text-(--color-accent-primary)`;', rule: 'ap/no-color-var-shorthand' },
  { file: 'packages/sdk/shell/src/rail.ts', code: `export const W = 'w-(--rail-width)';`, rule: '' },
  // Radix primitives are wrapped once in @ap/ui (ADR-0046).
  { file: 'packages/sdk/ui/src/x.ts', code: `import * as Dialog from '@radix-ui/react-dialog';\nexport { Dialog };`, rule: '' },
  { file: 'packages/sdk/components/src/x.ts', code: `import * as Dialog from '@radix-ui/react-dialog';\nexport { Dialog };`, rule: 'no-restricted-imports', token: '@radix-ui' },
  { file: 'platform/home/src/x.ts', code: `import { Slot } from '@radix-ui/react-slot';\nexport { Slot };`, rule: 'no-restricted-imports', token: '@radix-ui' },
  // React layers: Rules of Hooks (error) and effect dependencies (error); non-React layers do not load the plugin.
  { file: 'packages/sdk/kernel/src/x.ts', code: `import { useState } from 'react';\nexport function f(on: boolean) { if (on) useState(0); }`, rule: 'react-hooks/rules-of-hooks' },
  { file: MENU.replace('x.tsx', 'X.tsx'), code: `import { useEffect } from 'react';\nexport function X({ n }: { n: number }) { useEffect(() => { void n; }, []); return null; }`, rule: 'react-hooks/exhaustive-deps' },
  { file: 'packages/sdk/contracts/src/x.ts', code: `export function f(on: boolean) { return on; }`, rule: '' },
  // A disable comment that suppresses nothing fails.
  { file: 'packages/sdk/kernel/src/x.ts', code: `// eslint-disable-next-line no-console\nexport const n = 1;`, rule: null, token: 'Unused eslint-disable' },
);

// #1702: the Host assembly package sees contracts, kernel (+ host entry), components, ui and shell only; an assembly injects everything else.
const APP_HOST = 'packages/host/app-host/src/x.ts';
rows.push(
  ...['@ap/feature-bridge', '@ap/menu-home', '@eqv/core', '@ap/mock-server', '@ap/http-adapter'].flatMap((source) => [
    { file: APP_HOST, code: `import { x } from '${source}';`, rule: 'no-restricted-imports' },
    { file: APP_HOST, code: `void import('${source}');`, rule: 'ap/restricted-import-source' },
  ]),
  ...['@ap/contracts', '@ap/kernel', '@ap/kernel/host', '@ap/components', '@ap/ui', '@ap/shell', 'react', 'react-dom/client', 'lucide-react', './local'].map((source) => ({ file: APP_HOST, code: `import { x } from '${source}';`, rule: '' })),
  { file: 'packages/host/app-host/src/x.test.ts', code: `import { testAdapter } from '@ap/kernel/testing';`, rule: '' },
  { file: APP_HOST, code: `import { testAdapter } from '@ap/kernel/testing';`, rule: 'no-restricted-imports' },
  { file: 'packages/sdk/shell/src/x.ts', code: `import { x } from '@ap/app-host';`, rule: 'no-restricted-imports' },
);

// #1640: vi.mock-style calls name a module path like an import, so the boundary rules apply to their first string argument.
const MENU_TEST = 'platform/home/src/pages/x.test.tsx';
const VITEST_CALLEES = ['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock'];
for (const callee of VITEST_CALLEES) {
  rows.push(
    // a deep SDK-private path (the import rule's deep-subpath ban)
    { file: MENU_TEST, code: `vi.${callee}('@ap/components/src/chart/AnalysisChartFrame');`, rule: 'ap/restricted-import-source' },
    // a node_modules path, bare and relative
    { file: MENU_TEST, code: `vi.${callee}('node_modules/echarts/core.js');`, rule: 'ap/restricted-import-source' },
    { file: MENU_TEST, code: `vi.${callee}('./node_modules/echarts/core.js');`, rule: 'ap/restricted-import-source' },
    // a relative path that leaves the package
    { file: MENU_TEST, code: `vi.${callee}('../../../../packages/sdk/contracts/src/url');`, rule: 'ap/no-relative-package-escape' },
    // legal: a public entry, a package outside the layer ban, a same-package relative path
    { file: MENU_TEST, code: `vi.${callee}('@ap/components');`, rule: '' },
    { file: MENU_TEST, code: `vi.${callee}('./Local');`, rule: '' },
    { file: MENU_TEST, code: `vi.${callee}('../x');`, rule: '' },
    // static computed members are the same call
    { file: MENU_TEST, code: `vi['${callee}']('@ap/components/src/chart/AnalysisChartFrame');`, rule: 'ap/restricted-import-source' },
    { file: MENU_TEST, code: `vi['${callee}']('./node_modules/echarts/core.js');`, rule: 'ap/restricted-import-source' },
    { file: MENU_TEST, code: `vi['${callee}']('../../../../packages/sdk/contracts/src/url');`, rule: 'ap/no-relative-package-escape' },
    { file: MENU_TEST, code: 'vi[`${callee}`](\'../../../../packages/sdk/contracts/src/url\');'.replace('${callee}', callee), rule: 'ap/no-relative-package-escape' },
    { file: MENU_TEST, code: `vi['${callee}']('@ap/components');`, rule: '' },
    { file: MENU_TEST, code: `vi['${callee}']('./Local');`, rule: '' },
  );
}
// Not a vitest module call: another object, a member chosen at run time, and a non-string argument are left alone.
rows.push(
  { file: MENU_TEST, code: `vi[name]('@ap/components/src/chart/AnalysisChartFrame');`, rule: '' },
  { file: MENU_TEST, code: `other.mock('@ap/components/src/chart/AnalysisChartFrame');`, rule: '' },
  { file: MENU_TEST, code: `vi.mock(path);`, rule: '' },
);

const NON_NULL_RULE = '@typescript-eslint/no-non-null-assertion';
const NON_NULL_FIXTURE = `const value: string | undefined = 'ok'; value!;`;

// #2180, #2181: production code of the packages whose preset has NON_NULL must narrow; tests may assert fixture invariants.
for (const pkg of ['packages/sdk/kernel', 'packages/sdk/shell', 'packages/host/app-host', 'packages/host/http-adapter', 'apps/platform-web', 'packages/feature/bridge', 'packages/sdk/ui', 'platform/my-activity', 'platform/voc', 'menus/mars/analytics', 'menus/mars/hw-time', 'menus/tools/topview']) {
  rows.push(
    { file: `${pkg}/src/x.ts`, code: NON_NULL_FIXTURE, rule: NON_NULL_RULE },
    { file: `${pkg}/src/x.test.ts`, code: NON_NULL_FIXTURE, rule: '' },
  );
}
// Log Dev production files narrow values and still run the menu import rules.
for (const pkg of ['menus/log-dev/log-models', 'menus/log-dev/log-analysis', 'menus/log-dev/log-knowledge']) {
  rows.push(
    { file: `${pkg}/src/x.ts`, code: NON_NULL_FIXTURE, rule: NON_NULL_RULE },
    { file: `${pkg}/src/x.ts`, code: `import { x } from '@ap/shell';`, rule: 'no-restricted-imports' },
  );
}
rows.push(
  { file: 'menus/mars/hw-time/src/x.ts', code: `import { x } from '@ap/shell';`, rule: 'no-restricted-imports' },
  { file: 'menus/mars/hw-time/src/mock/x.ts', code: NON_NULL_FIXTURE, rule: '' },
  { file: 'menus/mars/hw-time/src/pages/analysis/test-support.tsx', code: NON_NULL_FIXTURE, rule: '' },
  { file: 'menus/log-dev/log-models/src/x.test.ts', code: NON_NULL_FIXTURE, rule: '' },
  { file: 'menus/log-dev/log-models/src/mock/x.ts', code: NON_NULL_FIXTURE, rule: '' },
  { file: 'menus/mars/analytics/src/mock/x.ts', code: NON_NULL_FIXTURE, rule: '' },
  { file: 'menus/bravo/metrics/src/x.ts', code: NON_NULL_FIXTURE, rule: NON_NULL_RULE },
);

describe('Components package non-null assertion coverage', () => {
  it.each([
    { filePath: 'src/table/NewProductionFile.ts', shouldReport: true },
    { filePath: 'src/chart/NextAnalysisItems.tsx', shouldReport: true },
    { filePath: 'src/chart/__tests__/NextAnalysisItems.test.tsx', shouldReport: false },
    { filePath: 'src/chart/__tests__/test-support.ts', shouldReport: false },
    { filePath: 'src/test-setup.ts', shouldReport: false },
    { filePath: 'src/mock/chart.ts', shouldReport: false },
    { filePath: 'src/dock/NewProductionFile.ts', shouldReport: true },
    { filePath: 'src/workspace/NewProductionFile.ts', shouldReport: true },
    { filePath: 'src/table/PlatformDataTable.tsx', shouldReport: true },
    { filePath: 'src/table/PlatformDataTableExtra.tsx', shouldReport: true },
    { filePath: 'src/chart-extra/NewProductionFile.ts', shouldReport: true },
  ])('checks $filePath against the preset', async ({ filePath, shouldReport }) => {
    const eslint = new ESLint({ cwd: path.join(REPO_ROOT, 'packages/sdk/components') });
    const [result] = await eslint.lintText(NON_NULL_FIXTURE, { filePath });
    expect(result?.messages.map(message => message.ruleId)).toEqual(shouldReport ? [NON_NULL_RULE] : []);
  });
});

describe('Log Dev package non-null assertion coverage', () => {
  it.each([
    ['log-analysis', 'src/pages/LogExplorer.tsx', NON_NULL_RULE],
    ['log-analysis', 'src/pages/MissingModelRegistration.tsx', NON_NULL_RULE],
    ['log-knowledge', 'src/pages/items/ItemList.tsx', NON_NULL_RULE],
    ['log-analysis', 'src/pages/x.test.tsx', ''],
    ['log-knowledge', 'src/mock/x.ts', ''],
    ['log-knowledge', 'src/pages/test-support.tsx', ''],
    ['log-knowledge', 'test-setup.ts', ''],
  ])('%s applies the configured rule to %s', async (directory, filePath, rule) => {
    const cwd = path.join(REPO_ROOT, 'menus/log-dev', directory);
    const eslint = new ESLint({ cwd });
    const [result] = await eslint.lintText(NON_NULL_FIXTURE, { filePath });
    expect(result?.messages.map(message => message.ruleId)).toEqual(rule ? [rule] : []);
  });
});

// #2181: instants and numbers print through the Kernel notation or the contracts formatters; the formatter sources are a file allow-list.
const LOCALE = 'ap/no-direct-locale-format';
rows.push(
  { file: 'packages/sdk/kernel/src/x.ts', code: `export const a = new Date(0).toLocaleString();`, rule: LOCALE, token: 'formatListTime' },
  { file: 'packages/sdk/contracts/src/x.ts', code: `export const a = (d: Date) => d.toLocaleDateString() + d['toLocaleTimeString']();`, rule: LOCALE, token: 'formatInstant' },
  { file: 'packages/sdk/components/src/x.ts', code: `export const a = (n: number) => n?.toLocaleString('en-US');`, rule: LOCALE, token: 'formatNumber' },
  { file: 'packages/sdk/ui/src/x.ts', code: `export const a = new Intl.DateTimeFormat('en-US');`, rule: LOCALE, token: 'Intl.DateTimeFormat' },
  { file: 'packages/sdk/shell/src/x.ts', code: `export const a = Intl.DateTimeFormat().resolvedOptions().timeZone;`, rule: LOCALE, token: 'zone lookup' },
  { file: 'packages/sdk/contract-schemas/src/x.ts', code: `export const a = globalThis.Intl.DateTimeFormat('en-US');`, rule: LOCALE },
  { file: 'menus/bravo/metrics/src/x.ts', code: `export const a = 'ko-KR';`, rule: LOCALE, token: "'ko-KR'" },
  { file: 'platform/home/src/pages/x.tsx', code: 'export const a = `ko-KR`;', rule: LOCALE, token: "'ko-KR'" },
  { file: 'platform/voc/src/x.ts', code: `export const a = new Date(0).toLocaleTimeString();`, rule: LOCALE },
  { file: 'menus/tools/topview/src/x.ts', code: `export const a = new Intl.DateTimeFormat('en-CA');`, rule: LOCALE },
  { file: 'packages/feature/bridge/src/x.ts', code: `export const a = new Date(0).toLocaleString();`, rule: LOCALE },
  // Types, other Intl formatters and tests pass; a reasoned disable is the exception for a date-only or wall-clock value.
  { file: 'packages/sdk/components/src/x.ts', code: `export type A = Intl.DateTimeFormatOptions | Intl.DateTimeFormatPart; export const b = new Intl.NumberFormat('en-US');`, rule: '' },
  { file: 'packages/sdk/kernel/src/x.test.ts', code: `export const a = new Date(0).toLocaleString('ko-KR');`, rule: '' },
  { file: 'packages/sdk/components/src/__tests__/support.ts', code: `export const a = new Intl.DateTimeFormat('ko-KR');`, rule: '' },
  { file: 'packages/sdk/ui/src/x.ts', code: `// eslint-disable-next-line ${LOCALE} -- date-only calendar label\nexport const a = new Intl.DateTimeFormat('en-US');`, rule: '' },
  // The allow-list: the formatter sources themselves.
  { file: 'packages/sdk/kernel/src/notation/time.ts', code: `export const a = new Intl.DateTimeFormat('en-US');`, rule: '' },
  { file: 'packages/sdk/contracts/src/values/instant.ts', code: `export const a = new Intl.DateTimeFormat('ko-KR');`, rule: '' },
  { file: 'packages/sdk/contracts/src/values/number.ts', code: `export const a = (n: number) => n.toLocaleString('ko-KR');`, rule: '' },
  { file: 'packages/sdk/components/src/table/zonedInstant.ts', code: `export const a = new Intl.DateTimeFormat('en-US');`, rule: '' },
  { file: 'packages/sdk/components/src/table/other.ts', code: `export const a = new Intl.DateTimeFormat('en-US');`, rule: LOCALE },
);

// #4971: «nobody holds the focus» is asked of the ui package, however the comparison is written.
const RAW_FOCUS = 'ap/no-raw-focus-body';
rows.push(
  { file: 'packages/sdk/components/src/x.ts', code: `export const a = () => document.activeElement === document.body;`, rule: RAW_FOCUS, token: 'isFocusUnclaimed()' },
  { file: 'packages/sdk/ui/src/x.ts', code: `export const a = (e: Element) => e.ownerDocument.body !== e.ownerDocument.activeElement;`, rule: RAW_FOCUS },
  { file: 'packages/sdk/shell/src/x.ts', code: `export const a = (e: Element) => { const { activeElement, body } = e.ownerDocument; return activeElement === body; };`, rule: RAW_FOCUS },
  { file: 'platform/voc/src/x.ts', code: `export const a = () => { const { activeElement: held } = document; return () => held !== document.body; };`, rule: RAW_FOCUS },
  { file: 'menus/bravo/metrics/src/x.ts', code: `export const a = () => { const held = document.activeElement; const last = held; return last === document.body; };`, rule: RAW_FOCUS },
  { file: 'packages/feature/bridge/src/x.ts', code: `export const a = (e?: Element) => e?.ownerDocument.activeElement === e?.ownerDocument.body;`, rule: RAW_FOCUS },
  { file: 'apps/platform-web/src/x.ts', code: `export const a = () => document['activeElement'] == document.body;`, rule: RAW_FOCUS },
  { file: 'menus/mars/hw-time/src/x.ts', code: `export const a = (e: Element) => [e, document.body].includes(document.activeElement as HTMLElement);`, rule: RAW_FOCUS },
  { file: 'platform/voc/src/x.ts', code: `export const a = () => (document.activeElement ?? document.body) === document.body;`, rule: RAW_FOCUS },
  { file: 'packages/host/app-host/src/x.ts', code: `export const a = () => document.activeElement === document.body;`, rule: RAW_FOCUS },
  // A variable that is set again may hold any element.
  { file: 'packages/sdk/components/src/x.ts', code: `export const a = (e: Element) => { let held = document.activeElement; held = e; return held === document.body; };`, rule: '' },
  // Another element, `null`, a request body and tests pass; so does the definition.
  { file: 'packages/sdk/components/src/x.ts', code: `export const a = (e: Element, r: { body: unknown }) => document.activeElement === e || document.activeElement === null || r.body === e;`, rule: '' },
  { file: 'packages/sdk/components/src/__tests__/support.ts', code: `export const a = () => document.activeElement === document.body;`, rule: '' },
  { file: 'packages/sdk/ui/src/focusHome.ts', code: `export const a = () => document.activeElement === document.body;`, rule: '' },
);

const RAW_FOCUSIN = 'ap/no-raw-focusin';
rows.push(
  { file: 'packages/sdk/components/src/x.ts', code: `document.addEventListener('focusin', () => {});`, rule: RAW_FOCUSIN, token: 'listenForFocusClaim()' },
  { file: 'menus/mars/hw-time/src/x.ts', code: `export function bind(node: Element) { const doc = node.ownerDocument; doc.addEventListener('focusin', () => {}); }`, rule: RAW_FOCUSIN },
  { file: 'packages/sdk/components/src/x.ts', code: `export function bind(doc: Document) { doc.addEventListener('focusin', () => {}); }`, rule: RAW_FOCUSIN },
  { file: 'packages/sdk/components/src/x.ts', code: `export function bind(node: Element) { node.addEventListener('focusin', () => {}); }`, rule: '' },
  { file: 'packages/sdk/ui/src/x.ts', code: `document.addEventListener('focusin', () => {});`, rule: '' },
  { file: 'packages/sdk/shell/src/frame/useSideFocus.ts', code: `document.addEventListener('focusin', () => {});`, rule: RAW_FOCUSIN },
  { file: 'packages/sdk/components/src/drawer/DetailDrawer.tsx', code: `document.addEventListener('focusin', () => {});`, rule: RAW_FOCUSIN },
);

describe('boundary + contract fixtures', () => {
  it.each(rows)('$# $file $code', async ({ file, code, rule, token }) => {
    const messages = await lint(file, code);
    const dump = JSON.stringify(messages, null, 2);
    if (rule === '') {
      expect(messages, dump).toEqual([]);
      return;
    }
    const hit = messages.filter(
      (m) => m.ruleId === rule && (token === undefined || m.message.includes(token)),
    );
    expect(hit.length, dump).toBeGreaterThan(0);
    expect(
      messages.every((m) => m.ruleId === rule),
      dump,
    ).toBe(true);
  });

  it.each([
    ['src/x.ts', `import { Screen } from './Screen';`, ''],
    ['src/deep/x.ts', `import { Screen } from '../Screen';`, ''],
    ['src/x.ts', `import { x } from '../../escape';`, 'ap/no-relative-package-escape'],
    ['src/x.ts', `export * from '../../../../packages/sdk/contracts/src/url';`, 'ap/no-relative-package-escape'],
    ['src/x.ts', `import { x } from '@ap/kernel';`, 'no-restricted-imports'],
    ['src/x.ts', `import { readColorToken } from '@ap/ui/theme';`, ''],
    ['src/x.ts', `import tokens from '@ap/ui/theme-tokens.json';`, ''],
    ['src/x.ts', `import tokens from '@ap/ui/src/styles/tokens.css';`, 'no-restricted-imports'],
  ])('hostModule in a non-platform-scope package: %s %s', async (file, code, rule) => {
    const messages = await lintExternal(file, code);
    expect(messages.map((m) => m.ruleId), JSON.stringify(messages, null, 2)).toEqual(rule === '' ? [] : [rule]);
  });

  it.each([
    [`${SHELL_FIXTURE_DIR}/x.ts`, `import { usePlatform } from '@ap/kernel';`, 'no-restricted-imports'],
    [`${SHELL_FIXTURE_DIR}/x.ts`, `import { StateMessage } from '@ap/components';`, 'no-restricted-imports'],
    [`${SHELL_FIXTURE_DIR}/x.ts`, `import { RouteOutlet } from '../../RouteOutlet';`, 'ap/no-relative-package-escape'],
    [`${SHELL_FIXTURE_DIR}/deep/x.ts`, `export * from '../../../ModuleScreen';`, 'ap/no-relative-package-escape'],
    [`${SHELL_FIXTURE_DIR}/x.ts`, 'void import(`@ap/kernel`);', 'ap/restricted-import-source'],
    [`${SHELL_FIXTURE_DIR}/x.ts`, 'void import(`../../RouteOutlet`);', 'ap/no-relative-package-escape'],
    [`${SHELL_FIXTURE_DIR}/x.ts`, 'void import(`./manifest`);', ''],
    [`${SHELL_FIXTURE_DIR}/x.ts`, `import type { ModuleHost } from '@ap/contracts';`, ''],
    [`${SHELL_FIXTURE_DIR}/x.ts`, `import { manifest } from './manifest';`, ''],
    [`${SHELL_FIXTURE_DIR}/deep/x.ts`, `import { manifest } from '../manifest';`, ''],
    ['src/x.ts', `import { usePlatform } from '@ap/kernel';`, ''],
    ['src/x.ts', `import { ListScreen } from './__fixtures__/module-fixture';`, ''],
  ])('hostModuleDir on the shell fixture module: %s %s', async (file, code, rule) => {
    const messages = await lintShellFixture(file, code);
    expect(messages.map((m) => m.ruleId), JSON.stringify(messages, null, 2)).toEqual(rule === '' ? [] : [rule]);
  });

  it('keeps the @ap/ prefix literal in src js to prefix.js only', async () => {
    const jsFiles = await listJsFiles(HERE);
    expect(jsFiles.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of jsFiles) {
      if (path.basename(file) === 'prefix.js') continue;
      const text = await readFile(file, 'utf8');
      if (text.includes(PACKAGE_PREFIX)) offenders.push(path.relative(HERE, file));
    }
    expect(offenders).toEqual([]);
  });
});

async function listJsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return listJsFiles(full);
      return entry.isFile() && entry.name.endsWith('.js') ? Promise.resolve([full]) : Promise.resolve([]);
    }),
  );
  return nested.flat();
}

// #160 review P3-4: the dynamic-import rule takes the table-engine list from its options (built from
// index.js), not from a second constant, so static and dynamic decisions cannot drift.
describe('restricted-import-source table-engine list comes from options', () => {
  it('bans exactly the packages passed as tableEnginePackages', async () => {
    const { Linter: LinterClass } = await import('eslint');
    const { default: rule } = await import('./import-source.js');
    const linter = new LinterClass({ configType: 'flat' });
    const run = (code: string) =>
      linter.verify(code, [{
        languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
        plugins: { ap: { rules: { 'restricted-import-source': rule as unknown as Rule.RuleModule } } },
        rules: { 'ap/restricted-import-source': ['error', { denyTableEngine: true, tableEngineMessage: 'engine', tableEnginePackages: ['only-engine'] }] },
      }]);
    expect(run(`import('only-engine/x');`).map((m) => m.message)).toEqual(['engine']);
    expect(run(`import('@tanstack/react-table');`)).toEqual([]);
  });
});

// ADR-0086 decision 13: the Kernel's query engine and the feature bridge's client share one lockfile entry; bump both together.
describe('query engine version lock', () => {
  it('pins the same exact @tanstack/react-query in kernel and feature-bridge', async () => {
    const version = async (pkg: string) => {
      const manifest = JSON.parse(await readFile(path.join(REPO_ROOT, 'packages', pkg, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
      return manifest.dependencies?.['@tanstack/react-query'];
    };
    const kernelVersion = await version('sdk/kernel');
    expect(kernelVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(await version('feature/bridge')).toBe(kernelVersion);
  });
});

// Identity boundaries survive the move into the unrestricted app namespace.
describe('feature identities', () => {
  it.each(['@ap/platform-api', '@ap/feature-screens', '@ap/feature-shared', '@ap/platform-api-ops'])('rejects %s roots and subpaths in every import form', async (source) => {
    for (const entry of [source, `${source}/public`]) {
      for (const code of [`import { x } from '${entry}';`, `void import('${entry}');`, `type X = import('${entry}').X;`, `const x = require('${entry}');`]) {
        expect((await lint('apps/platform-web/src/menus.ts', code)).length).toBeGreaterThan(0);
      }
    }
  });
  it.each(['@ap/platform-api-extra', '@ap/feature-screens-extra', '@ap/feature-shared-extra', '@ap/platform-api-ops-extra'])('allows near neighbor %s in app', async (source) => {
    expect(await lint('apps/platform-web/src/menus.ts', `import { x } from '${source}'; void import('${source}');`)).toEqual([]);
  });
});

// --- EV (packages/eqv/<name>, @eqv/*): the ban outside the host slot and the three EV presets (#1612, ADR-0132, ADR-0128) ---
const importForms = (source: string) => [
  { form: 'static', code: `import { x } from '${source}';`, rule: 'no-restricted-imports' },
  { form: 'export-from', code: `export { x } from '${source}';`, rule: 'no-restricted-imports' },
  { form: 'export-star', code: `export * from '${source}';`, rule: 'no-restricted-imports' },
  { form: 'type', code: `import type { X } from '${source}';`, rule: 'no-restricted-imports' },
  { form: 'dynamic', code: `export const dep = await import('${source}');`, rule: 'ap/restricted-import-source' },
  { form: 'import-type', code: `export type Dep = import('${source}').Dep;`, rule: 'ap/restricted-import-source' },
  { form: 'require', code: `const x = require('${source}');`, rule: 'ap/restricted-import-source' },
];

describe('EV ban outside the host slot', () => {
  const BANNED_FILES = [
    'packages/sdk/contracts/src/x.ts', 'packages/sdk/contract-schemas/src/x.ts', 'packages/sdk/ui/src/x.ts', 'packages/sdk/kernel/src/x.ts',
    'packages/sdk/components/src/x.ts', 'packages/sdk/shell/src/x.ts', 'packages/host/mock-server/src/x.ts', 'packages/host/http-adapter/src/x.ts',
    'packages/host/server-conformance/src/x.ts', 'packages/feature/bridge/src/x.ts', 'modules/fixture/src/x.ts',
    MENU, 'menus/mars/analytics/src/x.ts', 'platform/my-activity/src/pages/x.tsx', 'platform/my-activity/src/mock/x.ts',
  ];
  it.each(BANNED_FILES.flatMap((file) => importForms('@eqv/core').map((f) => ({ file, ...f }))))('$file rejects @eqv/core ($form)', async ({ file, code, rule }) => {
    const messages = await lint(file, code);
    const dump = JSON.stringify(messages, null, 2);
    expect(messages.filter((m) => m.ruleId === rule && m.message.includes('ADR-0132')).length, dump).toBeGreaterThan(0);
  });

  const FEATURE: [string, Linter.Config[]][] = [
    ['apps/platform-api', featureServerUntypedPreset], ['packages/feature/shared', featureSharedPreset],
    ['packages/feature/screens', featureScreensPreset],
  ];
  it.each(FEATURE.flatMap(([dir, preset]) => importForms('@eqv/ui/sub').map((f) => ({ dir, preset, ...f }))))('$dir rejects @eqv/ui/sub ($form)', async ({ dir, preset, code, rule }) => {
    const cwd = path.join(REPO_ROOT, dir);
    const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: preset });
    const [result] = await eslint.lintText(code, { filePath: path.join(cwd, 'src/x.ts') });
    const messages = result?.messages ?? [];
    expect(messages.filter((m) => m.ruleId === rule && m.message.includes('ADR-0132')).length, JSON.stringify(messages, null, 2)).toBeGreaterThan(0);
  });

  // The server alone may use @eqv/core (ADR-0135): the other three feature packages still reject it.
  it.each(FEATURE.filter(([dir]) => dir !== 'apps/platform-api').flatMap(([dir, preset]) => ['js', 'mjs'].map((ext) => ({ dir, preset, ext }))))('$dir rejects @eqv/core in a .$ext file (static, dynamic)', async ({ dir, preset, ext }) => {
    const cwd = path.join(REPO_ROOT, dir);
    const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: preset });
    for (const [code, rule] of [[`import '@eqv/core';`, 'no-restricted-imports'], [`void import('@eqv/core');`, 'ap/restricted-import-source']] as const) {
      const [result] = await eslint.lintText(code, { filePath: path.join(cwd, `scripts/x.${ext}`) });
      const messages = result?.messages ?? [];
      expect(messages.some((m) => m.ruleId === rule && m.message.includes('ADR-0132')), JSON.stringify(messages, null, 2)).toBe(true);
    }
  });

  it.each(importForms('@eqv/core'))('apps/platform-api allows @eqv/core ($form) and nothing else of EV', async ({ code }) => {
    const cwd = path.join(REPO_ROOT, 'apps/platform-api');
    const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: featureServerUntypedPreset });
    const [result] = await eslint.lintText(code, { filePath: path.join(cwd, 'src/x.ts') });
    expect((result?.messages ?? []).filter((m) => m.message.includes('ADR-0132')), code).toEqual([]);
  });
  it.each(['@eqv/renderer', '@eqv/ui'].flatMap((source) => importForms(source)))('apps/platform-api rejects other EV packages ($form)', async ({ code, rule }) => {
    const cwd = path.join(REPO_ROOT, 'apps/platform-api');
    const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: featureServerUntypedPreset });
    const [result] = await eslint.lintText(code, { filePath: path.join(cwd, 'src/x.ts') });
    expect((result?.messages ?? []).some((m) => m.ruleId === rule && m.message.includes('ADR-0132'))).toBe(true);
  });

  it.each(['@eqv/core', '@eqv/ui', '@eqv/replay'].flatMap((source) => importForms(source)))('apps/platform-web imports no EV package ($form)', async ({ code, rule }) => {
    const messages = await lint('apps/platform-web/src/menus.ts', code);
    expect(messages.some((m) => m.ruleId === rule && m.message.includes('ADR-0132')), JSON.stringify(messages, null, 2)).toBe(true);
  });
  it.each(['@eqv-extra/x', '@eqv/uix', '@eqv/platform-adapter', '@eqvx/core', '@eqv/unknown'])('near neighbour %s is not an EV identity', async (source) => {
    for (const file of ['packages/sdk/kernel/src/x.ts', 'apps/platform-web/src/menus.ts', 'platform/my-activity/src/pages/x.tsx']) {
      const messages = await lint(file, `import { x } from '${source}'; void import('${source}');`);
      expect(messages.filter((m) => m.message.includes('ADR-0132')), file).toEqual([]);
    }
  });
});

// --- EV's own menus (#1654, #1659, ADR-0132): menus/tools/topview-studio and menus/tools/topview import exactly six @eqv/* entries; every other menu stays banned ---
describe('eqvMenu (menus/tools/topview-studio, menus/tools/topview)', () => {
  const PAGE = 'menus/tools/topview-studio/src/pages/x.tsx';
  const MOCK = 'menus/tools/topview-studio/src/mock/x.ts';
  it.each(['@eqv/core', '@eqv/renderer', '@eqv/replay', '@eqv/views', '@eqv/editor', '@eqv/ui'].flatMap((source) => importForms(source).map((f) => ({ source, ...f }))))('allows $source ($form)', async ({ code }) => {
    expect((await lint(PAGE, code)).filter((m) => m.message.includes('ADR-0132')), code).toEqual([]);
  });
  it.each(['@eqv/ui/styles.css', '@eqv/replay/styles.css'].flatMap((source) => importForms(source).map((f) => ({ source, ...f }))))('rejects $source ($form)', async ({ code, rule }) => {
    const messages = await lint(PAGE, code);
    expect(messages.some((m) => m.ruleId === rule && m.message.includes('ADR-0132')), JSON.stringify(messages, null, 2)).toBe(true);
  });
  it.each(importForms('@eqv/core'))('rejects @eqv/core under src/mock/** ($form)', async ({ code, rule }) => {
    const messages = await lint(MOCK, code);
    expect(messages.some((m) => m.ruleId === rule), JSON.stringify(messages, null, 2)).toBe(true);
  });
  it.each(['menus/mars/analytics/src/x.ts', 'menus/log-dev/log-analysis/src/x.ts'])('another menu (%s) keeps rejecting the six entries', async (file) => {
    for (const source of ['@eqv/core', '@eqv/renderer', '@eqv/replay', '@eqv/views', '@eqv/editor', '@eqv/ui']) {
      const messages = await lint(file, `import { x } from '${source}';`);
      expect(messages.some((m) => m.ruleId === 'no-restricted-imports' && m.message.includes('ADR-0132')), `${file} ${source}`).toBe(true);
    }
  });
  it('is named by no other menu or platform package config', async () => {
    const owners: string[] = [];
    for (const root of ['menus', 'platform']) {
      const level = await readdir(path.join(REPO_ROOT, root), { withFileTypes: true });
      for (const entry of level.filter((e) => e.isDirectory() && e.name !== 'node_modules')) {
        const dirs = root === 'menus'
          ? (await readdir(path.join(REPO_ROOT, root, entry.name), { withFileTypes: true })).filter((e) => e.isDirectory() && e.name !== 'node_modules').map((e) => `${root}/${entry.name}/${e.name}`)
          : [`${root}/${entry.name}`];
        for (const dir of dirs) {
          const config = await readFile(path.join(REPO_ROOT, dir, 'eslint.config.js'), 'utf8').catch(() => '');
          if (/\beqvMenu\b/.test(config)) owners.push(dir);
        }
      }
    }
    expect(owners).toEqual(['menus/tools/topview', 'menus/tools/topview-studio']);
  });
});

const EQV_FIXTURE = path.join(HERE, 'fixtures', 'eqv-depth');
/** An EV preset on a real manifest tree: packages/eqv/<name> sits one level deeper than packages/<name>. */
async function lintEqv(preset: Linter.Config[], relFile: string, code: string, cwd = EQV_FIXTURE): Promise<Linter.LintMessage[]> {
  const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: preset });
  const [result] = await eslint.lintText(code, { filePath: path.join(cwd, relFile) });
  return result?.messages ?? [];
}
const CORE = 'packages/eqv/core/src/x.ts';
const RENDERER = 'packages/eqv/renderer/src/x.ts';

describe('eqvCore (core, renderer)', () => {
  it.each(['@ap/ui', '@ap/kernel', '@ap/contracts', '@ap/ui/theme'].flatMap((source) => [CORE, RENDERER].flatMap((file) => importForms(source).map((f) => ({ file, source, ...f })))))('$file rejects $source ($form)', async ({ file, code, rule }) => {
    const messages = await lintEqv(eqvCore, file, code);
    expect(messages.length, JSON.stringify(messages, null, 2)).toBeGreaterThan(0);
    expect(messages.every((m) => m.ruleId === rule), JSON.stringify(messages, null, 2)).toBe(true);
  });
  it.each(importForms('@eqv/ui'))('renderer rejects @eqv/ui ($form)', async ({ code, rule }) => {
    const messages = await lintEqv(eqvCore, RENDERER, code);
    expect(messages.map((m) => m.ruleId)).toEqual([rule]);
    expect(messages[0]?.message).toContain('@eqv/core');
  });
  it.each(['@eqv/replay', '@eqv/views', '@eqv/ui/sub'])('core and renderer reject sibling %s', async (source) => {
    for (const file of [CORE, RENDERER]) expect((await lintEqv(eqvCore, file, `import { x } from '${source}';`)).map((m) => m.ruleId)).toEqual(['no-restricted-imports']);
  });
  it.each([
    [RENDERER, `import { x } from '@eqv/core';`],
    [RENDERER, `void import('@eqv/core'); type X = import('@eqv/core').X;`],
    [RENDERER, `import x from 'apple'; import('@apx/kernel');`],
    [CORE, `import { y } from './y'; export * from '../src/z';`],
    [CORE, `import { x } from 'react';`],
  ])('allows %s: %s', async (file, code) => {
    const messages = await lintEqv(eqvCore, file, code);
    expect(messages, JSON.stringify(messages, null, 2)).toEqual([]);
  });
  it('stays design-system-free', async () => {
    const messages = await lintEqv(eqvCore, 'packages/eqv/renderer/src/x.tsx', 'export const X = () => <div style={{ color: "red" }} />;');
    expect(messages).toEqual([]);
  });
});

describe('eqvUi (ui, replay, views, editor)', () => {
  const UI_FILES = ['ui', 'replay', 'views', 'editor'].map((n) => `packages/eqv/${n}/src/x.ts`);
  it.each(UI_FILES.flatMap((file) => ['@ap/kernel', '@ap/contracts', '@ap/components', '@ap/shell', '@ap/ui/src/index'].flatMap((source) => importForms(source).map((f) => ({ file, source, ...f })))))('$file rejects $source ($form)', async ({ file, code, rule }) => {
    const messages = await lintEqv(eqvUi, file, code);
    expect(messages.map((m) => m.ruleId), JSON.stringify(messages, null, 2)).toEqual([rule]);
  });
  it.each(UI_FILES.flatMap((file) => ['@ap/ui', '@ap/ui/theme', '@ap/ui/styles.css', '@eqv/core', '@eqv/ui'].map((source) => ({ file, source }))))('$file allows $source', async ({ file, source }) => {
    const messages = await lintEqv(eqvUi, file, `import { x } from '${source}'; void import('${source}'); type X = import('${source}').X;`);
    expect(messages, JSON.stringify(messages, null, 2)).toEqual([]);
  });
  it.each(['@eqv-extra/x', '@eqv/uix'])('near neighbour %s is not an EV identity', async (source) => {
    expect(await lintEqv(eqvUi, 'packages/eqv/ui/src/x.ts', `import { x } from '${source}';`)).toEqual([]);
  });
  // #2216: EV text fields go through the IME Enter guard too.
  it('rejects an unguarded Enter handler on a text field', async () => {
    const messages = await lintEqv(eqvUi, 'packages/eqv/editor/src/x.tsx', `export const A = () => <input onKeyDown={e => { if (e.key === 'Enter') go(); }} />;`);
    expect(messages.map((m) => m.ruleId), JSON.stringify(messages, null, 2)).toEqual(['ap/ime-enter-guard']);
  });
});

// ap/no-relative-package-escape at the packages/eqv/<name> depth: the manifest at that depth owns the file.
describe('relative escape at packages/eqv/<name>', () => {
  it.each([
    ['core', eqvCore, `import { y } from './y';`, []],
    ['core', eqvCore, `import { y } from '../../core/src/y';`, []],
    ['core', eqvCore, `import { y } from '../../renderer/src/y';`, ['ap/no-relative-package-escape']],
    ['core', eqvCore, `export * from '../../../ui/src/y';`, ['ap/no-relative-package-escape']],
    ['core', eqvCore, `import { y } from '../../../../../escape';`, ['ap/no-relative-package-escape']],
    ['core', eqvCore, 'void import(`../../../ui/src/y`);', ['ap/no-relative-package-escape']],
    ['core', eqvCore, `type X = import('../../../ui/src/y').X;`, ['ap/no-relative-package-escape']],
    ['ui', eqvUi, `import { y } from '../../replay/src/y';`, ['ap/no-relative-package-escape']],
  ] as const)('%s: %s', async (name, preset, code, expected) => {
    const messages = await lintEqv(preset as Linter.Config[], `packages/eqv/${name}/src/x.ts`, code);
    expect(messages.map((m) => m.ruleId), JSON.stringify(messages, null, 2)).toEqual(expected);
  });
  it('names the owning package, so the extra depth resolves to @eqv/core', async () => {
    const messages = await lintEqv(eqvCore, CORE, `import { y } from '../../renderer/src/y';`);
    expect(messages[0]?.message).toContain("escapes package '@eqv/core'");
  });
  it('findOwningPackage walks up to the packages/eqv/<name> manifest', async () => {
    const { findOwningPackage } = await import('./relative-escape.js');
    expect(findOwningPackage(path.join(EQV_FIXTURE, 'packages/eqv/core/src/deep'))).toEqual({ root: path.join(EQV_FIXTURE, 'packages/eqv/core'), name: '@eqv/core' });
  });
});

// Ported from EV's eslint-boundary.test.ts (verbatim cases, EV paths mapped: packages/core -> eqvCore,
// packages/ui|replay|editor|views -> eqvUi). Retired: the six 'analytics-platform/menus' cases and the 'apple'/'@apx' guard is kept.
describe('ported from EV eslint-boundary', () => {
  const run = (preset: Linter.Config[], name: string, code: string) => lintEqv(preset, `packages/eqv/${name}/src/x.tsx`, code);
  it.each([
    [eqvCore, 'core', `import x from '@ap/kernel';`, 'no-restricted-imports'],
    [eqvCore, 'core', `export { x } from '@ap/kernel';`, 'no-restricted-imports'],
    [eqvCore, 'core', `export * from '@ap/kernel';`, 'no-restricted-imports'],
    [eqvCore, 'core', `export const dep = await import('@ap/kernel');`, 'ap/restricted-import-source'],
    [eqvCore, 'core', `export type Dep = import('@ap/kernel').Dep;`, 'ap/restricted-import-source'],
    [eqvCore, 'core', `const x = require('@ap/kernel');`, 'ap/restricted-import-source'],
    [eqvUi, 'ui', `import { defineEndpoint } from '@ap/contracts';`, 'no-restricted-imports'],
    [eqvCore, 'core', `import { Button } from '@ap/ui';`, 'no-restricted-imports'],
    [eqvCore, 'renderer', `export const dep = await import('@ap/ui');`, 'ap/restricted-import-source'],
    [eqvCore, 'renderer', `export type T = import('@ap/ui').ButtonProps;`, 'ap/restricted-import-source'],
    [eqvCore, 'renderer', `import x from '@ap/kernel';`, 'no-restricted-imports'],
    [eqvUi, 'replay', `import { Button } from '@ap/ui';`, ''],
    [eqvCore, 'core', `import { DataTable } from '@eqv/ui';`, 'no-restricted-imports'],
    [eqvCore, 'renderer', `export const dep = await import('@eqv/ui');`, 'ap/restricted-import-source'],
    [eqvUi, 'replay', `import { DataTable } from '@eqv/ui';`, ''],
    [eqvUi, 'replay', `import x from '@ap/kernel';`, 'no-restricted-imports'],
    [eqvUi, 'editor', `export type Dep = import('@ap/contracts').Dep;`, 'ap/restricted-import-source'],
    [eqvUi, 'views', `import { defineEndpoint } from '@ap/contracts';`, 'no-restricted-imports'],
    [eqvUi, 'ui', `export const dep = await import('@ap/ui');`, ''],
    [eqvCore, 'core', `import x from 'apple'; import('@apx/kernel');`, ''],
  ] as const)('%#: %s %s', async (preset, name, code, rule) => {
    const messages = await run(preset as Linter.Config[], name, code);
    expect(messages.map((m) => m.ruleId), JSON.stringify(messages, null, 2)).toEqual(rule === '' ? [] : [rule]);
  });
});

// Ported from EV's design-lint.test.ts: @ap/ui's designSystem preset covers every case; they run on a virtual path under the repo root (theme from the root components.json).
describe('ported from EV design-lint', () => {
  const shadcnRules = async (preset: Linter.Config[], file: string, code: string) =>
    (await lintEqv(preset, file, code, REPO_ROOT)).flatMap((m) => (m.ruleId?.startsWith('shadcn/') ? [m.ruleId] : []));
  it.each([
    ['packages/eqv/replay/src/x.tsx', 'export const X = () => <div style={{ color: "red" }} />;', ['shadcn/no-inline-styles']],
    ['packages/eqv/editor/src/x.tsx', 'export const X = () => <div className="bg-red-500" />;', ['shadcn/no-raw-colors']],
    ['packages/eqv/views/src/x.tsx', 'export const X = () => <div className="eqv-made-up" />;', ['shadcn/no-unknown-classes']],
    ['packages/eqv/views/src/x.tsx', 'export const X = () => <div className="flex gap-2 text-text-secondary" />;', []],
    ['packages/eqv/replay/src/x.tsx', 'import { Button } from "@ap/ui"; export const X = () => <Button className="bg-surface-card">x</Button>;', ['shadcn/no-restyle']],
    ['packages/eqv/views/src/x.tsx', 'import { DataTable } from "@eqv/ui"; export const X = () => <DataTable className="bg-surface-card" label="x" columns={[]}>{null}</DataTable>;', ['shadcn/no-restyle']],
    ['packages/eqv/editor/src/x.tsx', 'export const X = () => <div className="p-[13px]" />;', ['shadcn/no-arbitrary-values']],
    ['packages/eqv/views/src/x.tsx', 'import { Button } from "@ap/ui"; export const X = ({ c }: { c: string }) => <Button className={`mt-${c}`}>x</Button>;', ['shadcn/require-static-classes']],
  ])('eqvUi %s: %s', async (file, code, expected) => {
    expect(await shadcnRules(eqvUi, file, code)).toEqual(expected);
  });
  it('eqvCore stays design-system-free', async () => {
    expect(await shadcnRules(eqvCore, 'packages/eqv/renderer/src/x.tsx', 'export const X = () => <div style={{ color: "red" }} />;')).toEqual([]);
  });
});

describe('bridge entry list (#1640)', () => {
  it('reads the entries from feature-screens exports, without the style entry', () => {
    const subpaths = featureBridgeEntrySubpaths();
    expect(subpaths.length).toBeGreaterThan(0);
    expect(subpaths.filter((sub) => sub.endsWith('.css'))).toEqual([]);
    expect(subpaths).toContain('global-screens/core');
    expect(subpaths).toContain('operator-screens/log-datasets');
  });
});

describe('switch exhaustiveness preset wiring', () => {
  const productionPresets = Object.entries(allPresets).filter(
    (entry): entry is [string, Linter.Config[]] => Array.isArray(entry[1]) &&
      entry[0] !== 'hostModule' && entry[0] !== 'featureServerUntypedPreset',
  );

  it.each(productionPresets)('enables the rule in %s for production TypeScript', async (_name, preset) => {
    const eslint = new ESLint({ cwd: REPO_ROOT, overrideConfigFile: true, overrideConfig: preset });
    for (const file of ['src/exhaustiveness-probe.ts', 'src/exhaustiveness-probe.tsx']) {
      const config = await eslint.calculateConfigForFile(file);
      expect(config?.rules?.['ap-switch/switch-exhaustiveness-check']?.[0], file).toBe(2);
    }
  });
});

// Release units are folder boundaries, including packages added after this test (#2210). A package "uses" a preset when its
// loaded config contains every config object of that preset (by identity), so comments, renames or an emptied copy cannot pass.
describe('release-unit folder presets', () => {
  const sdkPresets = ['contracts', 'contractSchemas', 'ui', 'kernel', 'components', 'shell'];
  const hostPresets = ['appHost', 'mockServer', 'httpAdapter', 'serverConformance'];
  const named = Object.entries(allPresets).filter((entry): entry is [string, Linter.Config[]] => Array.isArray(entry[1]) && entry[1].length > 0);

  const presetsIn = (config: readonly unknown[]): string[] =>
    named.filter(([, preset]) => preset.every(part => config.includes(part))).map(([name]) => name);

  async function presetsOf(dir: string): Promise<string[] | null> {
    const file = path.join(REPO_ROOT, dir, 'eslint.config.js');
    const exists = await readFile(file, 'utf8').then(() => true, () => false);
    if (!exists) return null;
    const loaded = (await import(pathToFileURL(file).href)) as { default: unknown };
    return presetsIn(Array.isArray(loaded.default) ? loaded.default : [loaded.default]);
  }

  it.each([
    ['the preset itself', () => [...allPresets.appHost], ['appHost']],
    ['a preset plus extra blocks', () => [...allPresets.shell, { rules: {} }], ['shell']],
    ['an emptied copy', () => allPresets.appHost.slice(0, 0), []],
    ['a menu preset', () => [...allPresets.menu], ['menu']],
    ['a same-shaped copy of an SDK preset', () => allPresets.ui.map(part => ({ ...part })), []],
  ] as const)('identifies presets in %s', (_name, build, expected) => {
    expect(presetsIn(build())).toEqual(expected);
  });

  it.each([
    ['sdk', sdkPresets],
    ['host', hostPresets],
  ] as const)('every %s package uses only release-unit presets of its folder', async (folder, presets) => {
    const manifests = [];
    for await (const manifest of glob(`packages/${folder}/*/package.json`, { cwd: REPO_ROOT })) {
      manifests.push(manifest);
      const dir = path.dirname(manifest);
      const used = await presetsOf(dir);
      expect(used, dir).not.toBeNull();
      expect(used!.filter(name => presets.includes(name)), dir).not.toEqual([]);
      expect(used!.filter(name => sdkPresets.includes(name) || hostPresets.includes(name)).every(name => presets.includes(name)), dir).toBe(true);
    }
    expect(manifests.length).toBeGreaterThan(0);
  }, 120_000);

  // Outside packages/host a config may not even name a Host preset: a copied or mapped preset escapes the identity check
  // above, but it still has to be imported (or re-exported) from the shared config by name.
  const namesHostPreset = (source: string): boolean => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    return [...code.matchAll(/(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"][^'"]*eslint-config['"]/g)]
      .some(([, names]) => names!.split(',').some(name => hostPresets.includes(name.trim().split(/\s+as\s+/)[0]!.trim())));
  };

  it.each([
    ["import { appHost } from '@ap/eslint-config'; export default appHost.map(c => ({ ...c }));", true],
    ["export { mockServer as default } from '@ap/eslint-config';", true],
    ["import { menu, httpAdapter as h } from '@ap/eslint-config'; export default [...menu, ...h];", true],
    ["// import { appHost } from '@ap/eslint-config';\nexport { menu as default } from '@ap/eslint-config';", false],
    ["export { menu as default } from '@ap/eslint-config';", false],
  ] as const)('names a Host preset: %s', (source, expected) => {
    expect(namesHostPreset(source)).toBe(expected);
  });

  it('reserves Host presets for packages/host', async () => {
    const patterns = ['packages/*/package.json', 'packages/*/*/package.json', 'apps/*/package.json',
      'menus/*/*/package.json', 'platform/*/package.json', 'tooling/*/package.json', 'ops/*/package.json'];
    const offenders = [];
    for await (const manifest of glob(patterns, { cwd: REPO_ROOT })) {
      const dir = path.dirname(manifest);
      if (dir.startsWith('packages/host/')) continue;
      const used = await presetsOf(dir);
      const source = await readFile(path.join(REPO_ROOT, dir, 'eslint.config.js'), 'utf8').catch(() => '');
      if (used?.some(name => hostPresets.includes(name)) || namesHostPreset(source)) offenders.push(dir);
    }
    expect(offenders).toEqual([]);
  }, 120_000);

  // #3474: a release-unit package builds `dist/` next to `src/`; its own `eslint .` must not read the emitted files
  // (ESLint's default JavaScript parser cannot parse the `.d.ts` output, and a later build-then-lint pass failed on it; emitted
  // `.js` would be linted with the defaults).
  it('every release-unit package and app with a build ignores its dist output', async () => {
    const linted = [];
    for await (const manifest of glob(['packages/sdk/*/package.json', 'packages/host/*/package.json', 'apps/*/package.json'], { cwd: REPO_ROOT })) {
      const dir = path.join(REPO_ROOT, path.dirname(manifest));
      const scripts = (JSON.parse(await readFile(path.join(REPO_ROOT, manifest), 'utf8')) as { scripts?: Record<string, string> }).scripts;
      if (!scripts?.build) continue;
      const eslint = new ESLint({ cwd: dir });
      for (const file of ['index.d.ts', 'index.js']) {
        linted.push([path.join(path.dirname(manifest), 'dist', file), await eslint.isPathIgnored(path.join(dir, 'dist', file))]);
      }
    }
    expect(linted.length).toBeGreaterThan(0);
    expect(linted.filter(([, ignored]) => !ignored)).toEqual([]);
  }, 120_000);
});
