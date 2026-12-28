import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREFERENCE_VALUE_MAX_BYTES, THEME_CHART_MAX_BYTES, type JsonValue } from '@ap/contracts';
import { usePreferenceController } from '@ap/kernel';
import { useHostPlatform, useToastList } from '@ap/kernel/host';
import { memoryStorage } from '@ap/kernel/testing';
import { checkTheme, deriveAccent, type ThemeProblem } from '@ap/ui/theme';
import { PROBLEMS } from '../text';
import { app, changeElsewhere, checked, choose, item, loaded, OPEN, page, press, server, settle } from './test-support';

const { saved } = vi.hoisted(() => ({ saved: [] as { blob: Blob; name: string }[] }));
vi.mock('@ap/components', async original => ({ ...await original<object>(), downloadBlob: (blob: Blob, name: string) => { saved.push({ blob, name }); } }));
vi.mock('../Preview', () => ({ Preview: () => <p>preview</p> }));

const root = document.documentElement;
const clean = () => { for (const { name } of [...root.attributes]) root.removeAttribute(name); };
const chart = { set: 'sample', series: ['#112233'] };
const own = { version: 1, name: 'Sample', from: 'green', accent: { base: '#2f6f8f', hover: '#255a75', soft: '#e6f0f4', row: '#dcebf1' }, chart } as const;
const themes = (f: ReturnType<typeof server>) => f.control.patches.flatMap(patch => patch.set && 'theme' in patch.set ? [patch.set.theme] : []);
const field = () => within(page()).getByRole('textbox', { name: '색 값' });
const type = (value: string) => settle(() => { fireEvent.change(field(), { target: { value } }); });
const give = (text: string | Blob) => settle(() => {
  const input = page().querySelector<HTMLInputElement>('[data-theme-file]')!;
  fireEvent.change(input, { target: { files: [typeof text === 'string' ? new File([text], 'theme.json') : text] } });
});
const preview = () => within(page()).getByRole('region', { name: '불러온 색' });
/** Holds the answer of the next save until the returned function is called. */
function holdNext(f: ReturnType<typeof server>) {
  const patch = f.adapter.patchPreferences;
  let answer!: () => void;
  const gate = new Promise<void>(resolve => { answer = resolve; });
  f.adapter.patchPreferences = async body => { f.adapter.patchPreferences = patch; const result = await patch(body); await gate; return result; };
  return answer;
}
async function open(values: Record<string, JsonValue> = {}, account = true) {
  const f = server(values);
  render(app(f.adapter, { account }));
  await loaded();
  await settle();
  return f;
}

/** jsdom has no `Blob.text`. */
const readText = function (this: Blob) { return new Promise<string>((done, fail) => { const reader = new FileReader(); reader.onload = () => done(reader.result as string); reader.onerror = () => fail(reader.error!); reader.readAsText(this); }); };

