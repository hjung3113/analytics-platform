import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChartChooser } from '../../src/charts/rules';
import { cite, Guidance, REPO, text, type Quote } from '../../src/guidance';

// The Storybook blocks need a browser; the quote path runs on the real loader output (#4007: a split contract reaches the page as its § files in index order).
vi.mock('@storybook/addon-docs/blocks', () => ({ ...Object.fromEntries(['Controls', 'Description', 'Primary', 'Stories', 'Subtitle', 'Title'].map(name => [name, () => null])), Unstyled: ({ children }: { children?: ReactNode }) => children }));

const CHART = 'docs/contract/chart.md';
const ADR = 'docs/adr/0064-topn-bar-and-lane-timeline.md';
const cases: [name: string, q: Quote, file: string][] = [
  ['DESIGN.md', ['DESIGN.md', '변화·분포는 차트'], 'DESIGN.md'],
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
    expect(cite([doc as Quote[0], phrase])).toEqual({ text: sentence, file });
  });
  it('links the first file of the document when the sentence is gone', () => {
    expect(cite([CHART, '사라진 문장'])).toEqual({ text: null, file: 'docs/contract/chart/16-00-analysis-chart-contract.md' });
  });

  it('joins the § files of a document in index order', () => {
    expect(text('docs/contract/layout.md')).toMatch(/### 12\.8 PanelWorkspace[\s\S]*#### 도구줄 또는 호스트 명령[\s\S]*#### 로컬 선호[\s\S]*#### 높이 방식/);
  });
});

describe('rendered quotes', () => {
  it('links a DESIGN.md quote from the chart chooser and the usage guidance', () => {
    const href = `${REPO}DESIGN.md`;
    const link = new RegExp(`href="${href.replaceAll('.', '\\.')}"`);
    expect(renderToStaticMarkup(createElement(ChartChooser))).toContain('변화·분포는 차트');
    expect(renderToStaticMarkup(createElement(ChartChooser))).toMatch(link);
    const page = renderToStaticMarkup(createElement(Guidance, { dos: [['DESIGN.md', '변화·분포는 차트']], donts: [] }));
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
