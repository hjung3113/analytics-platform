// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { lazy } from 'react';
import { PenTool } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { NO_FEATURES, contextCapabilities, groupId, menuPermission, spaceId, type ActionResponse, type MenuAction, type MenuQuery } from '@ap/contracts';
import { manifests } from '../../index';
import { setModelTopView } from '../../model-topview-slot';
import { TopViewSection } from './TopViewSection';
import { ok } from './test-support';

const MODEL = '00000003-0000-4000-8000-000000000008';
const REV = `sha256:${'ab12cd34'.repeat(8)}`;
// Oldest release first, as the server answers; s2 was created before s1 only in the profile's summary (release order is what counts here).
const softwareOptions = [
  { softwareId: 's1', version: 'v1.0', releaseOrder: 1 },
  { softwareId: 's2', version: 'v2.0', releaseOrder: 2 },
];
const resolved = (patch = {}) => ({ linkId: 'l1', fromSoftwareId: null, fromSoftwareVersion: null, layoutId: 'demo-layout', revision: REV, document: { id: 'demo-layout' }, publishedAt: '2026-10-05T00:00:00.000Z', ...patch });
const link = { linkId: 'l1', fromSoftwareId: null, fromSoftwareVersion: null, layoutId: 'demo-layout', revision: REV, version: 'l1:3' };
const linked = (patch = {}) => ({ target: { softwareId: 's2', version: 'v2.0' }, resolved: resolved(), links: [link], softwareOptions, ...patch });
const unlinked = { target: { softwareId: 's2', version: 'v2.0' }, resolved: null, links: [], softwareOptions };

const studio = { id: 'eqv-studio', primary: true, group: groupId('topviewStudio'), label: { ko: '레이아웃', en: 'Layouts' }, description: { ko: '편집', en: 'Edit' }, path: '/tools/eqv-studio', icon: PenTool,
  permission: menuPermission('eqv-studio:view'), requiresScope: false, context: contextCapabilities({ time: 'unsupported', roomNames: 'unsupported', condition: 'unsupported', selection: 'unsupported' }),
  pageType: 'catalog' as const, features: NO_FEATURES, pageKeys: ['layout', 'revision', 'template'], component: lazy(async () => ({ default: () => null })) };
const models = { id: 'log-models', primary: true, group: groupId('logModels'), label: { ko: '모델 목록', en: 'Models' }, description: { ko: '모델 등록', en: 'Model registration' }, path: '/log/models', icon: PenTool,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities(), pageType: 'management' as const, features: NO_FEATURES, pageKeys: ['register'], component: lazy(async () => ({ default: () => null })) };
const space = { id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-models' };
const groups = [
  { id: groupId('logKnowledge'), label: { ko: '지식', en: 'Knowledge' }, icon: PenTool, space: spaceId('logDev') },
  { id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: PenTool, space: spaceId('logDev') },
];
const studioGroup = { id: groupId('topviewStudio'), label: { ko: '스튜디오', en: 'Studio' }, icon: PenTool, space: spaceId('logDev') };
const registryWith = (withStudio: boolean) => createRegistry({
  permissions: [menuPermission('knowledge:catalog-manage'), menuPermission('eqv-studio:view')], spaces: [space], groups: withStudio ? [...groups, studioGroup] : groups,
  menus: withStudio ? [...manifests, models, studio] : [...manifests, models],
});

let queries: MenuQuery[] = [];
let writes: MenuAction[] = [];
let answer: (params: { softwareId?: string }) => unknown = () => unlinked;
let actionResult: Record<string, unknown> = { outcome: 'ok', data: { linkId: 'l1', version: 'l1:4' }, version: 'l1:4', fieldErrors: [], replayed: false };
let optionsAnswer: () => unknown = () => ok({ rows: revisionRows });
const revisionRows = [{ layoutId: 'demo-layout', revision: REV, publishedAt: '2026-10-05T00:00:00.000Z' }];

function mount(opts: { perms?: string[]; studio?: boolean; canEdit?: boolean; modelId?: string } = {}) {
  const session = testSession((opts.perms ?? ['platform:view', 'knowledge:catalog-manage', 'eqv-studio:view']) as Parameters<typeof testSession>[0], { user: { id: 'u', name: 'u', title: { ko: '사용자', en: 'User' } } });
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      queries.push(req);
      if (req.endpoint === 'logKnowledge.modelTopView') return ok(await answer(req.params as { softwareId?: string }));
      if (req.endpoint === 'logKnowledge.topViewRevisionOptions') return optionsAnswer() as never;
      return ok({ rows: [], total: 0 });
    },
    menuAction: async (req: MenuAction) => { writes.push(req); return { correlationId: 'tv', ...actionResult } as unknown as ActionResponse<never>; },
  });
  window.history.replaceState(null, '', `/logDev/log-knowledge-model/${opts.modelId ?? MODEL}?v=1`);
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registryWith(opts.studio ?? true)}>
    <TopViewSection modelId={opts.modelId ?? MODEL} canEdit={opts.canEdit ?? true} /></PlatformProvider></I18nProvider>);
}
// The applied line contains styled ID/hash spans; match its complete paragraph text.
const appliedText = (text: string | RegExp) => (_: string, node: Element | null) =>
  node?.tagName === 'P' && (typeof text === 'string' ? node.textContent === text : text.test(node.textContent ?? ''));
