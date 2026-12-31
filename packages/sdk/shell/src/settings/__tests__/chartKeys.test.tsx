import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { menuPermission, type JsonValue } from '@ap/contracts';
import { memoryStorage } from '@ap/kernel/testing';
import { app, changeElsewhere, checked, choose, item, loaded, OPEN, page, press, registry, registryWith, server, settle } from './test-support';

const { platform } = vi.hoisted(() => ({ platform: { mac: false } }));
vi.mock('../Preview', () => ({ Preview: () => <p>preview</p> }));
vi.mock('@ap/ui', async original => ({ ...await original<object>(), isMacPlatform: () => platform.mac }));

/** A canvas that draws nothing: `Timeline` needs one to take a drag. */
const context = () => new Proxy({} as Record<PropertyKey, unknown>, {
  get: (kept, key) => key in kept ? kept[key] : key === 'measureText' ? (text: string) => ({ width: text.length * 6 })
    : key === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : () => {},
  set: (kept, key, value) => { kept[key] = value; return true; },
});

beforeEach(() => {
  platform.mac = false;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('ImageData', class { data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId: number; pointerType = 'mouse'; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context()) as never);
  window.history.replaceState(null, '', OPEN);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const CHART = '차트 조작';
const button = (name: string) => within(page()).getByRole('button', { name });
const change = (action: string) => button(`${action} 키 바꾸기`);
const row = (action: string) => within(change(action).closest('li')!);
const question = () => within(page()).queryByRole('group', { name: /바꾸면|이제 겹치는/ });
const elsewhere = (f: ReturnType<typeof server>, own: Record<string, JsonValue>) => changeElsewhere(f.control, { chartKeys: { v: 1, set: 'ctrl', own } });
const focused = () => document.activeElement as HTMLElement;
const timeline = () => within(page()).getByRole('region', { name: '써 보기' });
const saved = (f: ReturnType<typeof server>) => f.control.values.chartKeys;
/** The writes that hold the chart keys. The Kernel also saves the page that was opened. */
const writes = (f: ReturnType<typeof server>) => f.control.patches.filter(patch => JSON.stringify(patch).includes('chartKeys'));
/** One key down on what has the focus, as the browser sends it; whether the default was left alone. */
const down = async (init: KeyboardEventInit) => { let left = true; await settle(() => { left = fireEvent.keyDown(focused(), init); }); return left; };
const escape = () => down({ key: 'Escape', code: 'Escape' });
/** A menu opens with a key on its button. */
const menu = async (action: string) => { await settle(() => { change(action).focus(); fireEvent.keyDown(change(action), { key: 'Enter', code: 'Enter' }); }); return screen.getByRole('menu'); };
const pick = async (action: string, option: RegExp) => { const list = await menu(action); await settle(() => { fireEvent.click(within(list).getByRole('menuitemradio', { name: option })); }); };

const chartKeysRegistry = registryWith({ chartKeys: true });

async function open(chartKeys?: JsonValue, before: (f: ReturnType<typeof server>) => void = () => {}, customRegistry = chartKeysRegistry) {
  const f = server(chartKeys === undefined ? {} : { chartKeys });
  before(f);
  render(app(f.adapter, { registry: customRegistry }));
  await loaded();
  await settle();
  return f;
}
async function openList(chartKeys?: JsonValue) {
  const f = await open(chartKeys);
  await press(`${CHART} 바꾸기`);
  await waitFor(() => { change('확대'); timeline(); });
  await settle();
  return f;
}

describe('the row', () => {
  it('does not show when no menu declares chartKeys', async () => {
    await open(undefined, undefined, registry);
    expect(within(page()).queryByRole('region', { name: CHART })).toBeNull();
  });
  it('does not show when the person cannot open any menu that declares chartKeys', async () => {
    const restricted = menuPermission('chart:view');
    await open(undefined, undefined, registryWith({ chartKeys: true, permission: restricted }, [restricted]));
    expect(within(page()).queryByRole('region', { name: CHART })).toBeNull();
  });
  it('does not show without an account, which alone holds the keys', async () => {
    render(app(server().adapter, { account: false, registry: chartKeysRegistry }));
    await loaded(); await settle();
    expect(within(page()).queryByRole('region', { name: CHART })).toBeNull();
  });
  it('says the set in use and how many keys differ from it', async () => {
    const f = await open();
    expect(item(CHART)).toHaveTextContent('Ctrl 묶음 · 바꾼 키 없음');
    await changeElsewhere(f.control, { chartKeys: { v: 1, set: 'letters', own: { 'time.zoom': 'KeyX+Wheel', 'view.all': 'KeyF', 'time.zoomIn': null, 'future.action': 'KeyQ' } } });
    expect(item(CHART)).toHaveTextContent('글자 묶음 · 바꾼 키 2개');
    expect(item(CHART).previousElementSibling).toBe(item('움직임'));
  });
  it('names ⌘ on a Mac, also in the words of the window', async () => {
    platform.mac = true;
    await openList({ v: 1, set: 'ctrl', own: { 'both.zoom': 'Alt+Wheel' } });
    expect(within(page()).getByRole('radio', { name: '⌘ 묶음' })).toBeInTheDocument();
    expect(row('시간 확대·축소').getByText('⌘+휠')).toBeInTheDocument();
    await pick('시간과 행 함께', /^⌘\+휠/);
    expect(question()).toHaveAccessibleName(/^⌘\+휠은 «시간 확대·축소»와/);
    expect(page()).not.toHaveTextContent('Ctrl');
  });
});

describe('the list', () => {
  it('takes the place of the items and of the preview, which come back with the focus on the row', async () => {
    await openList();
    expect(focused()).toBe(button('모든 설정'));
    expect(within(page()).queryByRole('region', { name: '언어' })).toBeNull();
    expect(within(page()).getByRole('region', { name: '언어', hidden: true })).toBeInTheDocument();
    expect(screen.queryByText('preview')).toBeNull();
    await press('모든 설정');
    expect(focused()).toBe(button(`${CHART} 바꾸기`));
    expect(item('언어')).toBeInTheDocument();
    expect(screen.getByText('preview')).toBeInTheDocument();
  });
  it('keeps a failed save of another item', async () => {
    const f = await open();
    f.control.refuse = true;
    await choose('움직임 켜기');
    expect(within(item('움직임')).getByRole('alert')).toBeInTheDocument();
    await press(`${CHART} 바꾸기`);
    await press('모든 설정');
    expect(within(item('움직임')).getByRole('alert')).toBeInTheDocument();
  });
  it('has the actions under wheel, drag and key, each in its state', async () => {
    await openList({ v: 1, set: 'ctrl', own: { 'both.zoom': 'Mod+Wheel', 'time.zoomIn': null } });
    const names = ['휠', '끌기', '키'].map(name => within(within(page()).getByRole('region', { name })).getAllByRole('listitem').length);
    expect(names).toEqual([4, 2, 5]);
    expect(row('시간과 행 함께').getByText('Ctrl+휠')).toBeInTheDocument();
    expect(row('시간과 행 함께').getByText('바꿈')).toBeInTheDocument();
    expect(row('확대').getByText('끔')).toBeInTheDocument();
    expect(button('확대 끄기')).toBeDisabled();
    expect(row('전체 시간').queryByText('바꿈')).toBeNull();
    const lost = row('시간 확대·축소');
    expect(lost.getByText('겹쳐서 꺼짐')).toBeInTheDocument();
    expect(lost.getByText('«시간과 행 함께»와 겹칩니다')).toBeInTheDocument();
    expect(lost.queryByRole('button', { name: /기본값으로/ })).toBeNull();
  });
  it('names each action a lost key overlaps with', async () => {
    await openList({ v: 1, set: 'letters', own: { 'view.drag': 'KeyZ+Drag', 'view.all': 'KeyZ', 'both.zoom': 'KeyZ+Wheel' } });
    expect(row('전체 시간').getByText('«시간과 행 함께», «끌어서 이동»과 겹칩니다')).toBeInTheDocument();
    expect(row('전체 시간').getByText('바꿈')).toBeInTheDocument();
  });
  it('keeps a stored view.back without showing a row or asking on KeyZ+Wheel', async () => {
    const f = await openList({ v: 1, set: 'ctrl', own: { 'view.back': 'KeyZ' } });
    expect(within(page()).queryByText('보기 되돌리기')).toBeNull();
    await pick('시간과 행 함께', /^Z 누른 채 휠/);
    expect(question()).toBeNull();
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'view.back': 'KeyZ', 'both.zoom': 'KeyZ+Wheel' } });
  });
  it('is in English with a button «Turn off» beside the state «Off»', async () => {
    localStorage.setItem('platform:lang', 'en');
    const f = server({ lang: 'en' });
    render(app(f.adapter, { registry: chartKeysRegistry }));
    await waitFor(() => item('Theme')); await settle();
    await press('Change chart controls');
    const off = await within(page()).findByRole('button', { name: 'Turn off Zoom in' });
    expect(off).toHaveTextContent('Turn off');
    await press('Turn off Zoom in');
    expect(within(off.closest('li')!).getByText('Off')).toBeInTheDocument();
  });
});

