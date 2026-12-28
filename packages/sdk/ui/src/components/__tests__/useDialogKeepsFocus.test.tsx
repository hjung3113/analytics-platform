import { createRef, StrictMode, type ComponentType, type ReactNode, type Ref } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '../shadcn/alert-dialog';
import { Dialog, DialogContent, DialogContentBare, DialogTitle } from '../shadcn/dialog';
import { Sheet, SheetContent, SheetTitle } from '../shadcn/sheet';

type Host = ComponentType<{ children: ReactNode; contentRef?: Ref<HTMLDivElement> }>;
const hosts: Record<string, Host> = {
  DialogContent: ({ children, contentRef }) => <Dialog open><DialogContent ref={contentRef} aria-describedby={undefined}><DialogTitle>확인</DialogTitle>{children}</DialogContent></Dialog>,
  DialogContentBare: ({ children, contentRef }) => <Dialog open><DialogContentBare ref={contentRef} aria-describedby={undefined}><DialogTitle>확인</DialogTitle>{children}</DialogContentBare></Dialog>,
  AlertDialogContent: ({ children, contentRef }) => <AlertDialog open><AlertDialogContent ref={contentRef} aria-describedby={undefined}><AlertDialogTitle>확인</AlertDialogTitle>{children}</AlertDialogContent></AlertDialog>,
  SheetContent: ({ children, contentRef }) => <Sheet open><SheetContent ref={contentRef} aria-describedby={undefined}><SheetTitle>확인</SheetTitle>{children}</SheetContent></Sheet>,
};
const content = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]')!;
/** The observer reports in a microtask of the change. */
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

afterEach(cleanup);