beforeEach(() => {
  Object.defineProperty(Blob.prototype, 'text', { configurable: true, writable: true, value: readText });
  clean(); saved.length = 0;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, '', OPEN);
});
afterEach(() => { cleanup(); clean(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('language and motion', () => {
  it.each([
    ['언어', '언어', 'English', 'lang', 'en', 'ko', '한국어', 'Language', 'Reset Language to default'],
    ['움직임', '움직임', '움직임 줄이기', 'motion', 'reduce', 'follow', '컴퓨터 설정 따르기', '움직임', '움직임 기본값으로'],
  ])('saves the choice of %s at once, marks it, and goes back to the default', async (name, group, option, key, value, first, firstLabel, after, reset) => {
    const f = await open();
    expect(checked(group)).toBe(firstLabel);
    expect(within(item(name)).queryByText('바꿈')).toBeNull();
    await choose(option);
    expect(f.control.values[key]).toBe(value);
    expect(checked(after)).toBe(option);
    expect(within(item(after)).getByText(/바꿈|Changed/)).toBeInTheDocument();
    await press(reset);
    expect(f.control.values[key]).toBe(first);
    expect(checked(group)).toBe(firstLabel);
    expect(within(item(name)).queryByText('바꿈')).toBeNull();
    expect(document.activeElement).toHaveAttribute('aria-checked', 'true');
    expect(item(name)).toContainElement(document.activeElement as HTMLElement);
  });

  it('keeps both in the browser without an account', async () => {
    const f = await open({}, false);
    await choose('움직임 켜기');
    await choose('English');
    expect(checked('Motion')).toBe('Turn on motion');
    expect(localStorage.getItem('platform:motion')).toContain('on');
    expect(f.control.patches).toEqual([]);
  });

  it('shows what another tab chose', async () => {
    const f = await open();
    await changeElsewhere(f.control, { lang: 'en', motion: 'on', theme: 'green' });
    expect([checked('Language'), checked('Motion'), checked('Theme')]).toEqual(['English', 'Turn on motion', 'Green']);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('theme', () => {
  it('saves a card at once, shows it on the root, and goes back to blue', async () => {
    const f = await open();
    await choose('퍼플');
    expect([root.dataset.theme, f.control.values.theme, checked('화면 테마')]).toEqual(['violet', 'violet', '퍼플']);
    await press('화면 테마 기본값으로');
    expect([root.dataset.theme, f.control.values.theme, checked('화면 테마')]).toEqual([undefined, 'blue', '블루']);
    expect(within(item('화면 테마')).queryByText('바꿈')).toBeNull();
    expect(within(item('화면 테마')).getByRole('radio', { name: '블루' })).toHaveFocus();
  });

  it('works the same without an account', async () => {
    localStorage.setItem('platform:theme', JSON.stringify({ version: 1, from: 'blue', chart }));
    const f = await open({}, false);
    await choose('그린');
    expect([root.dataset.theme, checked('화면 테마')]).toEqual(['green', '그린']);
    expect(JSON.parse(localStorage.getItem('platform:theme')!)).toEqual({ version: 1, from: 'green', chart });
    await choose('직접 고르기');
    await type('#8e2f8a');
    expect(root.style.getPropertyValue('--color-neon-lime')).toBe('142 47 138');
    await press('화면 테마 기본값으로');
    expect([root.dataset.theme, checked('화면 테마')]).toEqual([undefined, '블루']);
    expect(f.control.patches).toEqual([]);
  });

  it('keeps the chart colours through a card, an own colour and a reset', async () => {
    const f = await open({ theme: own });
    await choose('블루');
    expect(f.control.values.theme).toEqual({ version: 1, from: 'blue', chart });
    await choose('직접 고르기');
    expect(f.control.values.theme).toEqual(own); // the own colour used before comes back with its name
    await type('#8e2f8a');
    expect(f.control.values.theme).toEqual({ version: 1, from: 'green', accent: deriveAccent('#8e2f8a'), chart });
    await press('화면 테마 기본값으로');
    expect(f.control.values.theme).toEqual({ version: 1, from: 'blue', chart });
  });

  it('lets nobody choose before the account answers, because its chart colours are not known yet', async () => {
    const f = server({ theme: own });
    let answer!: () => void;
    f.control.gate = new Promise(resolve => { answer = resolve; });
    render(app(f.adapter));
    await loaded();
    expect(within(item('화면 테마')).getAllByRole('radio').every(radio => (radio as HTMLButtonElement).disabled)).toBe(true);
    expect(within(item('화면 테마')).getByRole('status')).toHaveTextContent('불러오는 중');
    await settle(answer);
    await choose('퍼플');
    expect(f.control.values.theme).toEqual({ version: 1, from: 'violet', chart });
  });

  it('says that the saved theme could not be read, and loads it again', async () => {
    const f = server({ theme: own });
    f.control.readFails = true;
    render(app(f.adapter));
    await loaded();
    await settle();
    expect(within(item('화면 테마')).getByRole('status')).toHaveTextContent('불러오지 못했습니다');
    f.control.readFails = false;
    await press('다시 불러오기');
    expect(checked('화면 테마')).toBe('직접 고르기');
  });
});

describe('startup preference recovery with waiting edits', () => {
  let account: NonNullable<ReturnType<typeof usePreferenceController>>;
  function Preferences() { account = usePreferenceController()!; return null; }

  const resizeColumn = async () => {
    let key!: string;
    await act(async () => {
      key = await account.updateTable!('test-table', current => ({
        ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}),
        width: 180,
      }))!;
    });
    return key;
  };
  const focus = () => settle(() => { window.dispatchEvent(new Event('focus')); });

  async function failFirstRead() {
    const f = server({ theme: own });
    let answer!: () => void;
    f.control.gate = new Promise(resolve => { answer = resolve; });
    f.control.readFails = true;
    render(app(f.adapter, { children: <Preferences /> }));
    await loaded();
    const key = await resizeColumn();
    f.control.values[key] = { width: 100, hidden: ['other'] };
    await settle(answer);
    expect(account.state()).toMatchObject({ status: 'failed', failure: 'read' });
    await focus();
    return { f, key };
  }

  it('C10 keeps Theme gated with an explicit read retry, then saves the accent and table edit on the read values', async () => {
    const { f, key } = await failFirstRead();
    expect(account.state()).toMatchObject({ status: 'failed', failure: 'read' });
    const theme = within(item('화면 테마'));
    expect(theme.getByRole('button', { name: '다시 불러오기' })).toBeEnabled();
    for (const radio of theme.getAllByRole('radio')) expect(radio).toBeDisabled();
    expect(themes(f)).toEqual([]);

    f.control.readFails = false;
    await press('다시 불러오기', item('화면 테마'));
    await choose('퍼플');
    expect(f.control.values.theme).toEqual({ version: 1, from: 'violet', chart });
    expect(f.control.values[key]).toEqual({ width: 180, hidden: ['other'] });
  });

  it('C10 keeps an unread Theme choice from overwriting stored chart colours', async () => {
    const { f } = await failFirstRead();
    f.control.readFails = false;
    const card = within(item('화면 테마')).getByRole<HTMLButtonElement>('radio', { name: '퍼플' });
    // On the broken path the enabled card queues an absolute theme and triggers a successful read.
    if (!card.disabled) await choose('퍼플');
    expect(f.control.values.theme).toEqual(own);
    expect(card).toBeDisabled();
  });

  async function startImport() {
    const f = server();
    const calls: string[] = [];
    let importedAt: string | null = null;
    let rejectImport!: () => void;
    const gate = new Promise<void>(resolve => { rejectImport = resolve; });
    const response = { assessments: [], trust: null, correlationId: 'c' };
    const snapshot = () => ({ ...response, outcome: 'ok' as const, data: { values: { ...f.control.values }, importedAt } });
    f.adapter.readPreferences = async () => { calls.push('read'); return snapshot(); };
    f.adapter.importPreferences = async () => {
      calls.push('import');
      await gate;
      return { ...response, outcome: 'error', data: null };
    };
    const patch = f.adapter.patchPreferences;
    f.adapter.patchPreferences = body => { calls.push('patch'); return patch(body); };
    render(app(f.adapter, { children: <Preferences /> }));
    await loaded();
    expect(calls).toEqual(['read', 'import']);
    return {
      f, calls, rejectImport,
      allowImport() {
        f.adapter.importPreferences = async () => {
          calls.push('import');
          importedAt = '2026-11-01T00:00:00Z';
          return snapshot();
        };
      },
    };
  }

  it('C10 keeps the import failure reason on focus with a table edit waiting', async () => {
    const { calls, rejectImport } = await startImport();
    await resizeColumn();
    await settle(rejectImport);
    expect(account.state()).toMatchObject({ status: 'failed', failure: 'import' });
    await focus();
    expect(account.state()).toMatchObject({ status: 'failed', failure: 'import' });
    expect(calls).toEqual(['read', 'import']);
  });

  it.each([
    ['only an ordinary choice', false, ['read', 'import', 'import', 'patch', 'read']],
    ['a table edit too', true, ['read', 'import', 'read', 'import', 'patch']],
  ] as const)('C11 retries the failed import on reconnect with %s waiting', async (_, withTable, expected) => {
    const { f, calls, rejectImport, allowImport } = await startImport();
    await choose('움직임 줄이기');
    const key = withTable ? await resizeColumn() : null;
    await settle(rejectImport);
    expect(account.state()).toMatchObject({ status: 'failed', failure: 'import' });
    await focus();
    expect(calls).toEqual(['read', 'import']);

    if (key) f.control.values[key] = { width: 100, hidden: ['other'] };
    allowImport();
    await settle(() => { window.dispatchEvent(new Event('online')); });
    expect(calls).toEqual(expected);
    expect(f.control.values.motion).toBe('reduce');
    if (key) expect(f.control.values[key]).toEqual({ width: 180, hidden: ['other'] });
    expect(account.state()).toMatchObject({ status: 'ready', failure: null });
  });
});

describe('own colour', () => {
  it.each([['블루'], ['퍼플'], ['그린']])('starts from the colour of %s and is accepted', async card => {
    const f = await open();
    if (card !== '블루') await choose(card);
    await choose('직접 고르기');
    expect(checked('화면 테마')).toBe('직접 고르기');
    expect(f.control.values.theme).toMatchObject({ version: 1, accent: {} });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('applies a colour as soon as it passes, and one colour gives the other three', async () => {
    const f = await open({ theme: own });
    const before = themes(f).length;
    await type('#8e2f8');
    expect([themes(f).length, screen.queryByRole('alert')]).toEqual([before, null]);
    await type('#8E2F8A');
    expect(themes(f).at(-1)).toEqual({ version: 1, from: 'green', accent: deriveAccent('#8e2f8a'), chart });
    expect(field()).toHaveValue('#8e2f8a');
    expect(root.style.getPropertyValue('--color-neon-lime')).toBe('142 47 138');
  });

  it('keeps a refused colour in the field with every reason, and changes nothing', async () => {
    const f = await open({ theme: own });
    await type('#ffd400');
    const alert = within(item('화면 테마')).getByRole('alert');
    expect(alert).toHaveTextContent('흰 글자가 잘 안 보입니다');
    expect(alert.querySelectorAll('p').length).toBeGreaterThan(3);
    expect(alert).toHaveTextContent('쓰던 색은 그대로입니다.');
    expect(field()).toHaveValue('#ffd400');
    expect(field()).toHaveAccessibleDescription(expect.stringContaining('흰 글자'));
    await type('#c0392b');
    expect(within(item('화면 테마')).getByRole('alert')).toHaveTextContent('«오류» 표시 색과 너무 비슷합니다');
    expect(themes(f)).toEqual([]);
    expect(root.style.getPropertyValue('--color-neon-lime')).toBe('47 111 143');
  });

  it('explains an unfinished value only after the person leaves the field', async () => {
    await open({ theme: own });
    await type('#12');
    expect(screen.queryByRole('alert')).toBeNull();
    await settle(() => { fireEvent.blur(field()); });
    expect(within(item('화면 테마')).getByRole('alert')).toHaveTextContent('여섯 자리');
  });

  const drag = (values: string[]) => { for (const value of values) fireEvent.input(within(page()).getByLabelText('색 고르기'), { target: { value } }); };
  it.each([
    ['when the person stops', () => new Promise(done => setTimeout(done, 350))],
    ['at once when they leave the picker', async () => { fireEvent.blur(within(page()).getByLabelText('색 고르기')); }],
    ['at once when the window closes', () => press('돌아가기')],
  ])('sends one save for a drag, %s', async (_, end) => {
    const f = await open({ theme: own });
    await settle(() => { drag(['#8e2f80', '#8e2f85', '#8e2f8a']); });
    expect(themes(f)).toEqual([]);
    await end();
    await act(async () => {});
    expect(themes(f)).toHaveLength(1);
    await new Promise(done => setTimeout(done, 350));
    expect(themes(f)).toEqual([{ version: 1, from: 'green', accent: deriveAccent('#8e2f8a'), chart }]);
  });

  it('drops a colour still being dragged when a card is chosen', async () => {
    const f = await open({ theme: own });
    await settle(() => { drag(['#8e2f8a']); });
    await choose('블루');
    await new Promise(done => setTimeout(done, 350));
    expect(themes(f)).toEqual([{ version: 1, from: 'blue', chart }]);
  });

  it('drops a colour still being dragged when another tab changed the theme', async () => {
    const f = await open({ theme: own });
    await settle(() => { drag(['#8e2f8a']); });
    await changeElsewhere(f.control, { theme: 'violet' });
    await new Promise(done => setTimeout(done, 350));
    await settle();
    expect(themes(f)).toEqual([]);
    expect([checked('화면 테마'), root.dataset.theme]).toEqual(['퍼플', 'violet']);
  });

  it.each([['with an account', true], ['with browser storage', false]])('drops a colour still being dragged when the session changes, %s', async (_, account) => {
    localStorage.setItem('platform:theme', JSON.stringify(own));
    const first = server({ theme: own }), second = server({ theme: own });
    const view = render(app(first.adapter, { account }));
    await loaded();
    await settle();
    await settle(() => { drag(['#8e2f8a']); });
    await settle(() => { view.rerender(app(second.adapter, { account })); });
    await new Promise(done => setTimeout(done, 350));
    await settle();
    expect([...themes(first), ...themes(second)]).toEqual([]);
    expect(JSON.parse(localStorage.getItem('platform:theme')!)).toEqual(own);
  });

  it('drops a colour still being dragged when another tab changed the theme in browser storage', async () => {
    localStorage.setItem('platform:theme', JSON.stringify(own));
    await open({}, false);
    await settle(() => { drag(['#8e2f8a']); });
    localStorage.setItem('platform:theme', JSON.stringify('violet'));
    await press('돌아가기');
    expect(JSON.parse(localStorage.getItem('platform:theme')!)).toBe('violet');
  });
});

describe('theme file', () => {
  it.each<[string, JsonValue, string]>([['an own theme', own, 'theme-own.json'], ['a built-in theme', 'violet', 'theme-violet.json'], ['a built-in theme with chart colours', { version: 1, from: 'green', chart }, 'theme-green.json']])('gives the same theme back after export and import: %s', async (_, theme, name) => {
    const f = await open({ theme });
    await press('파일로 저장');
    expect(saved[0]?.name).toBe(name);
    expect(JSON.parse(await saved[0]!.blob.text())).toMatchObject({ version: 1 });
    cleanup(); clean();
    window.history.replaceState(null, '', OPEN);
    const g = await open({ theme: 'blue' });
    await give(new File([saved[0]!.blob], name));
    expect(themes(g)).toEqual([]);
    expect(root.dataset.theme).toBeUndefined();
    await press('적용', preview());
    expect(g.control.values.theme).toEqual(f.control.values.theme);
  });

  it('keeps the stored chart colours when the file has none, and says when the file has its own', async () => {
    const f = await open({ theme: own });
    await give(JSON.stringify({ version: 1, from: 'violet' }));
    expect(preview()).not.toHaveTextContent('차트 색');
    await press('적용', preview());
    expect(f.control.values.theme).toEqual({ version: 1, from: 'violet', chart });
    await give(JSON.stringify({ version: 1, from: 'violet', chart: { set: 'other' } }));
    expect(preview()).toHaveTextContent('아직 화면에는 쓰지 않습니다');
    await press('적용', preview());
    expect(f.control.values.theme).toEqual({ version: 1, from: 'violet', chart: { set: 'other' } });
  });

  it('takes an empty chart part as no chart colours', async () => {
    const f = await open({ theme: own });
    await give(JSON.stringify({ version: 1, from: 'violet', chart: {} }));
    expect(preview()).not.toHaveTextContent('차트 색');
    await press('적용', preview());
    expect(f.control.values.theme).toEqual({ version: 1, from: 'violet', chart });
  });

  it.each<[string, JsonValue, object, boolean]>([
    ['other stored ones', own, { set: 'other' }, true],
    ['the same stored ones', own, chart, false],
    ['none', 'green', { set: 'other' }, false],
  ])('says before «적용» that chart colours in the file replace %s', async (_, theme, inFile, told) => {
    await open({ theme });
    await give(JSON.stringify({ version: 1, from: 'violet', chart: inFile }));
    expect(preview()).toHaveTextContent('차트 색도 들어 있습니다');
    expect(/지금 저장된 차트 색은 이 파일의 색으로 바뀝니다/.test(preview().textContent!)).toBe(told);
  });

  it('exports a file that its own import accepts when the chart colours are deeply nested', async () => {
    let deep: JsonValue = Array<number>(2000).fill(0);
    for (let level = 0; level < 20; level++) deep = [deep];
    const theme = { version: 1, from: 'green', chart: { deep } };
    const f = await open({ theme });
    await press('파일로 저장');
    expect(saved[0]!.blob.size).toBeLessThanOrEqual(PREFERENCE_VALUE_MAX_BYTES);
    await choose('블루');
    await give(new File([saved[0]!.blob], 'theme.json'));
    await press('적용', preview());
    expect(f.control.values.theme).toEqual(theme);
  });

  it('shows and keeps the name of a file without an own accent', async () => {
    const f = await open();
    await give(JSON.stringify({ version: 1, name: 'Team', from: 'green' }));
    expect(preview()).toHaveTextContent('Team');
    await press('적용', preview());
    expect(f.control.values.theme).toEqual({ version: 1, name: 'Team', from: 'green' });
  });

  it('changes nothing on «취소» and on Escape, which leaves the window open', async () => {
    const user = userEvent.setup();
    const f = await open({ theme: own });
    await give(JSON.stringify({ ...own, name: 'Team' }));
    expect(preview()).toHaveTextContent('Team');
    await press('취소', preview());
    await give(JSON.stringify({ version: 1, from: 'violet' }));
    await user.keyboard('{Escape}');
    expect(within(page()).queryByRole('region', { name: '불러온 색' })).toBeNull();
    expect(within(page()).getByRole('button', { name: '파일 불러오기' })).toHaveFocus();
    expect(themes(f)).toEqual([]);
    await user.keyboard('{Escape}');
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  const { accent } = own;
  it.each([
    ['no JSON', 'color: red', ['테마 파일이 아닙니다']],
    ['JSON of something else', '[1]', ['테마 파일이 아닙니다']],
    ['a later version', JSON.stringify({ ...own, version: 2 }), ['이 버전에서 쓸 수 없는']],
    ['an unknown key', JSON.stringify({ ...own, font: 'x' }), ['모르는 항목']],
    ['an unknown base', JSON.stringify({ ...own, from: 'pink' }), ['바탕 테마']],
    ['a name that is too long', JSON.stringify({ ...own, name: 'x'.repeat(41) }), ['40자']],
    ['a missing colour', JSON.stringify({ ...own, accent: { ...accent, row: undefined } }), ['색 네 개']],
    ['chart colours that are too large', JSON.stringify({ ...own, chart: { x: 'x'.repeat(THEME_CHART_MAX_BYTES) } }), ['차트 색']],
    ['several faults', JSON.stringify({ ...own, from: 'pink', name: '' }), ['바탕 테마', '이름']],
    ['an unreadable colour', JSON.stringify({ ...own, accent: { ...accent, hover: '#eeeeee' } }), ['마우스를 올렸을 때']],
    ['a status colour', JSON.stringify({ ...own, accent: deriveAccent('#c0392b') }), ['«오류»']],
  ])('refuses %s with the reason, and changes nothing', async (_, text, reasons) => {
    const f = await open({ theme: 'green' });
    await give(text);
    const alert = within(item('화면 테마')).getByRole('alert');
    for (const reason of reasons) expect(alert).toHaveTextContent(reason);
    expect(within(page()).queryByRole('button', { name: '적용' })).toBeNull();
    await press('닫기');
    expect(themes(f)).toEqual([]);
    expect(root.dataset.theme).toBe('green');
  });

  it('refuses a file over the size of a preference without reading it', async () => {
    await open();
    const file = new File(['x'.repeat(PREFERENCE_VALUE_MAX_BYTES + 1)], 'big.json');
    const read = vi.spyOn(file, 'text');
    await give(file);
    expect(within(item('화면 테마')).getByRole('alert')).toHaveTextContent('너무 큽니다');
    expect(read).not.toHaveBeenCalled();
  });
});

describe('a failed save', () => {
  it('says beside the theme that the former one is back, and «다시 저장» saves the lost one', async () => {
    const f = await open({ theme: 'green' });
    f.control.refuse = true;
    await choose('퍼플');
    expect([checked('화면 테마'), root.dataset.theme]).toEqual(['그린', 'green']);
    expect(within(item('화면 테마')).getByRole('alert')).toHaveTextContent('되돌렸습니다');
    expect(within(item('언어')).queryByRole('alert')).toBeNull();
    expect(within(item('움직임')).queryByRole('alert')).toBeNull();
    f.control.refuse = false;
    await press('다시 저장');
    expect([checked('화면 테마'), f.control.values.theme]).toEqual(['퍼플', 'violet']);
    expect(within(page()).queryByRole('alert')).toBeNull();
    expect(within(item('화면 테마')).getByRole('radio', { name: '퍼플' })).toHaveFocus();
  });

  it('brings a message below the visible part of the column into view', async () => {
    const shown: string[] = [];
    const former = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value(this: Element, how: ScrollIntoViewOptions) { shown.push(`${this.textContent} ${how.block}`); } });
    try {
      const f = await open({ theme: 'green' });
      shown.length = 0;
      f.control.refuse = true;
      await choose('퍼플');
      expect(shown.filter(text => /다시 저장 nearest$/.test(text))).toHaveLength(1);
      await give('nonsense');
      expect(shown.filter(text => /닫기 nearest$/.test(text))).toHaveLength(1);
    } finally {
      if (former) Object.defineProperty(Element.prototype, 'scrollIntoView', former); else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('takes the message away when the person chooses again', async () => {
    const f = await open({ theme: 'green' });
    f.control.refuse = true;
    await choose('퍼플');
    f.control.refuse = false;
    await choose('블루');
    expect(within(page()).queryByRole('alert')).toBeNull();
  });

  it('ends the attempt when another tab saves something else, so nothing can send the lost theme again', async () => {
    const f = await open({ theme: 'green' });
    f.control.refuse = true;
    await choose('퍼플');
    expect(within(item('화면 테마')).getByRole('alert')).toBeInTheDocument();
    f.control.refuse = false;
    await changeElsewhere(f.control, { theme: { version: 1, from: 'blue', chart } });
    expect(within(page()).queryByRole('alert')).toBeNull();
    expect(within(page()).queryByRole('button', { name: '다시 저장' })).toBeNull();
  });

  it('ends the attempt when the account confirms its value, and does not bring the message back later', async () => {
    const f = await open({ theme: 'green' });
    f.control.refuse = true;
    await choose('퍼플');
    f.control.refuse = false;
    await changeElsewhere(f.control, { theme: 'violet' });
    expect(within(page()).queryByRole('alert')).toBeNull();
    await changeElsewhere(f.control, { theme: 'blue' });
    expect(within(page()).queryByRole('alert')).toBeNull();
  });

  it('still tells the failure of a choice made while the one before it was being saved', async () => {
    const f = await open({ theme: 'green' });
    const patch = f.adapter.patchPreferences;
    let answer!: () => void;
    const gate = new Promise<void>(resolve => { answer = resolve; });
    f.adapter.patchPreferences = async body => { const result = await patch(body); await gate; return result; };
    await choose('퍼플');
    await choose('블루');
    f.control.refuse = true;
    await settle(answer);
    expect(checked('화면 테마')).toBe('퍼플');
    expect(within(item('화면 테마')).getByRole('alert')).toHaveTextContent('되돌렸습니다');
  });

  it.each<[string, string[], JsonValue[]]>([
    ['another tab saves a theme that was chosen on the way', ['퍼플', '블루', '그린'], ['blue']],
    ['another tab saves the lost theme, and later one that was chosen on the way', ['퍼플', '그린', '블루', '그린'], ['green', 'blue']],
  ])('ends the attempt that was lost after an earlier choice was saved when %s', async (_, choices, elsewhere) => {
    const f = await open({ theme: 'green' });
    const answer = holdNext(f);
    await choose(choices[0]!);
    for (const name of choices.slice(1)) await choose(name);
    f.control.refuse = true;
    await settle(answer);
    expect(themes(f)).toEqual(['violet', 'green']);
    expect(checked('화면 테마')).toBe('퍼플');
    expect(within(item('화면 테마')).getByRole('button', { name: '다시 저장' })).toBeInTheDocument();
    f.control.refuse = false;
    for (const theme of elsewhere) {
      await changeElsewhere(f.control, { theme });
      expect(within(page()).queryByRole('button', { name: '다시 저장' })).toBeNull();
    }
  });

  it('ends the attempt when its value is saved, also when the same value was chosen on the way', async () => {
    let account: ReturnType<typeof usePreferenceController> = null;
    function Elsewhere() { account = usePreferenceController(); return null; }
    const f = server({ theme: 'blue' });
    render(app(f.adapter, { children: <Elsewhere /> }));
    await loaded();
    await settle();
    const answer = holdNext(f);
    await choose('그린');
    await choose('퍼플');
    await choose('그린');
    await settle(answer);
    expect(f.control.values.theme).toBe('green');
    await changeElsewhere(f.control, { theme: 'violet' });
    // A theme set outside this window fails; the green one was saved long ago.
    f.control.refuse = true;
    await settle(() => { account!.set('theme', 'blue', { revertOnFailure: true }); });
    expect(account!.state().reverted).toBe(1);
    expect(within(page()).queryByRole('alert')).toBeNull();
  });

  it('still tells a failed save after the first read had failed too', async () => {
    const f = server({ lang: 'ko' });
    f.control.readFails = true;
    f.control.refuse = true;
    render(app(f.adapter));
    await loaded();
    await settle();
    await choose('English');
    f.control.readFails = false;
    await press('Save again', item('Language'));
    expect(within(item('Language')).getByRole('alert')).toHaveTextContent('Could not save');
  });

  it('keeps the language on screen, says that it is not saved, and tries again', async () => {
    const f = await open();
    f.control.refuse = true;
    await choose('English');
    expect(checked('Language')).toBe('English');
    expect(within(item('Language')).getByRole('alert')).toHaveTextContent('Could not save');
    expect(within(item('Motion')).queryByRole('alert')).toBeNull();
    expect(within(item('Theme')).queryByRole('alert')).toBeNull();
    await press('Save again');
    expect(within(item('Language')).getByRole('alert')).toBeInTheDocument();
    f.control.refuse = false;
    await press('Save again');
    expect(f.control.values.lang).toBe('en');
    expect(within(page()).queryByRole('alert')).toBeNull();
  });

  it('says nothing for a value that failed before the window was opened', async () => {
    const f = server();
    f.control.refuse = true;
    window.history.replaceState(null, '', '/first?v=1');
    let account: ReturnType<typeof usePreferenceController> = null;
    let show = () => {};
    function Elsewhere() { account = usePreferenceController(); const { setSettingsOpen } = useHostPlatform(); show = () => setSettingsOpen(true); return null; }
    render(app(f.adapter, { children: <Elsewhere /> }));
    await settle();
    await settle(() => { account!.set('lang', 'en'); });
    expect(account!.state().failure).toBe('write');
    await settle(show);
    await waitFor(() => item('Theme'));
    expect(within(page()).queryByRole('alert')).toBeNull();
    // The value waiting from before fails again with this one; only this one was chosen here.
    await choose('Turn on motion');
    expect(within(item('Motion')).getByRole('alert')).toBeInTheDocument();
    expect(within(item('Language')).queryByRole('alert')).toBeNull();
  });
});

describe('who tells a failed save (#4783)', () => {
  let toasts: ReturnType<typeof useToastList> = [];
  let account: NonNullable<ReturnType<typeof usePreferenceController>>;
  let platform: ReturnType<typeof useHostPlatform>;
  function Covered() { toasts = useToastList(); account = usePreferenceController()!; platform = useHostPlatform(); return null; }
  async function openOver(values: Record<string, JsonValue> = {}, openViaHistory = false) {
    const f = server(values);
    if (openViaHistory) window.history.replaceState(null, '', '/first?v=1&q=x');
    render(app(f.adapter, { children: <Covered /> }));
    if (openViaHistory) { await settle(); await settle(() => { platform.setSettingsOpen(true); }); }
    await loaded();
    await settle();
    f.control.refuse = true;
    return f;
  }
  const UNSAVED = /저장하거나 불러오지 못했습니다|could not be saved or loaded/, REVERTED = /이전 값으로 되돌렸습니다|previous setting/;
  const summary = () => toasts.map(({ text, detail }) => ({ text, detail }));

  it.each([['English', 'Language', UNSAVED], ['움직임 줄이기', '움직임', UNSAVED], ['퍼플', '화면 테마', REVERTED]])('tells «%s» beside the item alone, and in one toast once the window closes with it', async (choice, name, text) => {
    await openOver({ theme: 'green' });
    await choose(choice);
    expect(within(item(name)).getByRole('alert')).toBeInTheDocument();
    expect(toasts).toEqual([]);
    await press(name === 'Language' ? 'Back' : '돌아가기');
    expect(summary()).toEqual([{ text: expect.stringMatching(text), detail: name }]);
  });

  type Exit = 'back' | 'escape' | 'history' | 'navigate';
  const leaveBy = async (exit: Exit, backLabel: string) => {
    if (exit === 'back') await press(backLabel);
    else if (exit === 'escape') { await userEvent.setup().keyboard('{Escape}'); await settle(); }
    else if (exit === 'history') await settle(() => { window.history.back(); });
    else await settle(() => { platform.navigate('/second'); });
  };

  it.each<[Exit, string, string, RegExp, boolean]>([
    ['back', 'English', 'Language', UNSAVED, true],
    ['back', 'English', 'Language', UNSAVED, false],
    ['escape', '움직임 줄이기', '움직임', UNSAVED, true],
    ['escape', '움직임 줄이기', '움직임', UNSAVED, false],
    ['history', '퍼플', '화면 테마', REVERTED, true],
    ['history', '퍼플', '화면 테마', REVERTED, false],
    ['navigate', '움직임 줄이기', '움직임', UNSAVED, true],
    ['navigate', '움직임 줄이기', '움직임', UNSAVED, false],
  ])('closes via %s during an in-flight retry of «%s» (%s)', async (exit, choice, name, text, fails) => {
    const f = await openOver({ theme: 'green' }, exit === 'history');
    await choose(choice);
    expect(within(item(name)).getByRole('alert')).toBeInTheDocument();
    const answer = holdNext(f);
    f.control.refuse = fails;
    await press(name === 'Language' ? 'Save again' : '다시 저장', item(name));
    await leaveBy(exit, name === 'Language' ? 'Back' : '돌아가기');
    expect(toasts).toEqual([]);
    await settle(answer);
    expect(summary()).toEqual(fails ? [{ text: expect.stringMatching(text), detail: name }] : []);
  });

  it.each([['refused', true], ['accepted', false]])('closes while a Theme retry recovers a failed import and the queued patch is %s', async (_, fails) => {
    const f = server({ theme: 'green' });
    let importedAt: string | null = null;
    let importFails = true;
    let importGate: Promise<void> | null = null;
    let releaseImport!: () => void;
    const snap = (ok: boolean) => ({ outcome: ok ? 'ok' as const : 'error' as const, data: ok ? { values: { ...f.control.values }, importedAt } : null, assessments: [], trust: null, correlationId: 'c' });
    f.adapter.readPreferences = async () => snap(true);
    f.adapter.importPreferences = async () => {
      await importGate;
      if (importFails) return snap(false);
      importedAt = '2026-11-01T00:00:00Z';
      return snap(true);
    };
    const basePatch = f.adapter.patchPreferences;
    f.adapter.patchPreferences = async patch => {
      f.control.refuse = fails && Boolean(patch.set && 'theme' in patch.set);
      return basePatch(patch);
    };
    render(app(f.adapter, { children: <Covered /> }));
    await loaded();
    await settle();
    await choose('퍼플');
    expect(within(item('화면 테마')).getByRole('alert')).toHaveTextContent('«퍼플» 테마');
    await settle(() => { for (const toast of toasts) platform.dismissToast(toast.id); });
    expect(toasts).toEqual([]);
    importFails = false;
    importGate = new Promise<void>(resolve => { releaseImport = resolve; });
    await press('다시 저장', item('화면 테마'));
    await press('돌아가기');
    expect(toasts).toEqual([]);
    await settle(releaseImport);
    expect(summary()).toEqual(fails ? [{ text: expect.stringMatching(REVERTED), detail: '화면 테마' }] : []);
  });

  it.each<['motion' | 'theme' | 'navigate']>([['motion'], ['theme'], ['navigate']])('hands over two failed items with both names when %s retries', async kind => {
    const f = await openOver({ theme: 'green' });
    await choose('움직임 줄이기');
    await choose('퍼플');
    expect(toasts).toEqual([]);
    const answer = holdNext(f);
    if (kind === 'motion') { await press('다시 저장', item('움직임')); await press('돌아가기'); }
    else if (kind === 'theme') { await press('다시 저장', item('화면 테마')); await press('돌아가기'); }
    else await settle(() => { platform.navigate('/second'); });
    await settle(answer);
    expect(toasts).toHaveLength(2);
    expect(summary()).toEqual(expect.arrayContaining([
      { text: expect.stringMatching(UNSAVED), detail: '움직임' },
      { text: expect.stringMatching(REVERTED), detail: '화면 테마' },
    ]));
  });

  it('rewords a handed-over toast and its item name in place when the language changes', async () => {
    const f = await openOver({ theme: 'green' });
    await choose('퍼플');
    await press('돌아가기');
    expect(summary()).toEqual([{ text: expect.stringMatching(REVERTED), detail: '화면 테마' }]);
    const id = toasts[0]!.id;
    f.control.refuse = false;
    await settle(() => { platform.setSettingsOpen(true); });
    await loaded();
    await choose('English');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.id).toBe(id);
    expect(toasts[0]!.text).toMatch(/previous setting/);
    expect(toasts[0]!.detail).toBe('Theme');
  });

  it('raises no toast when the window closes after «다시 저장» worked', async () => {
    const f = await openOver();
    await choose('English');
    f.control.refuse = false;
    await press('Save again');
    await press('Back');
    expect(toasts).toEqual([]);
  });

  it('raises the toast when the value was not chosen in the window, or another key failed with it', async () => {
    await openOver({ theme: 'green' });
    await settle(() => { account.set('theme', 'violet', { revertOnFailure: true }); });
    expect(summary()).toEqual([{ text: expect.stringMatching(REVERTED), detail: undefined }]);
    await choose('움직임 줄이기');
    expect(toasts).toHaveLength(1);
    await settle(() => { account.set('lastScope', 's1'); });
    expect(summary()).toEqual([{ text: expect.stringMatching(REVERTED), detail: undefined }, { text: expect.stringMatching(UNSAVED), detail: undefined }]);
  });

  it('keeps an earlier refused favorite in the joined toast when Motion and Theme hand over on Back (C8)', async () => {
    await openOver({ theme: 'green' });
    await settle(() => { account.set('favorites', ['first']); });
    expect(summary()).toEqual([{ text: expect.stringMatching(UNSAVED), detail: undefined }]);
    await choose('움직임 줄이기');
    await choose('퍼플');
    await press('돌아가기');
    expect(toasts.length).toBeLessThanOrEqual(2);
    expect(summary()).toEqual(expect.arrayContaining([
      { text: expect.stringMatching(UNSAVED), detail: '움직임, 다른 설정' },
      { text: expect.stringMatching(REVERTED), detail: '화면 테마' },
    ]));
  });

  it('keeps a delayed background visit silent beside Motion while open, and raises one named toast on close (C9)', async () => {
    const f = server();
    window.history.replaceState(null, '', '/first?v=1&q=x');
    render(app(f.adapter, { children: <Covered /> }));
    await settle();
    // Same-menu URL change schedules a delayed recents write (1 s).
    await settle(() => { platform.navigate('/first?v=1&q=y'); });
    await settle(() => { platform.setSettingsOpen(true); });
    await loaded();
    await settle();
    f.control.refuse = true;
    await choose('움직임 줄이기');
    expect(within(item('움직임')).getByRole('alert')).toBeInTheDocument();
    expect(toasts).toEqual([]);
    await waitFor(() => expect(f.control.patches.some(p => Boolean(p.set && 'recents' in p.set && 'motion' in p.set))).toBe(true), { timeout: 2500 });
    await settle();
    expect(toasts).toEqual([]);
    await press('돌아가기');
    expect(summary()).toEqual([{ text: expect.stringMatching(UNSAVED), detail: '움직임' }]);
  });

  it('says of a language that is not saved what a reload brings, in the language on the screen', async () => {
    await openOver();
    await choose('English');
    expect(within(item('Language')).getByRole('alert')).toHaveTextContent('Could not save. Reloading before it is saved brings back the last saved value.');
    expect(within(item('Language')).getByRole('button', { name: 'Reset Language to default' })).toHaveTextContent(/^Reset$/);
  });

  const long = 'W'.repeat(40);
  it.each<[string, () => Promise<void>, string]>([
    ['a card', () => choose('퍼플'), '«퍼플» 테마'],
    ['an own colour without a name', () => choose('직접 고르기'), '«내 색» 테마'],
    ['a named file without an accent', async () => { await give(JSON.stringify({ version: 1, from: 'violet', name: 'Sample' })); await press('적용', preview()); }, '«Sample» 테마'],
    ['an own colour with a name of 40 characters', async () => { await give(JSON.stringify({ ...own, name: long })); await press('적용', preview()); }, `«${long}» 테마`],
    ['a name with a replacement pattern', async () => { await give(JSON.stringify({ ...own, name: '$& $1' })); await press('적용', preview()); }, '«$& $1» 테마'],
  ])('names the theme that was not saved, also for «다시 저장»: %s', async (_, act_, named) => {
    await openOver({ theme: 'green' });
    await act_();
    const again = within(item('화면 테마')).getByRole('button', { name: '다시 저장' });
    expect(again).toHaveAccessibleDescription(expect.stringContaining(named));
    const text = within(item('화면 테마')).getByText(new RegExp(`^${named.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&')}`));
    expect(text).toHaveTextContent('되돌렸습니다');
    // A long name without a space breaks inside the row.
    expect(text).toHaveClass('min-w-0', 'break-words');
    // The icon stays beside the text: only «다시 저장» can go to the next line.
    const group = text.parentElement!;
    expect(group.querySelector('svg')).not.toBeNull();
    expect(group).toHaveClass('flex', 'min-w-0');
    expect(group).not.toHaveClass('flex-wrap');
    expect(group).not.toContainElement(again);
  });
});

describe('what a refused colour asks for helps (#4783)', () => {
  const problemsOf = (accent: object) => { const check = checkTheme({ version: 1, from: 'blue', accent }); return check.ok ? [] : check.problems; };
  it.each<[ThemeProblem, string, string]>([['text_on_hover', '#00dc00', '#006400'], ['base_on_soft', '#5a737d', '#1f3a44'], ['base_on_row', '#50737d', '#1f3a44']])('%s: a darker colour', (code, light, dark) => {
    expect(problemsOf(deriveAccent(light))).toContain(code);
    expect(problemsOf(deriveAccent(dark))).not.toContain(code);
    expect([PROBLEMS[code].ko, PROBLEMS[code].en]).toEqual([expect.stringContaining('더 진한 색을 골라 주세요'), expect.stringContaining('Pick a darker')]);
  });
  // The picker derives light backgrounds, so only a file has these two.
  it.each<[ThemeProblem, object, object]>([['text_on_row', { row: '#8a8a8a' }, { row: '#dcebf1' }], ['label_unreadable', { row: '#303030' }, { row: '#dcebf1' }]])('%s: a lighter background in the file', (code, dark, light) => {
    expect(problemsOf({ ...own.accent, ...dark })).toContain(code);
    expect(problemsOf({ ...own.accent, ...light })).not.toContain(code);
    expect([PROBLEMS[code].ko, PROBLEMS[code].en]).toEqual([expect.stringContaining('더 밝게'), expect.stringContaining('lighter')]);
  });

  it('tells which characters a colour value takes', async () => {
    await open({ theme: own });
    await type('#12');
    await settle(() => { fireEvent.blur(field()); });
    expect(within(item('화면 테마')).getByRole('alert')).toHaveTextContent('# 뒤에 0~9와 a~f로 여섯 자리를 적어 주세요. 예: #635bce');
  });
});

describe('the keyboard alone', () => {
  it('reaches and changes every item', async () => {
    const user = userEvent.setup();
    const f = await open();
    // Radix selects the choice it moves to while the arrow key is still down.
    const arrow = async (key: string) => { await user.keyboard(`{${key}>}`); await settle(); await user.keyboard(`{/${key}}`); };
    const reach = async (inside: () => HTMLElement) => {
      for (let step = 0; step < 20 && !inside().contains(document.activeElement); step++) await user.tab();
      expect(inside()).toContainElement(document.activeElement as HTMLElement);
    };
    await reach(() => item('언어'));
    await arrow('ArrowRight');
    expect(f.control.values.lang).toBe('en');
    await reach(() => within(page()).getByRole('radiogroup', { name: 'Motion' }));
    await arrow('ArrowDown');
    expect(f.control.values.motion).toBe('on');
    await reach(() => within(page()).getByRole('radiogroup', { name: 'Theme' }));
    await arrow('ArrowDown');
    expect(f.control.values.theme).toBe('violet');
    await arrow('ArrowDown');
    await arrow('ArrowDown');
    expect(f.control.values.theme).toMatchObject({ from: 'green', accent: {} });
    await reach(() => within(page()).getByRole('textbox', { name: 'Color value' }).parentElement!);
    await user.clear(document.activeElement as HTMLElement);
    await user.keyboard('#8e2f8a');
    await settle();
    expect(f.control.values.theme).toMatchObject({ accent: { base: '#8e2f8a' } });
  });
});