describe('choosing', () => {
  it('offers combinations, with why one is refused and who uses one', async () => {
    const f = await openList({ v: 1, set: 'ctrl', own: { 'rows.zoom': 'Shift+Alt+Wheel' } });
    const list = await menu('행 높이');
    const options = within(list).getAllByRole('menuitemradio').map(option => option.textContent);
    expect(options).toEqual([
      'Shift+Alt+휠', '휠보조 키 없는 휠은 화면 스크롤에 쓰입니다', 'Ctrl+휠«시간 확대·축소»와 겹침', 'Shift+휠«좌우 이동»과 겹침', 'Alt+휠', 'Ctrl+Shift+휠',
      'X 누른 채 휠', 'Y 누른 채 휠', 'Z 누른 채 휠',
    ]);
    expect(within(list).getByRole('menuitemradio', { name: /^휠/ })).toHaveAttribute('aria-disabled', 'true');
    await settle(() => { fireEvent.click(within(list).getByRole('menuitemradio', { name: 'Alt+휠' })); });
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'rows.zoom': 'Alt+Wheel' } });
    expect(row('행 높이').getByText('Alt+휠')).toBeInTheDocument();
    expect(focused()).toBe(change('행 높이'));
  });

  it('takes the next press for a key, and gives the focus back to its button', async () => {
    const f = await openList();
    await press('확대 키 바꾸기');
    expect(focused()).toHaveTextContent('누를 키를 기다리는 중');
    expect(focused()).toHaveAccessibleDescription('Esc를 누르면 취소합니다.');
    for (const ignored of [{ key: 'Shift', code: 'ShiftLeft', shiftKey: true }, { key: 'q', code: 'KeyQ', repeat: true }, { key: 'ㅂ', code: 'KeyQ', isComposing: true }, { key: 'Process', code: 'KeyQ', keyCode: 229 }]) {
      await down(ignored);
      expect(focused()).toHaveTextContent('누를 키를 기다리는 중');
    }
    expect(within(page()).queryByRole('alert')).toBeNull();
    expect(await down({ key: 'F5', code: 'F5' })).toBe(false);
    expect(within(page()).getByRole('alert')).toHaveTextContent('F5: 브라우저가 먼저 쓰는 키입니다');
    expect(focused()).toHaveTextContent('누를 키를 기다리는 중');
    expect(writes(f)).toHaveLength(0);
    await down({ key: 'Q', code: 'KeyQ', shiftKey: true });
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'time.zoomIn': 'Shift+KeyQ' } });
    expect(focused()).toBe(change('확대'));
    expect(row('확대').getByText('Shift+Q')).toBeInTheDocument();
    expect(within(page()).queryByRole('alert')).toBeNull();
  });

  it('does not start again on the letting go of the key it took', async () => {
    await openList();
    await press('확대 키 바꾸기');
    await down({ key: ' ', code: 'Space' });
    expect(row('확대').getByText('Space')).toBeInTheDocument();
    const up = createEvent.keyUp(focused(), { key: ' ', code: 'Space' });
    fireEvent(focused(), up);
    expect(up.defaultPrevented).toBe(true);
  });

  it('turns off and resets, with the focus on the row each time', async () => {
    const f = await openList();
    await press('확대 끄기');
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'time.zoomIn': null } });
    expect(row('확대').getByText('끔')).toBeInTheDocument();
    expect(focused()).toBe(change('확대'));
    button('확대 기본값으로').focus();
    await press('확대 기본값으로');
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl' });
    expect(focused()).toBe(change('확대'));
  });

  it('resets all in the set in use, and moves the focus to the set', async () => {
    const f = await openList({ v: 1, set: 'letters', own: { 'view.all': 'KeyF', 'future.action': 'KeyQ' } });
    button('모두 기본값으로').focus();
    await press('모두 기본값으로');
    expect(saved(f)).toEqual({ v: 1, set: 'letters', own: { 'future.action': 'KeyQ' } });
    expect(within(page()).queryByRole('button', { name: '모두 기본값으로' })).toBeNull();
    expect(focused()).toBe(within(page()).getByRole('radio', { name: '글자 묶음' }));
  });

  it('changes the set and keeps the choices', async () => {
    const f = await openList({ v: 1, set: 'ctrl', own: { 'time.zoom': 'KeyX+Wheel' } });
    await choose('글자 묶음');
    expect(saved(f)).toEqual({ v: 1, set: 'letters', own: { 'time.zoom': 'KeyX+Wheel' } });
    expect(checked('기본 묶음')).toBe('글자 묶음');
    // The choice is still there, so it can be taken away.
    expect(row('시간 확대·축소').queryByText('바꿈')).toBeNull();
    await press('모두 기본값으로');
    expect(saved(f)).toEqual({ v: 1, set: 'letters' });
  });

  it('forgets a choice when the default in use is chosen again, and writes nothing the next time', async () => {
    const f = await openList({ v: 1, set: 'letters', own: { 'time.zoom': 'KeyX+Wheel' } });
    await pick('시간 확대·축소', /^X 누른 채 휠/);
    expect(saved(f)).toEqual({ v: 1, set: 'letters' });
    const count = writes(f).length;
    await pick('시간 확대·축소', /^X 누른 채 휠/);
    expect(writes(f)).toHaveLength(count);
    await choose('Ctrl 묶음');
    expect(row('시간 확대·축소').getByText('Ctrl+휠')).toBeInTheDocument();
  });

  it.each([
    ['turned off', async () => { await press('시간과 행 함께 끄기'); }],
    ['displaced', async () => { await pick('좌우 이동', /^Alt\+휠/); await press('좌우 이동 키 바꾸기 확인'); }],
  ])('keeps an own choice that was %s off in the other set and back', async (_, end) => {
    await openList({ v: 1, set: 'ctrl', own: { 'both.zoom': 'Alt+Wheel' } });
    await end();
    for (const set of ['글자 묶음', 'Ctrl 묶음']) { await choose(set); expect(row('시간과 행 함께').getByText('끔')).toBeInTheDocument(); }
  });

  it('gives a stored key of Ctrl and a held letter, which never happens, the default', async () => {
    await openList({ v: 1, set: 'ctrl', own: { 'view.drag': 'Mod+KeyB+Drag' } });
    expect(row('끌어서 이동').getByText('Shift+끌기')).toBeInTheDocument();
    expect(row('끌어서 이동').queryByText('바꿈')).toBeNull();
  });
});

