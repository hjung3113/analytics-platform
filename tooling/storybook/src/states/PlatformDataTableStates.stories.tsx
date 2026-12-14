import type { Meta, StoryObj } from '@storybook/react-vite';
import { PlatformDataTableStateCollection } from './PlatformDataTableStateCollection';

const meta = {
  id: 'platform-data-table-states',
  title: '상태 모음/table.PlatformDataTable',
  component: PlatformDataTableStateCollection,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PlatformDataTableStateCollection>;

export default meta;
export const AllStates: StoryObj<typeof meta> = {};
