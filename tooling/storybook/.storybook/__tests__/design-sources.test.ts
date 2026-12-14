import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sources } from 'virtual:design-sources';
import { designSources, DOCS, parts } from '../design-sources';

// #4007: contracts are split one file per §, so a quoted document is the § files its index lists, in index row order.
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const UNSPLIT_CONTRACT = 'docs/contract/cross-menu-links.md';
const ADR = 'docs/adr/0058-analysis-chart-spec-union.md';
const SPLIT_CONTRACT = 'docs/contract/kernel.md';
const CHART = 'docs/contract/chart.md';
const LAYOUT = 'docs/contract/layout.md';
const COMPONENT_SECTION = 'docs/contract/components/15-02-platformdatatable-features.md';
const LAYOUT_ORDER = ['12-08-panelworkspace.md', '12-08-toolbar-and-panel-removal.md', '12-08-layout-preferences.md', '12-08-height-mode.md'];
const position = (doc: string, name: string) => sources[doc].map(part => part.file).indexOf(`docs/contract/${doc.slice('docs/contract/'.length, -'.md'.length)}/${name}`);
const files = (doc: string) => sources[doc].map(part => part.file);

describe('Storybook design sources', () => {
  it('gives every quoted document at least one part with text', () => {
    for (const doc of DOCS) expect(sources[doc].length, doc).toBeGreaterThan(0);
    for (const doc of DOCS) for (const part of sources[doc]) expect(part.text.length, part.file).toBeGreaterThan(0);
    expect(sources[UNSPLIT_CONTRACT]).toEqual([{ file: UNSPLIT_CONTRACT, text: readFileSync(path.join(ROOT, UNSPLIT_CONTRACT), 'utf8') }]);
    expect(sources[ADR][0].text).toContain('## Considered Options');
    expect(sources['DESIGN.md'][0].text).toContain('## Do\'s and Don\'ts');
  });

  it('reads a split contract in index row order where alphabetical order differs', () => {
    expect(position(CHART, '16-05-interaction-by-chart-type.md')).toBeGreaterThan(-1);
    expect(position(CHART, '16-05-chart-type-options.md')).toBeGreaterThan(position(CHART, '16-05-interaction-by-chart-type.md'));
    const sections = LAYOUT_ORDER.map(name => `docs/contract/layout/${name}`);
    expect(files(LAYOUT).filter(file => sections.includes(file))).toEqual(sections);
    for (const doc of [SPLIT_CONTRACT, CHART, LAYOUT, 'docs/contract/components.md']) {
      const dir = doc.slice('docs/contract/'.length, -'.md'.length);
      const rows = [...readFileSync(path.join(ROOT, doc), 'utf8').matchAll(new RegExp(`\\]\\(${dir}/([\\w.-]+\\.md)(?:#[^)]*)?\\)`, 'g'))].map(([, file]) => `docs/contract/${dir}/${file}`);
      expect(files(doc), doc).toEqual([...new Set(rows)]);
    }
  });

  it('reads each split contract as exactly the § files of its directory', () => {
    for (const doc of [SPLIT_CONTRACT, CHART, LAYOUT, 'docs/contract/components.md']) {
      const dir = path.join(ROOT, doc.slice(0, -'.md'.length));
      const onDisk = readdirSync(dir).filter(name => name.endsWith('.md')).map(name => `${doc.slice(0, -'.md'.length)}/${name}`);
      expect(files(doc).length).toBeGreaterThan(1);
      expect(new Set(files(doc)).size).toBe(files(doc).length);
      expect([...files(doc)].sort()).toEqual(onDisk);
    }
    expect(files('docs/contract/components.md')).toContain(COMPONENT_SECTION);
    expect(sources[SPLIT_CONTRACT].map(part => part.text).join('')).toContain('### 6.3 시간 계약');
  });

  it('watches every part and every index file it reads', () => {
    const watched: string[] = [];
    const load = designSources().load as unknown as (this: { addWatchFile(file: string): void }, id: string) => string | null;
    load.call({ addWatchFile: file => watched.push(file) }, '\0virtual:design-sources');
    for (const doc of DOCS) {
      expect(watched, doc).toContain(path.join(ROOT, doc));
      for (const part of sources[doc]) expect(watched, part.file).toContain(path.join(ROOT, part.file));
    }
  });

  it.each([
    ['docs/design/design-system-history.md', '# Design system history', ''],
    ['docs/design/features/log-lifecycle/README.md', '### 12.1. 결과 중심 Round workbench (#1809)', '#121-결과-중심-round-workbench-1809'],
  ])('keeps the design index entry for %s pointed at its owning text', (file, heading, anchor) => {
    expect(sources['DESIGN.md'][0].text).toContain(`](${file}${anchor})`);
    expect(readFileSync(path.join(ROOT, file), 'utf8').split('\n')).toContain(heading);
  });

  it('lists a temporary index\'s § rows in row order and a document without part links as itself', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'design-sources-'));
    try {
      mkdirSync(path.join(root, 'docs/contract/kernel'), { recursive: true });
      writeFileSync(path.join(root, 'docs/contract/kernel.md'), '| a | [z.md](kernel/z.md#anchor) |\n| b | [a.md](kernel/a.md) |\n| c | [z.md](kernel/z.md) |\n');
      writeFileSync(path.join(root, 'docs/contract/alone.md'), '# Alone\n[outside](kernel/z.md)\n');
      expect(parts(root, 'docs/contract/kernel.md')).toEqual(['docs/contract/kernel/z.md', 'docs/contract/kernel/a.md']);
      expect(parts(root, 'docs/contract/alone.md')).toEqual(['docs/contract/alone.md']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
