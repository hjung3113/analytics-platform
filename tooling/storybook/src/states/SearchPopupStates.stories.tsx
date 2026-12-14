import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { commandPaletteStates, searchPopupStates } from 'virtual:state-designs';
import { StateCollection } from './StateCollection';
import { CommandPaletteCard, CommandPaletteStateCollection, SearchPopupCard, SharedSearchPopupCollection } from './SearchPopupCollections';

const meta = {
  title: '상태 모음/search.popup',
  component: SharedSearchPopupCollection,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof SharedSearchPopupCollection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** `searchPopup.design.ts` 원본에서 자동 생성된 공용 `search.popup` 상태 모음. */
export const SharedStates: Story = {};

async function openPreview({ canvasElement }: { canvasElement: HTMLElement }) {
  await userEvent.click(within(canvasElement).getByRole('button', { name: '예시 열기' }));
}

/** 열린 팝업의 검색 입력 초점과 후보 강조 시연. */
export const OpenActivePreview: Story = {
  render: () => (
    <div className="max-w-lg p-6">
      <StateCollection><SearchPopupCard stateId="option-active" design={searchPopupStates['option-active']} /></StateCollection>
    </div>
  ),
  play: openPreview,
};

export const CommandPaletteStates: Story = { render: () => <CommandPaletteStateCollection /> };

/** 열린 CommandPalette의 오타 근접 추천 시연. */
export const CommandPaletteOpenPreview: Story = {
  render: () => (
    <div className="max-w-lg p-6">
      <StateCollection><CommandPaletteCard stateId="open-suggested" design={commandPaletteStates['open-suggested']} /></StateCollection>
    </div>
  ),
  play: openPreview,
};
