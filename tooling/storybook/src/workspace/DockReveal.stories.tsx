import type { CSSProperties, ReactNode } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { PanelWorkspace, type PanelWorkspacePreset } from '@ap/components';
import { Button } from '@ap/ui';
import { guidedPage } from '../guidance';
import { workspacePage } from './workspace';

type Args = { area: number; line: number; pane: number; boxes: number; standalone: boolean; tall: boolean };

const one = (id: string) => ({ type: 'group' as const, panels: [id] });
const PRESETS: PanelWorkspacePreset[] = [{ id: 'row', label: { ko: '나란히', en: 'Side by side' }, layout: { type: 'branch', dir: 'row', sizes: [50, 50], children: [one('wide'), one('next')] } }];
const Buttons = ({ names }: { names: string[] }) => <div className="flex items-start justify-between p-2">
  {names.map(name => <Button key={name} size="sm" variant="secondary">{name}</Button>)}
</div>;
/** `count` boxes in each other, each with more than it shows, as a wide table in a panel has. */
const Boxes = ({ count, children }: { count: number; children: ReactNode }) => count === 0 ? children
  : <div className="overflow-x-auto"><div className="w-[2500px]"><div className={count > 1 ? 'w-[1800px]' : undefined}><Boxes count={count - 1}>{children}</Boxes></div></div></div>;

function Sample({ area, line, pane, boxes, standalone, tall }: Args) {
  const workspace = <div className="flex h-[300px] w-(--line) shrink-0 flex-col">
    <PanelWorkspace panels={[
      { id: 'wide', title: { ko: '넓은 칸', en: 'Wide pane' }, minWidth: pane, render: () => <Boxes count={boxes}>{tall && <div className="h-[500px]" />}<Buttons names={['처음', '중간', '끝']} />{tall && <div className="h-[500px]" />}</Boxes> },
      { id: 'next', title: { ko: '옆 칸', en: 'Next pane' }, minWidth: 160, render: () => <Buttons names={['옆']} /> },
    ]} presets={PRESETS} initialPreset="row" persistKey="storybook.dock-reveal" label={{ ko: '카드 안 배치', en: 'Layout in a card' }} initialMode="fit" compactBelow={200} />
  </div>;
  // The area copies the scroll box of the shell's panes, which Storybook cannot mount.
  return <div style={{ '--area': `${area}px`, '--line': `${line}px` } as CSSProperties}>
    {standalone ? workspace : <div data-sample-area className="flex w-(--area) overflow-x-auto scroll-px-15">
      {workspace}<div aria-hidden className="h-[300px] w-[2000px] shrink-0" />
    </div>}
  </div>;
}

/** 가로로 스크롤되는 영역 안의 작업 영역. 도크가 키로 옮긴 포커스는 그 컨트롤이 영역에 들어가는 크기이면 칸, 줄, 영역의 크기와 관계없이 모두 보인다. 칸 안에서 브라우저가 옮긴 포커스는 일부가 잘려 있을 수 있다. */
const meta = {
  title: '페이지·작업 영역/DockReveal',
  decorators: [workspacePage],
  parameters: { docs: {
    subtitle: '@ap/components · packages/sdk/components/src/dock/focusTab.ts',
    page: guidedPage([['docs/contract/layout.md', '도크도 칸을 먼저 맞춘 뒤 브라우저의 포커스에 맡긴다']]),
  } },
  args: { area: 760, line: 340, pane: 1320, boxes: 0, standalone: false, tall: false },
  render: args => <Sample {...args} />,
} satisfies Meta<Args>;
export default meta;

/** 카드 안 작업 영역과 그 바깥 영역이 각각 가로로 스크롤된다. */
export const InArea: StoryObj<typeof meta> = {};