const slow = { timeout: 8000 };
/** The `-error` element among a control's `aria-describedby` ids. */
const describedError = (control: HTMLElement): HTMLElement => {
  const id = (control.getAttribute('aria-describedby') ?? '').split(' ').find(part => part.endsWith('-error'));
  const element = id ? document.getElementById(id) : null;
  if (!element) throw new Error(`no error described by ${control.id}`);
  return element;
};
vi.setConfig({ testTimeout: 20000 });
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  queries = []; writes = []; answer = () => unlinked; actionResult = { outcome: 'ok', data: { linkId: 'l1', version: 'l1:4' }, version: 'l1:4', fieldErrors: [], replayed: false };
  optionsAnswer = () => ok({ rows: revisionRows });
  setModelTopView(props => <div data-testid="drawing">{props.layoutId}|{props.revision}</div>);
});
afterEach(() => { cleanup(); setModelTopView(null); vi.restoreAllMocks(); });

describe('Top View section resolution', () => {
  it('unlinked: 미연결 and one muted line, no drawing', async () => {
    mount();
    expect(await screen.findByText('미연결', {}, slow)).toBeTruthy();
    expect(screen.getByText('연결된 Top View가 없습니다')).toBeTruthy();
    expect(screen.queryByTestId('drawing')).toBeNull();
  });

  it('shortens the layout UUID in the applied TopView label', async () => {
    const layoutId = 'c0b75f16-9f03-4344-97be-373b68c05522';
    answer = () => linked({ resolved: resolved({ layoutId }) });
    mount();
    expect(await screen.findByText('c0b75f16…')).toBeTruthy();
    expect(screen.getByTestId('drawing').textContent).toBe(`${layoutId}|${REV}`);
  });
  it('linked model default: header line names the default, Layout and short hash; the slot gets the Revision', async () => {
    answer = () => linked();
    mount();
    expect(await screen.findByText(appliedText('적용: 모델 기본 · Layout demo-layout · Revision ab12cd34'), {}, slow)).toBeTruthy();
    expect(screen.getByTestId('drawing').textContent).toBe(`demo-layout|${REV}`);
  });

  it('linked SW row: the header names the start SW version', async () => {
    answer = () => linked({ resolved: resolved({ fromSoftwareId: 's1', fromSoftwareVersion: 'v1.0' }) });
    mount();
    expect(await screen.findByText(appliedText(/^적용: v1\.0 · Layout demo-layout/), {}, slow)).toBeTruthy();
  });

  it('unavailable Revision: says so and draws nothing', async () => {
    answer = () => ({ ...unlinked, resolvedError: 'revision_unavailable', links: [link] });
    mount();
    expect(await screen.findByText('연결된 Revision을 읽을 수 없습니다', {}, slow)).toBeTruthy();
    expect(screen.queryByTestId('drawing')).toBeNull();
    expect(screen.queryByText('미연결')).toBeNull();
  });

  it('slot unset: header stays, a plain sentence replaces the drawing', async () => {
    setModelTopView(null);
    answer = () => linked();
    mount();
    expect(await screen.findByText('이 화면에서는 Top View를 표시할 수 없습니다', {}, slow)).toBeTruthy();
    expect(screen.getByText(appliedText(/^적용: /))).toBeTruthy();
    expect(screen.queryByTestId('drawing')).toBeNull();
  });

  it('기준 SW switch reads again with softwareId', async () => {
    answer = p => linked(p.softwareId === 's1' ? { resolved: resolved({ fromSoftwareId: 's1', fromSoftwareVersion: 'v1.0' }) } : {});
    mount();
    await screen.findByText(appliedText(/^적용: 모델 기본/), {}, slow);
    expect(queries.find(q => q.endpoint === 'logKnowledge.modelTopView')?.params).toEqual({ modelId: MODEL });
    fireEvent.click(screen.getByRole('combobox', { name: '기준 SW' }));
    fireEvent.click(await screen.findByRole('option', { name: 'v1.0' }, slow));
    expect(await screen.findByText(appliedText(/^적용: v1\.0/), {}, slow)).toBeTruthy();
    expect(queries.filter(q => q.endpoint === 'logKnowledge.modelTopView').at(-1)?.params).toEqual({ modelId: MODEL, softwareId: 's1' });
  });
});

