// @ap/menu-wafer-runs — the package's ko/en copy (one entry per phrase, values typed Text; docs/contract/components/23-design-tokens.md).
import type { Text } from '@ap/contracts';

export const MESSAGES = {
  equipmentTitle: { ko: '설비별 Wafer 실행 건수', en: 'Wafer runs by equipment' },
  equipmentWidget: { ko: '설비별 건수', en: 'Runs by equipment' },
  modulesTitle: { ko: '{equipment} · Module별 Wafer 실행 건수', en: '{equipment} · Wafer runs by Module' },
  modulesWidget: { ko: 'Module별 건수', en: 'Runs by Module' },
  series: { ko: 'Wafer 실행', en: 'Wafer runs' },
  unit: { ko: '건', en: 'runs' },
  description: { ko: '기간 안에 시작해 완료된 Wafer 실행 수입니다. 값이 없는 설비는 수집이 없었습니다(미측정). 합성 데이터입니다.', en: 'Completed Wafer runs started in the period. A bar without a value had no collection (unmeasured). Synthetic data.' },
  runsAndShare: { ko: '건수 · 비율', en: 'Runs · Share' },
  unmeasured: { ko: '미측정', en: 'Unmeasured' },
  allUnmeasured: { ko: '모든 행이 미측정입니다. 이 기간에 수집된 실행이 없습니다.', en: 'Every row is unmeasured: no runs were collected in this period.' },
  zeroTotalShare: { ko: '전체 0건', en: 'Zero total' },
} satisfies Record<string, Text>;
