import { IconButton } from '@ap/ui';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { usePointerDrag } from '../usePointerDrag';

afterEach(cleanup);

it('cancels the drag and closes the focused name tag on the first Escape', async () => {
  const onCancel = vi.fn(), onDrop = vi.fn();
  function Fixture() {
    const { start, preview } = usePointerDrag<number, never>();
    return <>
      <IconButton label="Zoom"><svg aria-hidden /></IconButton>
      <div onPointerDown={event => {
        event.preventDefault();
        const source = event.currentTarget;
        start(event, {
          source,
          isSourceAvailable: () => source.isConnected,
          sourceAttributes: [],
          immediate: true,
          previewAt: point => point.clientX,
          samePreview: (before, after) => before === after,
          onDrop,
          onCancel,
        });
      }}>Drag handle</div>
      <output>{preview}</output>
    </>;
  }
  const user = userEvent.setup();
  render(<Fixture />);
  await user.tab();
  const button = screen.getByRole('button', { name: 'Zoom' });
  expect(button).toHaveFocus();
  expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('Zoom');

  const handle = screen.getByText('Drag handle');
  await user.pointer([
    { keys: '[MouseLeft>]', target: handle, coords: { clientX: 10, clientY: 10 } },
    { target: handle, coords: { clientX: 30, clientY: 10 } },
  ]);
  expect(screen.getByRole('status')).toHaveTextContent('30');
  await user.keyboard('{Escape}');
  await user.pointer('[/MouseLeft]');

  expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(onDrop).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledOnce();
});
