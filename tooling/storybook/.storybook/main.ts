import type { StorybookConfig } from '@storybook/react-vite';
import tailwindcss from '@tailwindcss/vite';
import type { Rolldown } from 'vite';
import { designSources } from './design-sources';
import { docgenOptions } from './docgen';

/** Radix, TanStack Query, sonner and lucide ship a module-level "use client" directive for React Server Components; a client-only
 * bundle ignores it, and Rolldown (Vite 8) warns once per module (#3030). Only that warning is dropped; every other log passes. */
const dropUseClientDirective: NonNullable<Rolldown.InputOptions['onLog']> = (level, log, handler) => {
  if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('"use client"')) return;
  handler(level, log);
};

const config: StorybookConfig = {
  framework: '@storybook/react-vite',
  stories: ['../src/**/*.mdx', '../src/**/*.stories.tsx'],
  addons: ['@storybook/addon-docs'],
  core: { disableTelemetry: true },
  typescript: {
    reactDocgen: 'react-docgen-typescript',
    reactDocgenTypescriptOptions: docgenOptions,
  },
  viteFinal: vite => ({
    ...vite,
    plugins: [...(vite.plugins ?? []), tailwindcss(), designSources()],
    build: { ...vite.build, rolldownOptions: { ...vite.build?.rolldownOptions, onLog: dropUseClientDirective } },
  }),
};
export default config;
