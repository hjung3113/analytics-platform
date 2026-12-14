import { useState, type ReactNode } from 'react';
import { fireEvent, userEvent, within } from 'storybook/test';
import { useUnsavedGuard } from '@ap/kernel';
import { useHostPlatform, useLeaveRequest } from '@ap/kernel/host';
import { CommandPalette } from '@ap/shell';
import type { CommandPaletteSample } from 'virtual:state-designs';

type RunSample = (sample: CommandPaletteSample) => Promise<void>;

export function CommandPaletteHostPreview({ children }: { children: (run: RunSample) => ReactNode }) {
  const { setPaletteOpen, pathname } = useHostPlatform();
  const leaveRequest = useLeaveRequest();
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);

  const run: RunSample = async sample => {
    setDirty(sample.blockLeave ?? false);
    setPaletteOpen(sample.open);
    if (!sample.open) return;

    const input = await within(document.body).findByRole('combobox', { name: '메뉴 검색' });
    if (sample.query) fireEvent.change(input, { target: { value: sample.query } });
    for (let step = 0; step < (sample.moveDownSteps ?? 0); step += 1) {
      await userEvent.keyboard('{ArrowDown}');
    }
    if (sample.composeEnter) fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    if (sample.blockLeave) await userEvent.keyboard('{Enter}');
  };

  return (
    <div data-preview-path={pathname} data-leave-destination={leaveRequest?.destination?.ko}>
      {children(run)}
      <CommandPalette />
    </div>
  );
}