describe('the focus when the account answers', () => {
  /** The next save is refused, but only after the returned function is called. */
  const holdRefusal = (f: ReturnType<typeof server>) => {
    const patch = f.adapter.patchPreferences;
    let release = () => {};
    const held = new Promise<void>(done => { release = done; });
    f.control.refuse = true;
    f.adapter.patchPreferences = async body => { await held; return patch(body); };
    return () => settle(release);
  };
  const changing = async () => {
    const f = await openList(), answer = holdRefusal(f);
    await press('확대 키 바꾸기');
    await down({ key: 'q', code: 'KeyQ' });
    return answer;
  };
  it('goes to the row when a refused save takes the control away', async () => {
    const answer = await changing();
    act(() => { button('확대 기본값으로').focus(); });
    await answer();
    expect(within(page()).queryByRole('button', { name: '확대 기본값으로' })).toBeNull();
    expect(focused()).toBe(change('확대'));
  });
  it('stays where the person moved it', async () => {
    const answer = await changing();
    act(() => { button('확대 기본값으로').focus(); button('축소 끄기').focus(); });
    await answer();
    expect(focused()).toBe(button('축소 끄기'));
  });
  it('goes to the row when another tab disables the control, and to the set for «모두 기본값으로»', async () => {
    const f = await openList();
    act(() => { button('확대 끄기').focus(); });
    await elsewhere(f, { 'time.zoomIn': null });
    expect(focused()).toBe(change('확대'));
    act(() => { button('모두 기본값으로').focus(); });
    await elsewhere(f, {});
    expect(focused()).toBe(within(page()).getByRole('radio', { name: 'Ctrl 묶음' }));
  });
});

