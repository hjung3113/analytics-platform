import { describe, expect, it } from 'vitest';
import config from '../main';

// #3031: re-render cost is measured in the Storybook performance panel (FPS, INP, React Profiler) while developing.
const PANEL = '@github-ui/storybook-addon-performance-panel';
type Entries = (entries: string[], options: { configType: 'DEVELOPMENT' | 'PRODUCTION' }) => Promise<string[]> | string[];
const entries = async (field: 'managerEntries' | 'previewAnnotations', configType: 'DEVELOPMENT' | 'PRODUCTION') => {
  const fn = (config as unknown as Record<string, Entries | undefined>)[field];
  return fn ? fn([], { configType }) : [];
};

describe('Storybook performance panel', () => {
  it('adds the panel and the React entry decorators (browser metrics + React Profiler) in storybook dev', async () => {
    expect((await entries('managerEntries', 'DEVELOPMENT')).some(entry => entry.includes(`${PANEL}/dist/manager.js`))).toBe(true);
    const [preview] = await entries('previewAnnotations', 'DEVELOPMENT');
    expect(preview).toContain(`${PANEL}/dist/preview.js`);
    const { default: annotations } = await import(/* @vite-ignore */ preview) as { default: { decorators?: unknown[] } };
    expect(annotations.decorators).toHaveLength(2);
  });

  it('leaves the static build without it: production React records no Profiler timings', async () => {
    expect(await entries('managerEntries', 'PRODUCTION')).toEqual([]);
    expect(await entries('previewAnnotations', 'PRODUCTION')).toEqual([]);
    expect(config.addons).not.toContain(PANEL);
  });
});