describe('Studio link', () => {
  beforeEach(() => { answer = () => linked(); });
  it('is shown with the layout and revision page keys when the menu is registered and allowed', async () => {
    mount();
    const a = await screen.findByRole('link', { name: 'Studio에서 열기' }, slow);
    const href = a.getAttribute('href') ?? '';
    expect(href).toContain('eqv-studio');
    expect(href).toContain('layout=demo-layout');
    expect(href).toContain(`revision=${encodeURIComponent(REV)}`);
  });
  it('is hidden when the viewer lacks the Studio permission', async () => {
    mount({ perms: ['platform:view', 'knowledge:catalog-manage'] });
    await screen.findByText(appliedText(/^적용: /), {}, slow);
    expect(screen.queryByRole('link', { name: 'Studio에서 열기' })).toBeNull();
  });
  it('reports the absent Studio as an optional link target at assembly (06 §22, #1903)', () => {
    expect(registryWith(true).missingLinkTargets).toEqual([]);
    expect(registryWith(false).missingLinkTargets).toEqual([{ menuId: 'log-knowledge-model', target: 'eqv-studio', level: 'optional' }]);
  });
  it('is hidden when the Studio menu is not registered', async () => {
    mount({ studio: false });
    await screen.findByText(appliedText(/^적용: /), {}, slow);
    expect(screen.queryByRole('link', { name: 'Studio에서 열기' })).toBeNull();
  });
});

