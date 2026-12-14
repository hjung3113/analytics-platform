import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChartChooser, ChartColors } from '../../src/charts/rules';
import { DOCS, type Doc } from '../design-sources';
import { blocks, cite, Guidance, REPO, text, type Quote } from '../../src/guidance';

// The Storybook blocks need a browser; the quote path runs on the real loader output (#4007: a split contract reaches the page as its § files in index order).
vi.mock('@storybook/addon-docs/blocks', () => ({ ...Object.fromEntries(['Controls', 'Description', 'Primary', 'Stories', 'Subtitle', 'Title'].map(name => [name, () => null])), Unstyled: ({ children }: { children?: ReactNode }) => children }));

const CHART = 'docs/contract/chart.md';
const ADR = 'docs/adr/0064-topn-bar-and-lane-timeline.md';
const cases: [name: string, q: Quote, file: string][] = [
  ['archetype design rule', ['rule', 'composition-chart-use'], 'packages/sdk/components/src/archetypes/DESIGN.md'],
  ['a later § file of a split contract', [CHART, '종류별 상호작용'], 'docs/contract/chart/16-05-interaction-by-chart-type.md'],
  ['the first § file of a split contract', [CHART, '가로 막대'], 'docs/contract/chart/16-00-analysis-chart-contract.md'],
  ['an unsplit contract', ['docs/contract/cross-menu-links.md', 'Cross-menu Context Link'], 'docs/contract/cross-menu-links.md'],
  ['an ADR', [ADR, 'React 렌더 없이 수십만 구간을 다룰 수 있기'], ADR],
];

