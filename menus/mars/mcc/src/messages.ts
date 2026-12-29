import type { Text } from '@ap/contracts';

export const MCC_MESSAGES = {
  timeline: { ko: 'Motion 시간선', en: 'Motion timeline' },
  equipment: { ko: '설비 {equipment}', en: 'Equipment {equipment}' },
  chooseEquipment: { ko: '설비 한 대를 선택하세요.', en: 'Select one piece of equipment.' },
  period: { ko: '기간 {from} ~ {to}', en: 'Period {from} to {to}' },
  count: { ko: 'Motion {count}건', en: '{count} Motions' },
  empty: { ko: '이 기간에 Motion이 없습니다.', en: 'There are no Motions in this period.' },
  gap: { ko: '데이터 없음', en: 'Missing data' },
  gapDetail: { ko: '{module} {from} ~ {to}', en: '{module} {from} to {to}' },
  allModules: { ko: '전체', en: 'All Modules' },
  moreGaps: { ko: '외 {count}곳', en: 'and {count} more' },
  malformedSummary: { ko: '기간 요약을 읽지 못했습니다.', en: 'The period summary could not be read.' },
  changedChunk: { ko: '일부 시간의 데이터가 바뀌었습니다.', en: 'Data changed for part of the period.' },
  refreshSummary: { ko: '기간 요약 다시 읽기', en: 'Reload period summary' },
  basis: { ko: '행 기준', en: 'Row basis' },
  'module-motion': { ko: 'Module-Motion', en: 'Module-Motion' },
  'type-motion': { ko: 'Module 타입-Motion', en: 'Module type-Motion' },
  module: { ko: 'Module', en: 'Module' },
  bar: { ko: 'Module {module} · Motion {motion}', en: 'Module {module} · Motion {motion}' },
  route: { ko: '이송 {from} → {to}', en: 'Transfer {from} → {to}' },
  otherMotions: { ko: '기타 Motion ({motions})', en: 'Other Motions ({motions})' },
} as const satisfies Record<string, Text>;