describe('the question', () => {
  it('asks before a key of another action is taken, from the menu too', async () => {
    const f = await openList();
    await pick('시간과 행 함께', /^Ctrl\+휠/);
    expect(question()).toHaveAccessibleName('Ctrl+휠은 «시간 확대·축소»와 겹칩니다. 바꾸면 «시간 확대·축소»는 꺼집니다.');
    expect(question()).toHaveFocus();
    expect(writes(f)).toHaveLength(0);
    await press('시간과 행 함께 키 바꾸기 취소');
    expect(question()).toBeNull();
    expect(focused()).toBe(change('시간과 행 함께'));
    expect(writes(f)).toHaveLength(0);
    await pick('시간과 행 함께', /^Ctrl\+휠/);
    await press('시간과 행 함께 키 바꾸기 확인');
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'both.zoom': 'Mod+Wheel' } });
    expect(focused()).toBe(change('시간과 행 함께'));
  });

  it('names every action a letter turns off', async () => {
    const f = await openList({ v: 1, set: 'letters', own: { 'view.drag': 'KeyZ+Drag' } });
    await press('전체 시간 키 바꾸기');
    await down({ key: 'z', code: 'KeyZ' });
    expect(question()).toHaveAccessibleName('Z 키는 «시간과 행 함께», «끌어서 이동»과 겹칩니다. 바꾸면 «시간과 행 함께», «끌어서 이동»은 꺼집니다.');
    await press('전체 시간 키 바꾸기 확인');
    expect(saved(f)).toEqual({ v: 1, set: 'letters', own: { 'view.drag': null, 'view.all': 'KeyZ' } });
    expect(row('시간과 행 함께').getByText('겹쳐서 꺼짐')).toBeInTheDocument();
  });

  it('asks before a reset takes the default back', async () => {
    const f = await openList({ v: 1, set: 'ctrl', own: { 'time.zoom': 'Alt+Wheel', 'rows.zoom': 'Mod+Wheel' } });
    await press('시간 확대·축소 기본값으로');
    expect(question()).toHaveAccessibleName(/^Ctrl\+휠은 «행 높이»와/);
    expect(question()).toHaveFocus();
    await press('시간 확대·축소 키 바꾸기 확인');
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'rows.zoom': null } });
  });

  it('is worked out again when the saved keys change meanwhile', async () => {
    const f = await openList();
    await press('확대 키 바꾸기');
    await down({ key: '-', code: 'Minus' });
    expect(question()).toHaveAccessibleName(/^− 키는 «축소»와/);
    await changeElsewhere(f.control, { chartKeys: { v: 1, set: 'ctrl', own: { 'time.zoomOut': 'KeyO', 'view.all': 'Minus' } } });
    expect(question()).toHaveAccessibleName(/^− 키는 «전체 시간»과/);
    await press('확대 키 바꾸기 확인');
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'time.zoomOut': 'KeyO', 'view.all': null, 'time.zoomIn': 'Minus' } });
  });

  it('names a choice that waits for the key too, which goes off for good', async () => {
    const f = await openList({ v: 1, set: 'ctrl', own: { 'time.zoom': 'Alt+Wheel', 'rows.zoom': 'Alt+Wheel' } });
    await pick('시간과 행 함께', /^Alt\+휠/);
    expect(question()).toHaveAccessibleName('Alt+휠은 «시간 확대·축소», «행 높이»와 겹칩니다. 바꾸면 «시간 확대·축소», «행 높이»는 꺼집니다.');
    await press('시간과 행 함께 키 바꾸기 확인');
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'time.zoom': null, 'rows.zoom': null, 'both.zoom': 'Alt+Wheel' } });
  });

  it('is true in English for a held letter, from both sides', async () => {
    localStorage.setItem('platform:lang', 'en');
    const f = server({ lang: 'en', chartKeys: { v: 1, set: 'letters' } });
    render(app(f.adapter, { registry: chartKeysRegistry }));
    await waitFor(() => item('Theme')); await settle();
    await press('Change chart controls');
    await within(page()).findByRole('button', { name: 'Change the key for Full time range' });
    await press('Change the key for Full time range');
    await down({ key: 'z', code: 'KeyZ' });
    expect(within(page()).getByRole('group', { name: 'Z overlaps with “Zoom time and rows”. Changing turns it off.' })).toBeInTheDocument();
    await press('Change the key for Full time range now');
    expect(within(page()).getByText('Overlaps with “Full time range”')).toBeInTheDocument();
    const trigger = button('Change the key for Zoom time and rows');
    await settle(() => { trigger.focus(); fireEvent.keyDown(trigger, { key: 'Enter', code: 'Enter' }); });
    expect(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: /^Hold Z/ })).toHaveTextContent('Hold Z + WheelOverlaps with “Full time range”');
  });

  it('says when a reset would leave the action off, the set having changed meanwhile', async () => {
    const f = await openList({ v: 1, set: 'letters', own: { 'both.zoom': 'Alt+Wheel', 'view.all': 'KeyZ' } });
    await press('시간과 행 함께 기본값으로');
    expect(question()).toHaveAccessibleName(/^Z 누른 채 휠은 «전체 시간»과/);
    await elsewhere(f, { 'both.zoom': 'Alt+Wheel' });
    expect(question()).toHaveAccessibleName('이 묶음에서는 기본값이 «끔»입니다. 바꾸면 꺼집니다.');
  });

  it('says so when nothing overlaps any more', async () => {
    const f = await openList();
    await press('확대 키 바꾸기');
    await down({ key: '-', code: 'Minus' });
    await changeElsewhere(f.control, { chartKeys: { v: 1, set: 'ctrl', own: { 'time.zoomOut': 'KeyO' } } });
    expect(question()).toHaveAccessibleName('− 키는 이제 겹치는 조작이 없습니다.');
    await press('확대 키 바꾸기 확인');
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'time.zoomOut': 'KeyO', 'time.zoomIn': 'Minus' } });
  });

  it('is not confirmed by a key that is still held', async () => {
    const f = await openList();
    await press('확대 키 바꾸기');
    await down({ key: '-', code: 'Minus' });
    const confirm = button('확대 키 바꾸기 확인');
    confirm.focus();
    // A prevented keydown is what keeps the browser from pressing the button.
    expect(await down({ key: 'Enter', code: 'Enter', repeat: true })).toBe(false);
    expect(await down({ key: 'Enter', code: 'Enter' })).toBe(true);
    expect(writes(f)).toHaveLength(0);
  });
});