describe('quote lookup', () => {
  it.each(cases)('names the file holding a sentence in %s', (_name, q, file) => {
    expect(cite(q).text).not.toBeNull();
    expect(cite(q).file).toBe(file);
  });

  // A soft wrap inside one list item, and a list rule whose "(#173)" provenance token left the source: both must give the whole sentence and its § file. A table rule gives its cell.
  it.each([
    ['docs/contract/layout.md', '고정된 패널을 다음 단계의 `panels`에 넣는 것은 메뉴다', 'docs/contract/layout/12-08-panelworkspace.md', '고정된 패널을 다음 단계의 `panels`에 넣는 것은 메뉴다.'],
    ['docs/contract/components.md', '표 소유 내보내기', 'docs/contract/components/15-02-platformdatatable-given-rows.md', 'Export entry — 표 소유 내보내기: `PlatformDataTable`이 `export?: TableExportOptions<T>` 계약으로 직렬화·파일·토스트까지 소유한다(ADR-0008).'],
    // The phrase crosses a sentence boundary that only the cell keeps together.
    ['docs/contract/layout.md', '없음. 선언한 메뉴가 없고', 'docs/contract/layout/12-06-pagetype-contract-and-layout-slots.md', '없음. 선언한 메뉴가 없고, VOC 메뉴도 `management`다'],
  ] as [doc: string, phrase: string, file: string, sentence: string][])('quotes the whole sentence or cell of %s held by a wrapped, reworded or tabular rule', (doc, phrase, file, sentence) => {
    expect(cite([doc as Doc, phrase])).toEqual({ text: sentence, file });
  });

  // Rows of a fenced Baseline are separate blocks: a row's quote is that row, without the rows below it or the closing fence (#4014 C8).
  it.each([
    ['(--toolbar-height)', 'Page header          50px   (--toolbar-height)'],
    ['기능 PageShell 기준', 'Content padding      기능 PageShell 기준 (좌우 32px / 위 28px / 아래 36px); PlatformPage 페이지는 기본 밀도 compact 16/12/16px(§12)'],
  ] as [phrase: string, row: string][])('quotes only the Baseline row holding %s', (phrase, row) => {
    expect(cite(['docs/contract/layout.md', phrase])).toEqual({ text: row, file: 'docs/contract/layout/07-application-shell.md' });
  });
  // The rule and the default minimum size are two items: a quote gives one of them, never both (#4014 C8).
  it('quotes the FloatingWindow rule without the minimum-size rule that follows it', () => {
    const doc = 'docs/contract/components.md';
    const file = 'docs/contract/components/13-10-05-component-notes.md';
    expect(cite([doc, '배경 차단막·포커스 가두기·외부 클릭 닫기 없음'])).toEqual({ text: 'FloatingWindow (`@ap/components`, 도메인을 모르는 비모달 창 틀 — 배경 차단막·포커스 가두기·외부 클릭 닫기 없음, 제목줄 끌기·8방향 핸들·방향키(Alt=크기)·`⋯` 메뉴(위치 5·크기 3)의 같은 결과, 호출자가 준 `area` 안에서만 그리고 `mode`(`window`/`fill`/`off`)가 바뀌어도 children은 재마운트되지 않는다.', file });
    expect(cite([doc, '창으로 못 그리는 폭은 `fitsArea`로 판정해 호출자가 `fill`을 고른다'])).toEqual({ text: '창으로 못 그리는 폭은 `fitsArea`로 판정해 호출자가 `fill`을 고른다)', file });
  });

  it('still finds the sentence of every quote the stories show', () => {
    const quotes = allQuotes();
    // Above 200: an extractor that reads nothing must fail this test.
    expect(quotes.length).toBeGreaterThan(200);
    expect(quotes.filter(([, q]) => cite(q).text === null).map(([story, [doc, phrase]]) => `${story}: [${doc}, ${phrase}]`)).toEqual([]);
  });

  it('links the first file of the document when the sentence is gone', () => {
    expect(cite([CHART, '사라진 문장'])).toEqual({ text: null, file: 'docs/contract/chart/16-00-analysis-chart-contract.md' });
  });

  it('joins the § files of a document in index order', () => {
    expect(text('docs/contract/layout.md')).toMatch(/### 12\.8 PanelWorkspace[\s\S]*#### 도구줄 또는 호스트 명령[\s\S]*#### 로컬 선호[\s\S]*#### 높이 방식/);
  });
});

describe('blocks', () => {
  it('joins the wrapped lines of a paragraph and of a list item, and keeps a sub-item, a quoted paragraph and a heading apart', () => {
    expect(blocks([
      '- first part of the item',
      '  second part.',
      '  - sub item first',
      '    sub item second',
      '',
      '> quoted first',
      '> quoted second',
      '',
      '# Title',
      '',
      'A paragraph that follows',
      'the heading.',
    ].join('\n'))).toEqual([
      'first part of the item second part.',
      'sub item first sub item second',
      'quoted first quoted second',
      'Title',
      'A paragraph that follows the heading.',
    ]);
  });
  it('gives a table one block per row', () => {
    expect(blocks('| Rule | Value |\n| --- | --- |\n| Page header | 50px |\n| Content padding | 28px |\n')).toEqual(['| Rule | Value |', '| --- | --- |', '| Page header | 50px |', '| Content padding | 28px |']);
  });
  it('gives a fenced block one block per row and no block to its fence markers', () => {
    expect(blocks('```md\n| Page header | 50px |\n| Content padding | 28px |\n```\n')).toEqual(['| Page header | 50px |', '| Content padding | 28px |']);
  });
});

describe('rendered quotes', () => {
  it('renders the same color roles and live swatches from the chart guide', () => {
    const page = renderToStaticMarkup(createElement(ChartColors));
    for (const role of [
      '기본 범주 색 순서',
      '승인된 실제 판정의 상태색만; 작은 글자는 의미 label token을 사용',
      '결측값은 0·최저값·기타와 구분해 빗금으로 표시',
      '선택·hover 강조 외곽선; series 색 정체성은 보존',
      '보조 grid; 의미 있는 데이터 선에 쓰지 않음',
    ]) expect(page).toContain(role);
    expect(page).toContain('--sample:var(--chart-series-5)');
    expect(page).toContain('title="surface-hatched"');
  });

  it('links the moved design rule from the chart chooser and the usage guidance', () => {
    const href = `${REPO}packages/sdk/components/src/archetypes/DESIGN.md#rule-composition-chart-use`;
    const link = new RegExp(`href="${href.replaceAll('.', '\\.')}"`);
    expect(renderToStaticMarkup(createElement(ChartChooser))).toContain('변화·분포는 차트');
    expect(renderToStaticMarkup(createElement(ChartChooser))).toMatch(link);
    const page = renderToStaticMarkup(createElement(Guidance, { dos: [['rule', 'composition-chart-use']], donts: [] }));
    expect(page).toContain('변화·분포는 차트');
    expect(page).toMatch(link);
  });

  it('marks a vanished sentence and still links its document', () => {
    const page = renderToStaticMarkup(createElement(Guidance, { dos: [[CHART, '사라진 문장']], donts: [] }));
    expect(page).toContain('원문에서 사라진 문장: 사라진 문장');
    expect(page).toMatch(/text-text-danger/);
    expect(page).toContain(`${REPO}docs/contract/chart/16-00-analysis-chart-contract.md`);
  });
});

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
/** Every `Quote` under tooling/storybook/src, read from the TypeScript syntax tree: a two-element array of two strings, each written out or held by a `const` string alias of the same file. */
function allQuotes(): [story: string, q: Quote][] {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => { const p = path.join(dir, name); return statSync(p).isDirectory() ? walk(p) : /[.]tsx$/.test(p) ? [p] : []; });
  const docs: readonly string[] = ['rule', ...DOCS];
  return walk(SRC).flatMap(file => {
    const aliases = new Map<string, string>();
    const literal = (node: ts.Node): string | null => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : ts.isIdentifier(node) ? aliases.get(node.text) ?? null : null;
    const out: [string, Quote][] = [];
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && literal(node.initializer) !== null) aliases.set(node.name.text, literal(node.initializer)!);
      if (ts.isArrayLiteralExpression(node) && node.elements.length === 2) {
        const doc = literal(node.elements[0]!);
        const phrase = literal(node.elements[1]!);
        if (doc && phrase && docs.includes(doc)) out.push([path.relative(SRC, file), [doc as Quote[0], phrase]]);
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    return out;
  });
}
