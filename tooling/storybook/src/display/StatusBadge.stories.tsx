import type { Meta, StoryObj } from '@storybook/react-vite';
import { Dot, StatusBadge } from '@ap/ui';
import { guidedPage } from '../guidance';

const TONES = [['success', '가동'], ['warning', '점검 필요'], ['danger', '정지'], ['neutral', '미평가'], ['info', '예약됨']] as const;

/** 확인된 상태를 글자와 색으로 함께 알리는 배지. tone은 다섯 가지다. */
const meta = {
  title: '표시/StatusBadge',
  component: StatusBadge,
  args: { tone: 'success', children: '가동', dot: true },
  parameters: {
    docs: {
      subtitle: '@ap/ui · packages/sdk/ui/src/components/StatusBadge.tsx',
      page: guidedPage(
        [['rule', 'status-vocabulary'], ['rule', 'status-text-and-shape']],
        [['rule', 'status-unknown'], ['rule', 'badge-no-new-color']],
      ),
    },
  },
} satisfies Meta<typeof StatusBadge>;
export default meta;
type Story = StoryObj<typeof meta>;

/** 점이 있는 기본(soft) 배지. */
export const Default: Story = {};

/** tone 다섯 가지를 soft와 outline으로 나란히 본다. */
export const Tones: Story = {
  render: () => <div className="grid gap-2">{(['soft', 'outline'] as const).map(variant => <div key={variant} className="flex gap-2">
    {TONES.map(([tone, label]) => <StatusBadge key={tone} tone={tone} variant={variant} dot>{label}</StatusBadge>)}
  </div>)}</div>,
};

/** `Dot`: 배지 밖에서 tone만 표시하는 8px 점(범례·행 머리). 글자와 함께 쓴다. */
export const Dots: Story = {
  render: () => <div className="flex gap-4 text-sm">{TONES.map(([tone, label]) => <span key={tone} className="inline-flex items-center gap-1.5"><Dot tone={tone} />{label}</span>)}</div>,
};