describe('manager controls', () => {
  it('renders the row unlink action as a bordered button', async () => {
    answer = () => linked();
    mount();
    const row = await screen.findByRole('listitem');
    const unlink = within(row).getByRole('button', { name: '해제' });
    expect(unlink.classList.contains('border-border-subtle')).toBe(true);
  });

  it('are absent for a reader', async () => {
    answer = () => linked();
    mount({ canEdit: false });
    await screen.findByText(appliedText(/^적용: /), {}, slow);
    expect(screen.queryByRole('button', { name: 'Top View 연결' })).toBeNull();
    expect(screen.queryByRole('button', { name: '해제' })).toBeNull();
    expect(queries.some(q => q.endpoint === 'logKnowledge.topViewRevisionOptions')).toBe(false);
  });

  async function openDialog() {
    fireEvent.click(await screen.findByRole('button', { name: 'Top View 연결' }, slow));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('combobox', { name: 'Revision' }));
    fireEvent.click(await screen.findByRole('option', { name: /demo-layout · ab12cd34/ }, slow));
    return dialog;
  }

  it('links the model default with expectedVersion 0', async () => {
    mount();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '연결' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ action: 'logKnowledge.linkTopView', input: { modelId: MODEL, fromSoftwareId: null, layoutId: 'demo-layout', revision: REV }, expectedVersion: '0' });
  });

  it('replaces an existing (model, start SW) row with its version after saying so', async () => {
    answer = () => linked();
    mount();
    const dialog = await openDialog();
    expect(within(dialog).getByText(/이 Revision으로 바꿉니다/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '연결' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ expectedVersion: 'l1:3' });
  });

  it('shows a server field error on the field', async () => {
    actionResult = { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['revision'], code: 'revision_not_found' }], replayed: false };
    mount();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '연결' }));
    const trigger = within(dialog).getByRole('combobox', { name: 'Revision' });
    await waitFor(() => expect(trigger.getAttribute('aria-invalid')).toBe('true'), slow);
    const error = describedError(trigger);
    expect(error.textContent).toContain('Revision을 찾을 수 없거나');
    expect(error.getAttribute('role')).toBeNull();
    // The field-only rejection is announced once, by the form line.
    const alerts = within(dialog).getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toBe('표시된 칸을 확인해 주세요.');
  });

  it('announces a second identical server rejection again with a new alert', async () => {
    actionResult = { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['revision'], code: 'revision_not_found' }], replayed: false };
    mount();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '연결' }));
    const first = await within(dialog).findByRole('alert', {}, slow);
    expect(first.textContent).toBe('표시된 칸을 확인해 주세요.');
    fireEvent.click(within(dialog).getByRole('button', { name: '연결' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    await waitFor(() => {
      const alerts = within(dialog).getAllByRole('alert');
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).not.toBe(first);
      expect(alerts[0]?.textContent).toBe('표시된 칸을 확인해 주세요.');
    });
  });

  it('ties a server 적용 시작 SW error to its picker and announces the form line once', async () => {
    actionResult = { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['fromSoftwareId'], code: 'software_not_of_model' }], replayed: false };
    mount();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '연결' }));
    const trigger = within(dialog).getByRole('combobox', { name: '적용 시작 SW' });
    await waitFor(() => expect(trigger.getAttribute('aria-invalid')).toBe('true'), slow);
    const error = describedError(trigger);
    expect(error.textContent).toBe('선택한 모델의 SW 버전 필요');
    expect(error.getAttribute('role')).toBeNull();
    expect(within(dialog).getAllByRole('alert').map(a => a.textContent)).toEqual(['표시된 칸을 확인해 주세요.']);
  });

  it('unlinks after the confirm dialog, with the row version', async () => {
    answer = () => linked();
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '해제' }, slow));
    expect(writes).toHaveLength(0);
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: '해제' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ action: 'logKnowledge.unlinkTopView', input: { modelId: MODEL, fromSoftwareId: null }, expectedVersion: 'l1:3' });
  });
});

describe('기준 SW stays in every state', () => {
  const byTarget = (p: { softwareId?: string }) => p.softwareId === 's1' ? unlinked : linked();
  const pick = async (name: string) => {
    fireEvent.click(screen.getByRole('combobox', { name: '기준 SW' }));
    fireEvent.click(await screen.findByRole('option', { name }, slow));
  };

  it('linked → unlinked → linked: the selector stays and shows the current selection', async () => {
    answer = byTarget;
    mount();
    await screen.findByText(appliedText(/^적용: /), {}, slow);
    expect(screen.getByRole('combobox', { name: '기준 SW' }).textContent).toContain('v2.0');
    await pick('v1.0');
    expect(await screen.findByText('미연결', {}, slow)).toBeTruthy();
    expect((await screen.findByRole('combobox', { name: '기준 SW' }, slow)).textContent).toContain('v1.0');
    await pick('v2.0');
    expect(await screen.findByText(appliedText(/^적용: /), {}, slow)).toBeTruthy();
  });

  it('Revision unavailable → available', async () => {
    answer = p => p.softwareId === 's1' ? linked() : { ...unlinked, resolvedError: 'revision_unavailable', links: [link] };
    mount();
    expect(await screen.findByText('연결된 Revision을 읽을 수 없습니다', {}, slow)).toBeTruthy();
    expect(screen.getByRole('combobox', { name: '기준 SW' }).textContent).toContain('v2.0');
    await pick('v1.0');
    expect(await screen.findByText(appliedText(/^적용: /), {}, slow)).toBeTruthy();
  });

  it('is absent only when the model has no SW option', async () => {
    answer = () => ({ ...linked(), softwareOptions: [] });
    mount();
    await screen.findByText(appliedText(/^적용: /), {}, slow);
    expect(screen.queryByRole('combobox', { name: '기준 SW' })).toBeNull();
  });
});

