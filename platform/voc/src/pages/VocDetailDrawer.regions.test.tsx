import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DetailPanelSlotProvider, ListTable, ListTableCell, ListTableRow, useDetailPanelSlotHost } from '@ap/ui';
import { VocDetailDrawer } from './VocDetailDrawer';

const state = vi.hoisted(() => ({ full: true, notice: false, body: 'Loading state' }));
vi.mock('@ap/feature-screens/operator-screens/voc-detail', () => ({
  useVocDetailParts: ({ onClose }: { onClose: () => void }) => ({
    title: 'VOC detail',
    body: <p>{state.body}</p>,
    requestClose: onClose,
    ...(state.full
      ? {
          renderRegions: (renderLayout: (layout: {
            notice?: ReactNode;
            regions: { body: ReactNode; properties: ReactNode; activity: ReactNode };
            footer: ReactNode;
            sections: Array<{ id: string; label: string }>;
          }) => ReactNode) =>
            renderLayout({
              notice: state.notice ? <p role="alert">Read failed</p> : null,
              regions: {
                body: <p>Description and author</p>,
                properties: <p>Assignee and severity</p>,
                activity: (
                  <>
                    <div data-anchor="compose" />
                    <p>Conversation</p>
                    <textarea aria-label="Composer" />
                  </>
                ),
              },
              footer: <button>Next action</button>,
              sections: [
                { id: 'overview', label: '요약' },
                { id: 'compose', label: '작성' },
              ],
            }),
        }
      : {}),
  }),
}));

function Host() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

function mount() {
  return render(
    <I18nProvider>
      <DetailPanelSlotProvider>
        <Host />
        <VocDetailDrawer vocId="voc" onClose={() => {}} />
      </DetailPanelSlotProvider>
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  state.full = true;
  state.notice = false;
  state.body = 'Loading state';
});

it('declares VOC regions and keeps the composer in activity and the action footer outside scrolling', () => {
  mount();

  expect(
    screen.getByText('Description and author')
      .closest('[data-detail-region]')?.getAttribute('data-detail-region'),
  ).toBe('body');
  expect(
    screen.getByText('Assignee and severity')
      .closest('[data-detail-region]')?.getAttribute('data-detail-region'),
  ).toBe('properties');
  expect(
    screen.getByLabelText('Composer')
      .closest('[data-detail-region]')?.getAttribute('data-detail-region'),
  ).toBe('activity');
  expect(
    screen.getByRole('button', { name: 'Next action' }).closest('[data-detail-main-scroll]'),
  ).toBeNull();
});

it.each(['Loading state', 'Failed state', 'Permission-limited state'])(
  'keeps the %s body wrapper and full width without an empty property track',
  (body) => {
    state.full = false;
    state.body = body;
    mount();

    const content = screen.getByText(body);
    expect(content.closest('[data-detail-region]')?.getAttribute('data-detail-region')).toBe('body');
    expect(content.closest('.fo-detail-body')?.className).toBe(
      'fo-detail-body flex min-h-0 flex-1 flex-col',
    );
    expect(document.querySelector('[data-detail-region="properties"]')).toBeNull();
  },
);

it('declares the section navigation above the shared scroll root and jumps to an activity anchor', () => {
  const scrolled: unknown[] = [];
  Element.prototype.scrollTo = function (this: Element) {
    scrolled.push(this);
  } as typeof Element.prototype.scrollTo;
  mount();

  const wrapper = document.querySelector('[data-detail-navigation]');
  const root = document.querySelector('[data-detail-main-scroll]') as HTMLElement;
  expect(wrapper?.classList.contains('@[60rem]/detail-panel:hidden')).toBe(true);
  expect(wrapper?.contains(screen.getByRole('navigation', { name: '섹션 이동' }))).toBe(true);
  root.getBoundingClientRect = () => ({ top: 0, bottom: 400, left: 0, right: 100, width: 100, height: 400 }) as DOMRect;
  (document.querySelector('[data-anchor="compose"]') as HTMLElement).getBoundingClientRect = () =>
    ({ top: 900, bottom: 920, left: 0, right: 100, width: 100, height: 20 }) as DOMRect;
  fireEvent.click(screen.getByRole('button', { name: '작성' }));
  expect(scrolled.at(-1)).toBe(root);
});

it('declares no navigation when the body hands over no sections', () => {
  state.full = false;
  mount();
  expect(document.querySelector('[data-detail-navigation]')).toBeNull();
});

it('draws the notice of the detail outside the scroll that holds the body and the composer', () => {
  state.notice = true;
  mount();
  const notice = screen.getByRole('alert');
  expect(notice.closest('[data-detail-main-scroll]')).toBeNull();
  expect(notice.closest('[role="dialog"]')?.contains(screen.getByLabelText('Composer'))).toBe(true);
});

it('returns focus to the named list button when the VOC detail closes', async () => {
  function Inbox() {
    const [open, setOpen] = useState(false);
    return (
      <I18nProvider>
        <DetailPanelSlotProvider>
          <Host />
          <ListTable label="VOC 목록" columns={[{ id: 'title', label: '제목' }]} openColumn="title" gridClassName="grid-cols-1">
            <ListTableRow selected={open} onSelect={() => setOpen(true)}>
              <ListTableCell column="title">범례가 겹칩니다</ListTableCell>
            </ListTableRow>
          </ListTable>
          {open && <VocDetailDrawer vocId="voc" onClose={() => setOpen(false)} />}
        </DetailPanelSlotProvider>
      </I18nProvider>
    );
  }

  render(<Inbox />);
  const opener = screen.getByRole('button', { name: /^제목 범례가 겹칩니다/ });
  fireEvent.click(screen.getByText('범례가 겹칩니다'));
  const close = await screen.findByRole('button', { name: '상세 닫기' });
  close.focus();
  fireEvent.click(close);
  expect(document.activeElement === opener).toBe(true);
});

// #5131: the detail takes focus on «상세 닫기» while the Enter that opened it is still held; its repeats must not close it.
it('keeps the detail open under the held Enter that opened it and closes it on a separate press', async () => {
  function Inbox() {
    const [open, setOpen] = useState(false);
    return (
      <I18nProvider>
        <DetailPanelSlotProvider>
          <Host />
          <ListTable label="VOC 목록" columns={[{ id: 'title', label: '제목' }]} openColumn="title" gridClassName="grid-cols-1">
            <ListTableRow selected={open} onSelect={() => setOpen(true)}>
              <ListTableCell column="title">범례가 겹칩니다</ListTableCell>
            </ListTableRow>
          </ListTable>
          {open && <VocDetailDrawer vocId="voc" onClose={() => setOpen(false)} />}
        </DetailPanelSlotProvider>
      </I18nProvider>
    );
  }

  const user = userEvent.setup();
  render(<Inbox />);
  screen.getByRole('button', { name: /^제목 범례가 겹칩니다/ }).focus();
  // One held Enter: its first keydown opens the row, its repeats reach the close button that then took focus.
  await user.keyboard('{Enter>3}');
  expect(document.activeElement === screen.getByRole('button', { name: '상세 닫기' })).toBe(true);
  expect(screen.getByRole('dialog') !== null).toBe(true);

  await user.keyboard('{/Enter}');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
});