// jsdom leaves focus on a disabled control, so these check that the dialog takes it; dialog-focus.spec.ts checks the browser (#4968).
describe.each(Object.entries(hosts))('%s', (_name, Host) => {
  it.each([false, true])('takes focus from its control that becomes disabled (Strict Mode: %s)', async strict => {
    const view = (pending: boolean) => {
      const dialog = <Host><button type="button" disabled={pending}>삭제</button></Host>;
      return strict ? <StrictMode>{dialog}</StrictMode> : dialog;
    };
    const { rerender } = render(view(false));
    screen.getByRole('button', { name: '삭제' }).focus();
    rerender(view(true));
    await waitFor(() => { expect(content()).toHaveFocus(); });
  });

  it('takes it when a fieldset around the control is disabled', async () => {
    const view = (pending: boolean) => <Host><fieldset disabled={pending}><button type="button">삭제</button></fieldset></Host>;
    const { rerender } = render(view(false));
    screen.getByRole('button', { name: '삭제' }).focus();
    rerender(view(true));
    await waitFor(() => { expect(content()).toHaveFocus(); });
  });

  it('gives focus back to the control when it is enabled again', async () => {
    const view = (pending: boolean) => <Host><button type="button" disabled={pending}>삭제</button></Host>;
    const { rerender } = render(view(false));
    screen.getByRole('button', { name: '삭제' }).focus();
    rerender(view(true));
    await waitFor(() => { expect(content()).toHaveFocus(); });
    rerender(view(false));
    await waitFor(() => { expect(screen.getByRole('button', { name: '삭제' })).toHaveFocus(); });
  });

  it('does not take focus back from the control the person moved to', async () => {
    const view = (pending: boolean) => <Host><button type="button" disabled={pending}>삭제</button><button type="button">취소</button></Host>;
    const { rerender } = render(view(false));
    screen.getByRole('button', { name: '삭제' }).focus();
    rerender(view(true));
    await waitFor(() => { expect(content()).toHaveFocus(); });
    screen.getByRole('button', { name: '취소' }).focus();
    rerender(view(false));
    await settle();
    expect(screen.getByRole('button', { name: '취소' })).toHaveFocus();
  });

  it('does not give it back after focus left the dialog and returned, as when an inner dialog closes', async () => {
    const view = (pending: boolean, inner: boolean) => <>
      <Host><button type="button" disabled={pending}>삭제</button></Host>
      <Dialog open={inner}><DialogContent aria-describedby={undefined} data-testid="inner"><DialogTitle>안쪽</DialogTitle></DialogContent></Dialog>
    </>;
    const { rerender } = render(view(false, false));
    screen.getByRole('button', { name: '삭제' }).focus();
    const outer = content();
    rerender(view(true, false));
    await waitFor(() => { expect(outer).toHaveFocus(); });
    rerender(view(true, true));
    await waitFor(() => { expect(screen.getByTestId('inner')).toContainElement(document.activeElement as HTMLElement); });
    rerender(view(true, false));
    await waitFor(() => { expect(outer).toHaveFocus(); });
    rerender(view(false, false));
    await settle();
    expect(outer).toHaveFocus();
  });

  it('leaves focus on a control that stays enabled', async () => {
    const view = (pending: boolean) => <Host><button type="button" disabled={pending}>삭제</button><button type="button">취소</button></Host>;
    const { rerender } = render(view(false));
    screen.getByRole('button', { name: '취소' }).focus();
    rerender(view(true));
    await settle();
    expect(screen.getByRole('button', { name: '취소' })).toHaveFocus();
  });

  it('fills and clears the ref of its consumer', () => {
    const object = createRef<HTMLDivElement>();
    const first = render(<Host contentRef={object}>본문</Host>);
    expect(object.current).toBe(content());
    first.unmount();
    expect(object.current).toBeNull();

    const called = vi.fn();
    const second = render(<Host contentRef={called}>본문</Host>);
    expect(called).toHaveBeenLastCalledWith(content());
    second.unmount();
    expect(called).toHaveBeenLastCalledWith(null);

    const release = vi.fn();
    const third = render(<Host contentRef={() => release}>본문</Host>);
    expect(release).not.toHaveBeenCalled();
    third.unmount();
    expect(release).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['closed', [[false, false]]],
  ['closed and opened again', [[false, true], [true, true], [true, false]]],
] as const)('does not give focus back in a mounted dialog that %s before the control is enabled', async (_name, steps) => {
  const view = (open: boolean, pending: boolean) => <Dialog open={open}>
    <DialogContent forceMount aria-describedby={undefined}><DialogTitle>확인</DialogTitle><button type="button" disabled={pending}>삭제</button></DialogContent>
  </Dialog>;
  const { rerender } = render(view(true, false));
  const button = screen.getByRole('button', { name: '삭제' });
  button.focus();
  rerender(view(true, true));
  await waitFor(() => { expect(content()).toHaveFocus(); });
  for (const [open, pending] of steps) {
    rerender(view(open, pending));
    await settle();
  }
  expect(button).toBeEnabled();
  expect(button).not.toHaveFocus();
});

// Radix hands the child's own ref on, so a new callback on each render detaches and attaches the same element in the commit that disables the button.
it.each(['bare', 'alert'] as const)('keeps focus when the ref of the %s asChild host changes in the same commit', async kind => {
  const view = (pending: boolean) => {
    const child = <section ref={() => {}}><span>본문</span><button type="button" disabled={pending}>삭제</button></section>;
    return kind === 'bare'
      ? <Dialog open><DialogContentBare asChild aria-label="확인" aria-describedby={undefined}>{child}</DialogContentBare></Dialog>
      : <AlertDialog open><AlertDialogContent asChild aria-label="확인" aria-describedby={undefined}>{child}</AlertDialogContent></AlertDialog>;
  };
  const { rerender } = render(view(false));
  screen.getByRole('button', { name: '삭제' }).focus();
  rerender(view(true));
  await waitFor(() => { expect(content()).toHaveFocus(); });
  rerender(view(true));
  rerender(view(false));
  await waitFor(() => { expect(screen.getByRole('button', { name: '삭제' })).toHaveFocus(); });
});
