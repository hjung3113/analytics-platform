import { describe, expect, it, vi } from 'vitest';
import { quote, source, type Quote } from '../../src/guidance';

// The Storybook blocks need a browser; only the quote helpers run here.
vi.mock('@storybook/addon-docs/blocks', () => Object.fromEntries(['Controls', 'Description', 'Primary', 'Stories', 'Subtitle', 'Title', 'Unstyled'].map(name => [name, () => null])));

// #4007: a split contract reaches the page as one joined text, so the link under a quote must name the § file that holds the sentence.
// `vi.mock` is hoisted, so the fixture it reads is hoisted with it.
const { CHART, LINKS, CONTRACT, texts } = vi.hoisted(() => {
  const CHART = 'docs/contract/chart.md';
  const LINKS = 'docs/contract/cross-menu-links.md';
  const CONTRACT = ['docs/contract/chart/16-00-analysis-chart-contract.md', 'docs/contract/chart/16-05-interaction-by-chart-type.md'];
  const texts: Record<string, string[]> = {
    [CHART]: ['## 16\n가로 막대 규칙 한 줄.\n', '### 종류별 상호작용\n| 선 | Zoom |\n'],
    [LINKS]: ['# 메뉴간 연결\n도착 칩 규칙 한 줄.\n'],
  };
  return { CHART, LINKS, CONTRACT, texts };
});
vi.mock('virtual:design-sources', () => ({
  docs: Object.fromEntries(Object.entries(texts).map(([doc, parts]) => [doc, parts.join('\n')])),
  sourceFiles: { [CHART]: CONTRACT, [LINKS]: [LINKS] },
  sourceLines: Object.fromEntries(Object.entries(texts).map(([doc, parts]) => [doc, parts.map(part => part.split('\n').length)])),
}));

const cases: [name: string, q: Quote, file: string][] = [
  ['a sentence in a later § file', [CHART, '종류별'], CONTRACT[1]],
  ['a sentence in the first § file', [CHART, '가로 막대'], CONTRACT[0]],
  ['an unsplit document', [LINKS, '도착 칩'], LINKS],
];

describe('quote source link', () => {
  it.each(cases)('names the file holding %s', (_name, q, file) => {
    expect(quote(q)).not.toBeNull();
    expect(source(q)).toBe(file);
  });

  it('links the first file of the document when the sentence is gone', () => {
    expect(source([CHART, '사라진 문장'])).toBe(CONTRACT[0]);
  });
});