describe('one press or question at a time', () => {
  const start = async (kind: 'press' | 'question') => {
    await press('확대 키 바꾸기');
    if (kind === 'question') await down({ key: '-', code: 'Minus' });
    expect(kind === 'question' ? question() : within(page()).queryByText('누를 키를 기다리는 중')).not.toBeNull();
  };
  const over = () => { expect(question()).toBeNull(); expect(within(page()).queryByText('누를 키를 기다리는 중')).toBeNull(); };

  for (const kind of ['press', 'question'] as const) it.each([
    ['Escape', escape],
    ['the focus leaving it', () => settle(() => { button('축소 끄기').focus(); })],
    ['turning off another row', () => press('축소 끄기')],
    ['changing the set', () => choose('글자 묶음')],
    ['resetting all', () => press('모두 기본값으로')],
    ['going back', async () => { await press('모든 설정'); await press(`${CHART} 바꾸기`); }],
  ])(`${kind}: ends by %s`, async (_, end) => {
    await openList({ v: 1, set: 'ctrl', own: { 'view.all': 'KeyF' } });
    await start(kind);
    await end();
    over();
    expect(focused()).not.toBe(document.body);
  });

  it('lets Tab leave a press', async () => {
    await openList();
    const user = userEvent.setup();
    await start('press');
    await user.tab(); await settle();
    over();
    expect(focused()).toBe(button('확대 끄기'));
  });

  it('starts another row in place of the first', async () => {
    await openList();
    await start('question');
    await press('축소 키 바꾸기');
    expect(question()).toBeNull();
    expect(within(page()).getAllByText('누를 키를 기다리는 중')).toHaveLength(1);
    expect(within(page()).getByText('누를 키를 기다리는 중')).toHaveFocus();
    expect(focused()).toHaveAccessibleName('축소: 누를 키를 기다리는 중');
    await menu('행 높이');
    over();
  });

  // Between the two events a browser has the focus on `body`, and a removal then makes the dialog's focus trap take it.
  it.each(['press', 'question'] as const)('removes nothing of a %s while the focus is on its way to the next control', async kind => {
    await openList();
    await start(kind);
    const watch = new MutationObserver(() => {});
    watch.observe(page(), { childList: true, subtree: true });
    act(() => { focused().blur(); });
    expect(watch.takeRecords()).toEqual([]);
    await settle(() => { button('축소 끄기').focus(); });
    over();
    expect(button('축소 끄기')).toHaveFocus();
    watch.disconnect();
  });

  it('keeps the rows in place until a click that leaves the question has landed', async () => {
    await openList();
    await start('question');
    const other = change('축소');
    await settle(() => { fireEvent.pointerDown(other); other.focus(); });
    expect(question()).not.toBeNull();
    await settle(() => { fireEvent.pointerUp(other); fireEvent.click(other); });
    expect(question()).toBeNull();
    expect(within(page()).getByText('누를 키를 기다리는 중')).toHaveFocus();
    expect(focused()).toHaveAccessibleName('축소: 누를 키를 기다리는 중');
  });

  describe('while a pointer is down', () => {
    const leave = () => settle(() => { fireEvent.pointerDown(button('축소 끄기'), { pointerId: 1 }); button('축소 끄기').focus(); });
    it('waits for that pointer and for no other', async () => {
      await openList(); await start('question'); await leave();
      await settle(() => { fireEvent.pointerUp(window, { pointerId: 2 }); });
      expect(question()).not.toBeNull();
      await settle(() => { fireEvent.pointerUp(window, { pointerId: 1 }); });
      expect(question()).toBeNull();
    });
    it.each([['first', [1, 2]], ['second', [2, 1]]] as const)('waits for both of two pointers, the %s let go first', async (_, order) => {
      await openList();
      const letGo = (pointerId: number) => settle(() => { fireEvent.pointerUp(window, { pointerId }); });
      // The focus leaves with the first press, and then with the second.
      for (const leaving of [1, 2]) {
        await start('question');
        for (const pointerId of [1, 2]) await settle(() => { fireEvent.pointerDown(button('축소 끄기'), { pointerId }); if (pointerId === leaving) button('축소 끄기').focus(); });
        await letGo(order[0]);
        expect(question()).not.toBeNull();
        await letGo(order[1]);
        expect(question()).toBeNull();
      }
    });
    it('does not take the release before it for its own', async () => {
      await openList(); await start('question');
      await settle(() => { fireEvent.pointerUp(window, { pointerId: 1 }); fireEvent.pointerDown(button('축소 끄기'), { pointerId: 1 }); button('축소 끄기').focus(); });
      expect(question()).not.toBeNull();
      await settle(() => { fireEvent.pointerUp(window, { pointerId: 1 }); });
      expect(question()).toBeNull();
    });
    it('ends when the window loses the focus, where the release is never heard', async () => {
      await openList(); await start('question'); await leave();
      await settle(() => { fireEvent.blur(window); });
      expect(question()).toBeNull();
    });
    it('stops listening when the list goes away', async () => {
      const listen = vi.spyOn(window, 'addEventListener');
      await openList();
      const signals = listen.mock.calls.flatMap(([type, , options]) => type === 'pointerup' && typeof options === 'object' && options.signal ? [options.signal] : []);
      expect(signals.some(({ aborted }) => !aborted)).toBe(true);
      await press('모든 설정');
      expect(signals.every(({ aborted }) => aborted)).toBe(true);
    });
  });

  it('stays while the browser window alone loses the focus', async () => {
    await openList();
    await start('question');
    await settle(() => { fireEvent.blur(question()!); });
    expect(question()).not.toBeNull();
  });
});

