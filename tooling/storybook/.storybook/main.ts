import { fileURLToPath } from 'node:url';
import type { StorybookConfig } from '@storybook/react-vite';
import tailwindcss from '@tailwindcss/vite';
import type { Rolldown } from 'vite';
import { designSources } from './design-sources';
import { docgenOptions } from './docgen';
import { stateDesigns } from './state-designs';

/** Radix, TanStack Query, sonner and lucide ship a module-level "use client" directive for React Server Components; a client-only
 * bundle ignores it, and Rolldown (Vite 8) warns once per module (#3030). Only that warning is dropped; every other log passes. */
const dropUseClientDirective: NonNullable<Rolldown.InputOptions['onLog']> = (level, log, handler) => {
  if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('"use client"')) return;
  handler(level, log);
};

/**
 * #3031: re-render cost tool (FPS, INP, React Profiler) in the ⚡ Performance tab, `storybook dev` only and not a CI gate.
 * Wired by hand instead of through `addons`, which would also ship it in the published static build, where production
 * React records no Profiler timings. The React entry's preview applies the browser-metrics and React Profiler
 * decorators to every story; read the numbers in Canvas view (docs iframes skew timing).
 */
const performancePanel = (entry: 'manager' | 'preview') =>
  fileURLToPath(import.meta.resolve(`@github-ui/storybook-addon-performance-panel/${entry}`));

const config: StorybookConfig = {
  framework: '@storybook/react-vite',
  stories: ['../src/**/*.mdx', '../src/**/*.stories.tsx'],
  addons: ['@storybook/addon-docs'],
  managerEntries: (entries = [], { configType }) => (configType === 'DEVELOPMENT' ? [...entries, performancePanel('manager')] : entries),
  previewAnnotations: (entries = [], { configType }) =>
    configType === 'DEVELOPMENT' ? [...entries, performancePanel('preview')] : entries,
  core: { disableTelemetry: true },
  typescript: {
    reactDocgen: 'react-docgen-typescript',
    reactDocgenTypescriptOptions: docgenOptions,
  },
  viteFinal: vite => ({
    ...vite,
    plugins: [...(vite.plugins ?? []), tailwindcss(), designSources(), stateDesigns()],
    build: { ...vite.build, rolldownOptions: { ...vite.build?.rolldownOptions, onLog: dropUseClientDirective } },
  }),
};
export default config;
