import type { ThemeColorToken } from '@ap/ui/theme';

export const analysisLayoutStates = {
  'analysis-layout-regular': {
    label: 'AnalysisLayout · regular',
    expected: '960px부터 차트 두 개를 한 줄에 놓고 홀수 번째 마지막 차트는 전체 폭을 쓴다. 펼친 차트가 하나면 전체 폭을 쓴다.',
    interaction: '예시 폭을 바꾼다. KPI, 차트, 분해를 접고 상단 칩에서 원래 순서로 복원한다.',
    tokens: ['surface-card', 'focus-ring'] satisfies ThemeColorToken[],
    density: 'regular',
    widths: [959, 960],
  },
  'analysis-layout-compact': {
    label: 'AnalysisLayout · compact',
    expected: '640, 960, 1280px부터 각각 2, 3, 4열이다. 마지막 일반 차트는 한 열을 쓰고 span: full은 항상 전체 폭을 쓴다.',
    interaction: '같은 예시에서 폭을 바꾸고 일반 차트와 전체 폭 차트를 비교한다.',
    tokens: ['surface-card'] satisfies ThemeColorToken[],
    density: 'compact',
    widths: [639, 640, 959, 960, 1279, 1280],
  },
} as const;
