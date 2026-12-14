import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { DetailStateCollection } from './DetailStateCollection';

const meta = {
  id: 'detail-states',
  title: '상태 모음/DetailDrawer와 DetailRegions',
  component: DetailStateCollection,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DetailStateCollection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllStates: Story = {};

async function openCard(canvas: HTMLElement, id: string) {
  const card = canvas.querySelector<HTMLElement>(`[data-state-card="${id}"]`);
  if (!card) throw new Error(`Missing detail example: ${id}`);
  await userEvent.click(within(card).getByRole('button', { name: '예시 열기' }));
  return within(card);
}

export const DrawerContent: Story = {
  play: async ({ canvasElement, step }) => {
    await step('drawer-multi-tab', async () => {
      const card = await openCard(canvasElement, 'drawer-multi-tab');
      const drawer = within(await card.findByRole('dialog', { name: '증착 설비' }));
      await expect(drawer.getByRole('tab', { name: '요약', selected: true })).toBeVisible();
      await userEvent.click(drawer.getByRole('tab', { name: '이력' }));
      await expect(drawer.getByRole('tab', { name: '이력', selected: true })).toBeVisible();
      await expect(drawer.getByRole('tabpanel', { name: '이력' })).toHaveTextContent('최근 알람 9건');
    });

    await step('drawer-single-content', async () => {
      const card = await openCard(canvasElement, 'drawer-single-content');
      const drawer = within(await card.findByRole('dialog', { name: '증착 설비' }));
      const content = drawer.getByRole('region', { name: '증착 설비' });
      await expect(content).toHaveTextContent('설비 가동 중');
      await expect(content).toHaveAttribute('tabindex', '0');
      await expect(drawer.queryByRole('tablist')).not.toBeInTheDocument();
    });

    await step('drawer-mixed-tabs', async () => {
      const card = await openCard(canvasElement, 'drawer-mixed-tabs');
      const drawer = within(await card.findByRole('dialog', { name: '증착 설비' }));
      await expect(drawer.getByRole('tabpanel', { name: '요약' })).toHaveTextContent('설비 가동 중');
      await userEvent.click(drawer.getByRole('tab', { name: '이력' }));
      const panel = within(drawer.getByRole('tabpanel', { name: '이력' }));
      await expect(panel.getByRole('region', { name: /^본문$/ })).toHaveTextContent('최근 점검 이력');
      await expect(panel.getByRole('region', { name: '속성' })).toHaveTextContent('점검 주기 30일');
    });

    await step('drawer-invalid-tab', async () => {
      const card = await openCard(canvasElement, 'drawer-invalid-tab');
      const drawer = within(await card.findByRole('dialog', { name: '증착 설비' }));
      const alert = drawer.getByRole('alert');
      await expect(alert).toHaveTextContent('retired');
      await userEvent.click(within(alert).getByRole('button', { name: '값 지우기' }));
      await expect(drawer.queryByRole('alert')).not.toBeInTheDocument();
      await expect(drawer.getByRole('tab', { name: '요약', selected: true })).toBeVisible();
      await expect(drawer.getByRole('tabpanel', { name: '요약' })).toHaveTextContent('설비 가동 중');
    });

    await step('drawer-missing', async () => {
      const card = await openCard(canvasElement, 'drawer-missing');
      const drawer = within(await card.findByRole('dialog', { name: 'EQ0999' }));
      await expect(drawer.getByText(/이 항목을 찾을 수 없습니다/)).toBeVisible();
      await expect(drawer.queryByRole('tablist')).not.toBeInTheDocument();
      await expect(drawer.queryByRole('button', { name: '크게 보기' })).not.toBeInTheDocument();
      await userEvent.click(drawer.getByRole('button', { name: '선택 해제' }));
      await expect(card.queryByRole('dialog')).not.toBeInTheDocument();
    });
  },
};

export const DetailReading: Story = {
  play: async ({ canvasElement, step }) => {
    for (const surface of ['drawer', 'page'] as const) {
      const card = await openCard(canvasElement, `${surface}-reading-initial`);
      await step(`${surface}-reading-initial`, async () => {
        await expect(await card.findByText('설비 정보 읽는 중')).toBeVisible();
        await expect(card.queryByLabelText('작성 중인 메모')).not.toBeInTheDocument();
        await userEvent.click(card.getByRole('button', { name: '새 답 표시' }));
      });
      const draft = await card.findByRole('textbox', { name: '작성 중인 메모' });
      await userEvent.clear(draft);
      await userEvent.type(draft, '다음 교대에 전달');
      await step(`${surface}-reading-held`, async () => {
        await userEvent.click(card.getByRole('button', { name: '다시 읽기' }));
        await expect(card.getByText('설비 정보 읽는 중')).toBeVisible();
        await expect(draft.closest('[data-detail-regions]')).toHaveAttribute('inert');
        await expect(draft).not.toBeVisible();
      });
      await step(`${surface}-reading-restored`, async () => {
        await userEvent.click(card.getByRole('button', { name: '새 답 표시' }));
        await expect(card.getByRole('textbox', { name: '작성 중인 메모' })).toHaveValue('다음 교대에 전달');
        await expect(card.getByRole('heading', { name: '갱신된 설비 정보' })).toBeVisible();
      });
      await step(`${surface}-reading-replaced`, async () => {
        await userEvent.click(card.getByRole('button', { name: '다시 읽기' }));
        await userEvent.click(card.getByRole('button', { name: '오류 표시' }));
        await expect(card.getByRole('region', { name: /^본문$/ })).toHaveTextContent('설비 정보를 읽지 못했습니다');
        await expect(draft).not.toBeInTheDocument();
      });
    }
  },
};
