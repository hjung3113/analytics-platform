import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { designSources, sourceFiles } from '../design-sources';

// #4007: contracts are split one file per §, so a quoted document is either one Markdown file or the § files beside it.
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const UNSPLIT_CONTRACT = 'docs/contract/cross-menu-links.md';
const ADR = 'docs/adr/0058-analysis-chart-spec-union.md';
const SPLIT_CONTRACT = 'docs/contract/kernel.md';
const COMPONENT_SECTION = 'docs/contract/components/15-02-platformdatatable-features.md';

type Module = { docs: Record<string, string>; sourceFiles: Record<string, string[]> };
/** The plugin's `load` hook, run the way Vite runs it: watch files go to the context, `export const` becomes module exports. */
function load(): Module & { watched: string[] } {
  const watched: string[] = [];
  const read = designSources().load as unknown as (this: { addWatchFile(file: string): void }, id: string) => string | null;
  const code = read.call({ addWatchFile: file => watched.push(file) }, '\0virtual:design-sources');
  const exports: Record<string, unknown> = {};
  new Function('exports', code!.replace(/^export const (\w+) =/gm, 'exports.$1 ='))(exports);
  return { watched, ...exports } as Module & { watched: string[] };
}
const position = (files: string[], name: string) => files.indexOf(`docs/contract/kernel/${name}`);

describe('Storybook design sources', () => {
  it('reads an unsplit contract and an ADR from their own file', () => {
    const { docs } = load();
    expect(docs[UNSPLIT_CONTRACT]).toContain('## 22. Cross-menu Context Link');
    expect(docs[ADR]).toContain('## Considered Options');
  });

  it('reads a split contract from its § files in index order', () => {
    const { docs, sourceFiles: files } = load();
    expect(files[SPLIT_CONTRACT].every(file => file.startsWith('docs/contract/kernel/') && file.endsWith('.md'))).toBe(true);
    expect(position(files[SPLIT_CONTRACT], '06-03-scope-and-permission.md')).toBeGreaterThan(-1);
    expect(position(files[SPLIT_CONTRACT], '06-04-time-contract.md')).toBeGreaterThan(position(files[SPLIT_CONTRACT], '06-03-scope-and-permission.md'));
    expect(docs[SPLIT_CONTRACT]).toContain('### 6.3 시간 계약');
  });

  it('watches every file it reads, component § files included', () => {
    const { watched, sourceFiles: files, docs } = load();
    expect(watched).toContain(path.join(ROOT, COMPONENT_SECTION));
    expect(watched).toContain(path.join(ROOT, UNSPLIT_CONTRACT));
    for (const parts of Object.values(files)) for (const file of parts) expect(watched).toContain(path.join(ROOT, file));
    expect(docs['docs/contract/components.md']).toContain(readFileSync(path.join(ROOT, COMPONENT_SECTION), 'utf8').trim());
  });

  it('resolves a document without parts to its own file', () => {
    expect(existsSync(path.join(ROOT, ADR.slice(0, -'.md'.length)))).toBe(false);
    expect(sourceFiles(path.join(ROOT, ADR))).toEqual([path.join(ROOT, ADR)]);
  });
});
