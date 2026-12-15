import type { Meta, StoryObj } from '@storybook/react-vite';
import { ShellLayoutStateCollection } from './ShellLayoutStateCollection';

const meta = {
  id: 'shell-layout-states',
  title: '상태 모음/셸과 레이아웃',
  component: ShellLayoutStateCollection,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ShellLayoutStateCollection>;

export default meta;

export const AllStates: StoryObj<typeof meta> = {};
