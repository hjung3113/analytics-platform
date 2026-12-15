import { useLayoutEffect, useState, type CSSProperties } from 'react';
import { Check, House } from 'lucide-react';
import { AnalysisLayout } from '@ap/components';
import { createRegistry, PlatformProvider, type PlatformLocation } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { Button, Dialog, DialogContent, DialogTitle, writeLocalStorage } from '@ap/ui';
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
const compactCharts = [...charts, comparison];
const kpiId = 'shell-layout-kpi';
const breakdownId = 'shell-layout-breakdown';
const analysisAccount = 'storybook-shell-layout-analysis';

function createAnalysisHost(menuId: string) {
  const space = testSpace({ homeMenuId: menuId });
  const menu = testMenu({ id: menuId, path: `/${space.id}/${menuId}`, pageType: 'analysis' });
  const registry = createRegistry({
    spaces: [space],
    groups: [{ id: menu.group, label: space.label, icon: House, space: space.id }],
    menus: [menu],
  });
  const session = testSession(['platform:view'], { user: { id: analysisAccount } });
  let address = menu.path;
  const location: PlatformLocation = {
    read: () => address,
    push: url => { address = url; },
    replace: url => { address = url; },
    href: url => url,
    absoluteUrl: url => url,
  };
  return { adapter: testAdapter({ session: () => session }), registry, location };
}

export function AnalysisLayoutSample({ label, density, widths, close }: AnalysisSample & { close: () => void }) {
  const menuId = `storybook-shell-layout-${density}`;
  const sampleCharts = density === 'compact' ? compactCharts : charts;
  const [host] = useState(() => createAnalysisHost(menuId));
  const [width, setWidth] = useState<number>(widths[0]);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    // The public layout reads per-section preferences on mount. Reset only this card's keys.
    const key = `platform:analysis-collapsed:v1:${analysisAccount}:${menuId}`;
    for (const id of [kpiId, ...sampleCharts.map(section => section.id), breakdownId]) {
      writeLocalStorage(`${key}:${id}`, null);
    }
    setReady(true);
  }, [menuId, sampleCharts]);
  if (!ready) return null;

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent aria-describedby={undefined} closeLabel="예시 닫기"
      className="block max-h-[calc(100vh-48px)] max-w-[calc(100vw-48px)] overflow-auto">
      <DialogTitle className="mb-3">{label}</DialogTitle>
      <div className="flex flex-wrap items-center gap-2 pb-4" role="group" aria-label="예시 너비">
        {widths.map(value => <Button key={value} type="button" size="sm" variant="toggle" aria-pressed={width === value}
          onClick={() => setWidth(value)}>
          <Check aria-hidden className={width === value ? 'size-4' : 'invisible size-4'} />{value}px
        </Button>)}
      </div>
      <div className="w-(--sample-width)" style={{ '--sample-width': `${width}px` } as CSSProperties}>
        <PlatformProvider {...host}>
          <AnalysisLayout density={density} charts={sampleCharts}
            kpi={{ id: kpiId, title: '가동 요약', node: <section aria-label="가동 요약" className="rounded-md bg-surface-card p-3">공정 {PROCESSES.length}개 · 설비 {EQUIPMENT.length}대</section> }}
            breakdown={{ id: breakdownId, title: breakdownTitle, node: (
              <section aria-label={breakdownTitle} className="rounded-md bg-surface-card p-3 pr-12">
                <h3 className="t-card-title">{breakdownTitle}</h3>
                <p className="mt-2 text-sm text-text-secondary">{EQUIPMENT.map(row => row.id).join(' · ')}</p>
              </section>
            ) }} />
        </PlatformProvider>
      </div>
    </DialogContent>
  </Dialog>;
}