describe('SW choices come from the visible release-ordered list', () => {
  // Release order differs from the creation order of any profile summary, and there are more SWs than a capped summary would hold.
  const many = Array.from({ length: 7 }, (_, i) => ({ softwareId: `w${i}`, version: `r${i}`, releaseOrder: i + 1 }));
  it('both pickers offer every option, newest release first, in the same order', async () => {
    answer = () => linked({ softwareOptions: many, target: { softwareId: 'w6', version: 'r6' } });
    mount();
    await screen.findByText(appliedText(/^적용: /), {}, slow);
    const names = () => screen.getAllByRole('option').map(o => o.textContent);
    fireEvent.click(screen.getByRole('combobox', { name: '기준 SW' }));
    const base = names();
    expect(base).toEqual(['r6', 'r5', 'r4', 'r3', 'r2', 'r1', 'r0']);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: 'Top View 연결' }, slow));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('combobox', { name: '적용 시작 SW' }));
    expect(names()).toEqual(['모델 기본', ...base]);
  });
});

describe('Revision choice and options states', () => {
  const openLink = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Top View 연결' }, slow)); return screen.findByRole('dialog'); };

  // Submitting an untouched picker would write a link the user has yet to confirm.
  it('an untouched picker does not submit: the dialog stays with a field error', async () => {
    mount();
    const dialog = await openLink();
    await within(dialog).findByText(/게시된 Revision을 골라/, {}, slow);
    fireEvent.click(within(dialog).getByRole('button', { name: '연결' }));
    const trigger = within(dialog).getByRole('combobox', { name: 'Revision' });
    await waitFor(() => expect(trigger.getAttribute('aria-invalid')).toBe('true'));
    const error = describedError(trigger);
    expect(error.textContent).toBe('Revision을 골라 주세요');
    expect(error.getAttribute('role')).toBeNull();
    // A blocked submit moves focus to the field, whose description reads the error; nothing else is announced.
    expect(document.activeElement).toBe(trigger);
    expect(within(dialog).queryAllByRole('alert')).toHaveLength(0);
    expect(writes).toHaveLength(0);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('loading, empty and failed reads show three different lines; failed offers a retry', async () => {
    let release: (v: unknown) => void = () => undefined;
    optionsAnswer = () => new Promise(resolve => { release = resolve; }) as never;
    mount();
    const dialog = await openLink();
    expect(await within(dialog).findByText('Revision 목록을 불러오는 중…', {}, slow)).toBeTruthy();
    release(ok({ rows: [] }));
    expect(await within(dialog).findByText('게시된 Revision이 없습니다', {}, slow)).toBeTruthy();
    expect(within(dialog).queryByText('Revision 목록을 불러오는 중…')).toBeNull();
  });

  it('a failed read says so and the retry reads again', async () => {
    let calls = 0;
    optionsAnswer = () => (++calls === 1 ? ({ outcome: 'error', data: null, message: 'network_error', assessments: [], trust: null, correlationId: 'e', recovery: { retryable: true } } as never) : ok({ rows: revisionRows }));
    mount();
    const dialog = await openLink();
    expect(await within(dialog).findByText('데이터를 불러오지 못했습니다', {}, slow)).toBeTruthy();
    expect(within(dialog).queryByText('게시된 Revision이 없습니다')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(within(dialog).queryByText(/불러오지 못했습니다/)).toBeNull(), slow);
  });
});

describe('focus after a successful unlink', () => {
  const l = (id: string, from: string | null, label: string | null) => ({ ...link, linkId: id, fromSoftwareId: from, fromSoftwareVersion: label, version: `${id}:1` });
  const three = [l('a', null, null), l('b', 's1', 'v1.0'), l('c', 's2', 'v2.0')];
  const unlinkRow = async (index: number, remaining: ReturnType<typeof l>[]) => {
    fireEvent.click((await screen.findAllByRole('button', { name: '해제' }, slow))[index]!);
    const confirm = await screen.findByRole('alertdialog');
    answer = () => linked({ links: remaining });
    fireEvent.click(within(confirm).getByRole('button', { name: '해제' }));
  };

  it('moves to the next 해제 button, else the previous, else Top View 연결', async () => {
    answer = () => linked({ links: three });
    mount();
    await unlinkRow(1, [three[0]!, three[2]!]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: '해제' })).toHaveLength(2), slow);
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('button', { name: '해제' })[1]), slow);
    await unlinkRow(1, [three[0]!]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('button', { name: '해제' })[0]), slow);
    await unlinkRow(0, []);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Top View 연결' })), slow);
  });

  it('keeps focus where the user moved it while the list refreshes after unlink', async () => {
    answer = () => linked({ links: three });
    mount();
    const unlinkButtons = await screen.findAllByRole('button', { name: '해제' }, slow);
    fireEvent.click(unlinkButtons[1]!);
    const dialog = await screen.findByRole('alertdialog');
    let finishRefresh!: (data: ReturnType<typeof linked>) => void;
    const refresh = new Promise<ReturnType<typeof linked>>(resolve => { finishRefresh = resolve; });
    answer = () => refresh;
    fireEvent.click(within(dialog).getByRole('button', { name: '해제' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), slow);
    expect(screen.getAllByRole('button', { name: '해제' })).toHaveLength(3);
    const softwarePicker = screen.getByRole('combobox', { name: '기준 SW' });
    softwarePicker.focus();
    expect(document.activeElement).toBe(softwarePicker);

    finishRefresh(linked({ links: [three[0]!, three[2]!] }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: '해제' })).toHaveLength(2), slow);
    expect(document.activeElement).toBe(softwarePicker);
  });
});


