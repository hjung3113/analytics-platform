import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { HeatmapStateCollection } from './HeatmapStateCollection';

const meta = {
  title: '상태 모음/chart.heatmap',
  component: HeatmapStateCollection,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof HeatmapStateCollection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** `heatmap.design.ts` 원본에서 자동 생성된 `chart.heatmap` 전체 상태 모음. */
export const AllStates: Story = {
  play: async ({ canvasElement }) => {
    const card = canvasElement.querySelector<HTMLElement>('[data-state-card="table-view"]');
    if (card) await userEvent.click(within(card).getByRole('button', { name: '예시 적용' }));
  },
};
