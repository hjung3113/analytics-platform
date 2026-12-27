// @vitest-environment jsdom
// The 설비 등록 and EV Template 승격 dialogs keep typed text until it is sent or thrown away on purpose (#4801).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import EqvStudio from '../EqvStudio';
import { FIXTURE, createServer, mountAt } from '../test-support';
import * as onboarding from '../onboarding/test-support';

vi.mock('@eqv/renderer', async () => ({ ...(await vi.importActual<typeof import('@eqv/renderer')>('@eqv/renderer')), TopViewer: () => <div data-testid="viewer" /> }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};
vi.setConfig({ testTimeout: 30000 });
const slow = { timeout: 8000 };
const REVISION = `sha256:${'d'.repeat(64)}`;

const asking = () => screen.queryByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
const answer = (name: '버리기' | '계속 작성') => fireEvent.click(within(asking()!).getByRole('button', { name }));
const reloadAsks = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };

/** Each form: how it opens, its own dialog, the text fields, a complete entry to send, and a refusal for the next send. */
const forms = {
  '설비 등록': {
    open: async () => {
      const server = onboarding.createServer();
      onboarding.mountAt(server, 'engineer');
      fireEvent.click(await screen.findByRole('button', { name: '설비 등록' }, slow));
      return { sent: () => server.state.writes.length };
    },
    dialog: () => screen.queryByRole('dialog', { name: '설비 등록' }),
    fields: [/설비 ID/, /이름/],
    taken: 'eqsynth01', free: 'PM77',
    fill: async (id: string) => {
      const dialog = screen.getByRole('dialog', { name: '설비 등록' });
      fireEvent.change(within(dialog).getByLabelText(/설비 ID/), { target: { value: id } });
      fireEvent.change(within(dialog).getByLabelText(/이름/), { target: { value: '합성 설비' } });
      const model = within(dialog).getByLabelText(/Model/);
      fireEvent.keyDown(model, { key: 'ArrowDown' });
      fireEvent.click((await screen.findAllByRole('option'))[0]!);
      fireEvent.click(within(dialog).getByRole('button', { name: '등록' }));
    },
  },
  'EV Template 승격': {
    open: async () => {
      const server = createServer();
      server.state.revisions.push({ id: 'rev-0', layoutId: FIXTURE.id, revision: REVISION, document: structuredClone(FIXTURE), publishedAt: '2026-11-10T01:02:00.000Z' });
      server.state.templates.push({ id: 'tpl-0', templateId: 'taken', name: 'Taken', promotedFromLayoutId: FIXTURE.id, promotedFromRevision: REVISION, document: {}, createdAt: '2026-11-10T00:00:00.000Z' });
      mountAt(server, 'both', <EqvStudio />, `&revision=${REVISION}`);
      await waitFor(() => expect((screen.getByRole('button', { name: 'EV Template으로 승격' }) as HTMLButtonElement).disabled).toBe(false), slow);
      fireEvent.click(screen.getByRole('button', { name: 'EV Template으로 승격' }));
      return { sent: () => server.state.writes.length };
    },
    dialog: () => screen.queryByRole('alertdialog', { name: 'EV Template으로 승격할까요?' }),
    fields: [/^ID/, /^이름/],
    taken: 'taken', free: 'my-template',
    fill: async (id: string) => {
      const dialog = screen.getByRole('alertdialog', { name: 'EV Template으로 승격할까요?' });
      fireEvent.change(within(dialog).getByLabelText(/^ID/), { target: { value: id } });
      fireEvent.change(within(dialog).getByLabelText(/^이름/), { target: { value: '합성 Template' } });
      fireEvent.click(within(dialog).getByRole('button', { name: '승격' }));
    },
  },
};

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

describe.each(Object.entries(forms))('%s', (_name, form) => {
  const dialog = async () => { await waitFor(() => expect(form.dialog()).toBeTruthy(), slow); return form.dialog()!; };
  const closes = {
    취소: () => fireEvent.click(within(form.dialog()!).getByRole('button', { name: '취소' })),
    Esc: () => fireEvent.keyDown(form.dialog()!, { key: 'Escape' }),
  };

  it.each(form.fields.flatMap(field => Object.entries(closes).map(([name, close]) => [field, name, close] as const)))('typed %s: %s asks first', async (field, _close, close) => {
    await form.open();
    const input = within(await dialog()).getByLabelText(field) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'sample' } });
    close();
    expect(asking()).toBeTruthy();
    answer('계속 작성');
    expect(input.value).toBe('sample');
    close();
    answer('버리기');
    await waitFor(() => expect(form.dialog()).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  it.each(form.fields)('leaving asks with typed %s', async field => {
    await form.open();
    fireEvent.change(within(await dialog()).getByLabelText(field), { target: { value: 'sample' } });
    expect(reloadAsks()).toBe(true);
  });

  it.each(Object.entries(closes))('nothing typed: %s closes without a question', async (_close, close) => {
    await form.open();
    await dialog();
    expect(reloadAsks()).toBe(false);
    close();
    expect(asking()).toBeNull();
    await waitFor(() => expect(form.dialog()).toBeNull());
  });

  it('a successful send closes without a question', async () => {
    const { sent } = await form.open();
    await dialog();
    await form.fill(form.free);
    await waitFor(() => expect(form.dialog()).toBeNull(), slow);
    expect(sent()).toBe(1);
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it('a refused send keeps the text and still asks', async () => {
    await form.open();
    await dialog();
    await form.fill(form.taken);
    await within(form.dialog()!).findByRole('alert', {}, slow);
    expect((within(form.dialog()!).getByLabelText(form.fields[0]!) as HTMLInputElement).value).toBe(form.taken);
    expect(reloadAsks()).toBe(true);
    closes.취소();
    expect(asking()).toBeTruthy();
  });
});