describe('Escape, one thing at a time', () => {
  const plot = () => within(timeline()).getByRole('img');
  const at = (clientX: number) => ({ clientX, clientY: 12, pointerId: 1, button: 0, buttons: 1 });
  const dragging = () => settle(() => { fireEvent.pointerDown(plot(), at(200)); fireEvent.pointerMove(plot(), at(300)); });
  const range = () => within(timeline()).queryByRole('button', { name: '구간 지우기' });

  it('ends the question, the drag, the place of the keyboard, the list and the window', async () => {
    await openList();
    await dragging();
    expect(range()).not.toBeNull();
    await press('확대 키 바꾸기');
    await down({ key: '-', code: 'Minus' });
    await escape();
    expect(question()).toBeNull(); expect(range()).not.toBeNull();
    await escape();
    expect(range()).toBeNull(); expect(button('모든 설정')).toBeInTheDocument();
    act(() => { timeline().focus(); });
    await down({ key: 'ArrowRight', code: 'ArrowRight' });
    expect(within(timeline()).getByRole('status')).not.toBeEmptyDOMElement();
    await escape();
    expect(within(timeline()).getByRole('status')).toBeEmptyDOMElement(); expect(button('모든 설정')).toBeInTheDocument();
    await escape();
    expect(within(page()).queryByRole('button', { name: '모든 설정' })).toBeNull();
    expect(focused()).toBe(button(`${CHART} 바꾸기`));
    await escape();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('ends the place of the keyboard also from a control of the timeline', async () => {
    await openList();
    act(() => { timeline().focus(); });
    await down({ key: 'ArrowRight', code: 'ArrowRight' });
    act(() => { fireEvent.keyDown(timeline(), { key: 'Tab', code: 'Tab' }); within(timeline()).getByRole('button', { name: '확대' }).focus(); });
    const tag = () => screen.queryByText('확대', { selector: '[role="tooltip"] span' });
    expect(tag()).toBeVisible();
    // One press closes the name tag and ends the keyboard place.
    await escape();
    expect(tag()).not.toBeInTheDocument();
    expect(within(timeline()).getByRole('status')).toBeEmptyDOMElement(); expect(button('모든 설정')).toBeInTheDocument();
  });
  it('ends one thing for a key that is held, and the next for the next press', async () => {
    await openList();
    const held = async () => { for (let turn = 0; turn < 3; turn++) await down({ key: 'Escape', code: 'Escape', repeat: true }); };
    await press('확대 키 바꾸기');
    await escape(); await held();
    expect(focused()).toBe(change('확대'));
    await escape(); await held();
    expect(focused()).toBe(button(`${CHART} 바꾸기`));
    await escape();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('leaves an open menu of keys alone while the key is held, and closes it with the next press', async () => {
    await openList();
    await menu('행 높이');
    await down({ key: 'Escape', code: 'Escape', repeat: true });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await escape();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button('모든 설정')).toBeInTheDocument();
  });
  it('leaves the place of the keyboard alone while the focus is in the list', async () => {
    await openList();
    act(() => { timeline().focus(); });
    await down({ key: 'ArrowRight', code: 'ArrowRight' });
    act(() => { change('확대').focus(); });
    await escape();
    expect(within(page()).queryByRole('button', { name: '모든 설정' })).toBeNull();
  });
});

describe('saving', () => {
  const FAILED = '차트 조작을 저장하지 못해 전에 쓰던 키로 되돌렸습니다.';
  it('tells a failed save in the list and in the item, and tries again', async () => {
    const f = await openList();
    f.control.refuse = true;
    await press('확대 끄기');
    expect(within(page()).getByRole('alert')).toHaveTextContent(FAILED);
    expect(row('확대').getByText('+')).toBeInTheDocument();
    await press('모든 설정');
    expect(within(item(CHART)).getByRole('alert')).toHaveTextContent(FAILED);
    f.control.refuse = false;
    within(item(CHART)).getByRole('button', { name: '다시 저장' }).focus();
    await press('다시 저장', item(CHART));
    expect(saved(f)).toEqual({ v: 1, set: 'ctrl', own: { 'time.zoomIn': null } });
    expect(within(page()).queryByRole('alert')).toBeNull();
    expect(focused()).toBe(button(`${CHART} 바꾸기`));
  });

  it('holds back no other setting on a server that does not know the key', async () => {
    const f = await openList();
    const patch = f.adapter.patchPreferences;
    f.adapter.patchPreferences = async body => { f.control.refuse = body.set !== undefined && 'chartKeys' in body.set; return patch(body); };
    await press('확대 끄기');
    await press('모든 설정');
    await choose('움직임 켜기');
    expect(f.control.values.motion).toBe('on');
    expect(saved(f)).toBeUndefined();
  });

  it('lets nothing be changed before the saved keys are there', async () => {
    const f = await open(undefined, ({ control }) => { control.readFails = true; });
    expect(item(CHART)).toHaveTextContent('저장된 키를 불러오지 못했습니다. 불러온 뒤에 바꿀 수 있습니다.');
    expect(item(CHART)).not.toHaveTextContent('바꾼 키 없음');
    await press(`${CHART} 바꾸기`);
    await waitFor(() => change('확대'));
    for (const name of ['확대 키 바꾸기', '확대 끄기', '행 높이 키 바꾸기']) expect(button(name)).toBeDisabled();
    expect(within(page()).getByRole('radio', { name: '글자 묶음' })).toBeDisabled();
    f.control.readFails = false;
    f.control.values = { chartKeys: { v: 1, set: 'letters' } };
    button('다시 불러오기').focus();
    await press('다시 불러오기');
    expect(focused()).toBe(button('모든 설정'));
    expect(checked('기본 묶음')).toBe('글자 묶음');
    expect(change('확대')).toBeEnabled();
  });
});
