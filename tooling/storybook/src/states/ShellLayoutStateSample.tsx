import { useState, type CSSProperties } from 'react';
import { AnalysisLayout } from '@ap/components';
import { Button, Dialog, DialogContent, DialogTitle } from '@ap/ui';
import type { AnalysisLayoutState } from 'virtual:state-designs';
import { EQUIPMENT, PROCESSES } from '../equipment';
import { shellExamples } from '../shell/Shells.stories';
import { AppShellHostPreview } from './CommandPaletteHostPreview';

export function AppShellSidebarSample() {
  return <div className="h-80">
    <AppShellHostPreview>
      <div className="p-6"><h3 className="t-page-title">설비 가동 현황</h3><p>설비 {EQUIPMENT.length}대</p></div>
    </AppShellHostPreview>
  </div>;
}

export function UiShellSample() {
  return <div className="grid gap-3 lg:grid-cols-3">
    <div className="flex h-[120px] min-w-0 flex-col border border-border-subtle"><shellExamples.Page {...shellExamples.pageArgs} /></div>
    <div className="flex h-[360px] min-w-0 flex-col border border-border-subtle"><shellExamples.List /></div>
    <div className="flex h-[360px] min-w-0 flex-col border border-border-subtle"><shellExamples.Workbench /></div>
  </div>;
}

type AnalysisSample = Pick<AnalysisLayoutState, 'label' | 'density' | 'widths'>;

function chart(id: string, title: string, values: string) {
  return { id, title, node: <section aria-label={title} className="min-h-24 rounded-md border border-border-card bg-surface-card p-3">
    <h3 className="t-card-title pr-8">{title}</h3>
    <p className="mt-2 text-sm text-text-secondary">{values}</p>
  </section> };
}

const equipment = EQUIPMENT[0]!;
const charts = [
  chart('shell-layout-utilization', '가동률', `${equipment.util}%`),
  chart('shell-layout-cycle', '사이클타임', `${equipment.cycle}초`),
  chart('shell-layout-alarms', '알람', `${equipment.alarms}건`),
];
const breakdownTitle = '설비별 분해';
const comparison = { ...chart('shell-layout-comparison', '공정 비교', PROCESSES.join(' · ')), span: 'full' } as const;

export function AnalysisLayoutSample({ label, density, widths, close }: AnalysisSample & { close: () => void }) {
  const [width, setWidth] = useState<number>(widths[0]);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent aria-describedby={undefined} closeLabel="예시 닫기"
      className="block max-h-[calc(100vh-48px)] max-w-[calc(100vw-48px)] overflow-auto">
      <DialogTitle className="mb-3">{label}</DialogTitle>
      <div className="flex flex-wrap items-center gap-2 pb-4" role="group" aria-label="예시 너비">
        {widths.map(value => <Button key={value} type="button" size="sm" variant="secondary" aria-pressed={width === value}
          onClick={() => setWidth(value)}>{value}px</Button>)}
      </div>
      <div className="w-(--sample-width)" style={{ '--sample-width': `${width}px` } as CSSProperties}>
        <AnalysisLayout density={density} charts={density === 'compact' ? [...charts, comparison] : charts}
          kpi={{ id: 'shell-layout-kpi', title: '가동 요약', node: <section aria-label="가동 요약" className="rounded-md bg-surface-card p-3">공정 {PROCESSES.length}개 · 설비 {EQUIPMENT.length}대</section> }}
          breakdown={{ id: 'shell-layout-breakdown', title: breakdownTitle, node: (
            <section aria-label={breakdownTitle} className="rounded-md bg-surface-card p-3 pr-12">
              <h3 className="t-card-title">{breakdownTitle}</h3>
              <p className="mt-2 text-sm text-text-secondary">{EQUIPMENT.map(row => row.id).join(' · ')}</p>
            </section>
          ) }} />
      </div>
    </DialogContent>
  </Dialog>;
}