describe('MEN-8 unlinked model', () => {
  it('an unlinked model shows 미연결', async () => {
    mount({ modelId: '00000003-0000-4000-8000-000000000009' });
    const section = document.body;
    expect(await within(section).findByText('미연결', { exact: true }, slow)).toBeTruthy();
    expect(within(section).getByText('연결된 Top View가 없습니다', { exact: true })).toBeTruthy();
    expect(within(section).queryByTestId('model-topview-slot')).toBeNull();
  });
});

describe('Top View Revision sibling outcomes', () => {
  it.each([...[['forbidden', '이 Scope에 접근 권한이 없습니다'], ['too_large', '조회 범위가 너무 큽니다']], ['empty', '게시된 Revision이 없습니다']] as const)('shows %s and keeps the dialog closable', async (outcome, title) => {
    optionsAnswer = () => ({ ...ok(null), outcome });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Top View 연결' }, slow));
    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByText(title)).closest('[role=status]')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('focus continuity across 기준 SW reads (#4819)', () => {
  it('keeps focus on 기준 SW while the read runs and after it settles', async () => {
    let resolveNext: ((value: ReturnType<typeof linked>) => void) | null = null;
    answer = p => {
      if (p.softwareId === 's1') return new Promise(resolve => { resolveNext = resolve; });
      return linked();
    };
    mount();
    await screen.findByText(appliedText(/^적용: 모델 기본/), {}, slow);

    const trigger = screen.getByRole('combobox', { name: '기준 SW' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: 'v1.0' }, slow));
    await waitFor(() => expect(resolveNext).not.toBeNull());
    expect(document.activeElement).toBe(trigger);

    resolveNext!(linked({ target: { softwareId: 's1', version: 'v1.0' }, resolved: resolved({ fromSoftwareId: 's1', fromSoftwareVersion: 'v1.0' }) }));
    await screen.findByText(appliedText(/^적용: v1\.0/), {}, slow);
    expect(document.activeElement).toBe(trigger);
  });

  it('does not steal focus moved elsewhere while a 기준 SW read is in flight', async () => {
    let resolveNext: ((value: ReturnType<typeof linked>) => void) | null = null;
    answer = p => {
      if (p.softwareId === 's1') return new Promise(resolve => { resolveNext = resolve; });
      return linked();
    };
    mount();
    await screen.findByText(appliedText(/^적용: 모델 기본/), {}, slow);

    const trigger = screen.getByRole('combobox', { name: '기준 SW' });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: 'v1.0' }, slow));
    await waitFor(() => expect(resolveNext).not.toBeNull());

    const outside = document.createElement('button');
    outside.textContent = 'outside';
    document.body.append(outside);
    try {
      outside.focus();
      expect(document.activeElement).toBe(outside);

      resolveNext!(linked({ target: { softwareId: 's1', version: 'v1.0' }, resolved: resolved({ fromSoftwareId: 's1', fromSoftwareVersion: 'v1.0' }) }));
      await screen.findByText(appliedText(/^적용: v1\.0/), {}, slow);
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it('drops cached SW options when modelId changes', async () => {
    const MODEL_B = '00000003-0000-4000-8000-000000000099';
    let resolveB: ((value: ReturnType<typeof linked>) => void) | null = null;
    const session = testSession(['platform:view', 'knowledge:catalog-manage', 'eqv-studio:view'] as Parameters<typeof testSession>[0], { user: { id: 'u', name: 'u', title: { ko: '사용자', en: 'User' } } });
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async (req: MenuQuery) => {
        if (req.endpoint === 'logKnowledge.modelTopView') {
          const p = req.params as { modelId?: string };
          if (p.modelId === MODEL_B) return ok(await new Promise<ReturnType<typeof linked>>(resolve => { resolveB = resolve; }));
          return ok(linked());
        }
        return ok({ rows: [], total: 0 });
      },
      menuAction: async () => ({ correlationId: 'tv', ...actionResult } as unknown as ActionResponse<never>),
    });
    const registry = registryWith(true);
    window.history.replaceState(null, '', `/logDev/log-knowledge-model/${MODEL}?v=1`);
    const view = render(
      <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <TopViewSection modelId={MODEL} canEdit />
      </PlatformProvider></I18nProvider>,
    );
    await screen.findByRole('combobox', { name: '기준 SW' }, slow);

    view.rerender(
      <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <TopViewSection modelId={MODEL_B} canEdit />
      </PlatformProvider></I18nProvider>,
    );
    await waitFor(() => expect(resolveB).not.toBeNull());
    expect(screen.queryByRole('combobox', { name: '기준 SW' })).toBeNull();

    resolveB!(linked({ softwareOptions: [{ softwareId: 'sb1', version: 'v9.0', releaseOrder: 1 }], target: { softwareId: 'sb1', version: 'v9.0' } }));
    const nextTrigger = await screen.findByRole('combobox', { name: '기준 SW' }, slow);
    expect(nextTrigger.textContent).toContain('v9.0');
  });

  it('drops former SW options and selection on failure, refusal, missing model, and closed gate (#4819-R)', async () => {
    let mode: 'ok' | 'error' | 'forbidden' | 'missing' = 'ok';
    let currentSession = testSession(['platform:view', 'knowledge:catalog-manage', 'eqv-studio:view'] as Parameters<typeof testSession>[0], { user: { id: 'u', name: 'u', title: { ko: '사용자', en: 'User' } } });
    const listeners = new Set<() => void>();
    const adapter = testAdapter({
      session: () => currentSession,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      menuQuery: async (req: MenuQuery) => {
        if (req.endpoint === 'logKnowledge.modelTopView') {
          if (mode === 'error') return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'tv' } as unknown as ReturnType<typeof ok>;
          if (mode === 'forbidden') return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'tv' } as unknown as ReturnType<typeof ok>;
          if (mode === 'missing') return ok(null);
          return ok(linked());
        }
        return ok({ rows: [], total: 0 });
      },
      menuAction: async () => ({ correlationId: 'tv', ...actionResult } as unknown as ActionResponse<never>),
    });
    const registry = registryWith(true);
    window.history.replaceState(null, '', `/logDev/log-knowledge-model/${MODEL}?v=1`);
    render(
      <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <TopViewSection modelId={MODEL} canEdit />
      </PlatformProvider></I18nProvider>,
    );
    const region = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[aria-label="Top View"][tabindex="-1"]');
      if (!el) throw new Error('Missing Top View region');
      return el;
    }, slow);
    const trigger = await screen.findByRole('combobox', { name: '기준 SW' }, slow);
    expect(trigger.textContent).toContain('v2.0');

    // 1. Failure after pick: drops options & selection, focuses Top View region.
    mode = 'error';
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: 'v1.0' }, slow));
    await waitFor(() => expect(screen.queryByRole('combobox', { name: '기준 SW' })).toBeNull(), slow);
    expect(region.textContent).not.toContain('v1.0');
    expect(region.textContent).not.toContain('v2.0');
    await waitFor(() => expect(document.activeElement).toBe(region), slow);

    // Recover to ok.
    mode = 'ok';
    currentSession = testSession(['platform:view', 'knowledge:catalog-manage', 'eqv-studio:view'] as Parameters<typeof testSession>[0], { user: { id: 'u1', name: 'u1', title: { ko: '사용자1', en: 'User1' } } });
    listeners.forEach(l => l());
    const trigger2 = await screen.findByRole('combobox', { name: '기준 SW' }, slow);
    expect(trigger2.textContent).toContain('v2.0');

    // 2. Refusal (403) after pick: drops options & selection.
    mode = 'forbidden';
    fireEvent.click(trigger2);
    fireEvent.click(await screen.findByRole('option', { name: 'v1.0' }, slow));
    await waitFor(() => expect(screen.queryByRole('combobox', { name: '기준 SW' })).toBeNull(), slow);
    expect(region.textContent).not.toContain('v1.0');
    expect(region.textContent).not.toContain('v2.0');

    // 3. Missing model (ok: null) after session refresh.
    mode = 'ok';
    currentSession = testSession(['platform:view', 'knowledge:catalog-manage', 'eqv-studio:view'] as Parameters<typeof testSession>[0], { user: { id: 'u2', name: 'u2', title: { ko: '사용자2', en: 'User2' } } });
    listeners.forEach(l => l());
    const trigger3 = await screen.findByRole('combobox', { name: '기준 SW' }, slow);
    mode = 'missing';
    fireEvent.click(trigger3);
    fireEvent.click(await screen.findByRole('option', { name: 'v1.0' }, slow));
    await waitFor(() => expect(screen.queryByRole('combobox', { name: '기준 SW' })).toBeNull(), slow);
    expect(region.textContent).not.toContain('v1.0');
    expect(region.textContent).not.toContain('v2.0');

    // 4. Permission change (lost platform:view): drops options & selection.
    mode = 'ok';
    currentSession = testSession(['platform:view', 'knowledge:catalog-manage', 'eqv-studio:view'] as Parameters<typeof testSession>[0], { user: { id: 'u3', name: 'u3', title: { ko: '사용자3', en: 'User3' } } });
    listeners.forEach(l => l());
    await screen.findByRole('combobox', { name: '기준 SW' }, slow);
    currentSession = testSession([], { user: { id: 'u4', name: 'u4', title: { ko: '사용자4', en: 'User4' } } });
    listeners.forEach(l => l());
    await waitFor(() => expect(screen.queryByRole('combobox', { name: '기준 SW' })).toBeNull(), slow);
    expect(region.textContent).not.toContain('v2.0');
  });
});
