/** #4694: «시스템» assembled from the real table, bar, confirmation and drawer. */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { memoryStorage } from '@ap/kernel/testing';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { featureQueryClient } from '@ap/feature-bridge';
import { mountAt, warmPages } from '../../test-support';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [P, A, B, C, D] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];
const PERSON = id(8);
const systems = [
  { id: P, name: '플랫폼', external_key: 'platform', archived: false },
  { id: A, name: '생산 분석', external_key: 'space:operations', archived: false },
  { id: B, name: '설비 점검', external_key: null, archived: false },
  { id: C, name: '교대 일지', external_key: null, archived: false },
  { id: D, name: '이전 자료 보관소', external_key: 'space:archive', archived: true },
];
type Mode = 'open' | 'restricted';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let modes: Record<string, Mode>;
let updatedAt: Record<string, string>;
let tick: number;
let writes: { id: string; method: string; path: string; body: Record<string, unknown> }[];
let refuse: string | null;
let readFails: boolean;
let saveTakes: number;
let archivedLater: string[];
let restore: () => void;

beforeAll(warmPages, 60_000);
beforeEach(() => {
  restore = stubCompactTableGeometry(1000);
  vi.stubGlobal('localStorage', memoryStorage());
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  modes = { [P]: 'open', [A]: 'open', [B]: 'open', [C]: 'restricted', [D]: 'open' };
  updatedAt = { [P]: '2026-11-01T00:00:01.000Z', [A]: '2026-11-01T00:00:01.000Z', [B]: '2026-11-01T00:00:01.000Z', [C]: '2026-11-01T00:00:01.000Z', [D]: '2026-11-01T00:00:01.000Z' };
  tick = 1;
  writes = []; refuse = null; readFails = false; saveTakes = 0; archivedLater = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'PATCH') {
      const target = path.split('/').at(-1)!;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      writes.push({ id: target, method: init.method, path, body });
      if (saveTakes > 0) await new Promise(done => setTimeout(done, saveTakes));
      if (target === refuse) return json({ code: 'permission.denied', message: 'x' }, 409);
      modes[target] = body.voc_create_mode as Mode;
      tick += 1;
      updatedAt[target] = `2026-11-01T00:00:${String(tick).padStart(2, '0')}.000Z`;
      return json({ id: target, voc_create_mode: modes[target], updated_at: updatedAt[target] });
    }
    if (path.includes('/space-links')) return json({ items: [{ space_id: 'operations', managed_system_id: A, declared: true }, { space_id: 'archive', managed_system_id: D, declared: false }], platform_managed_system_id: P });
    if (path.includes('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
    if (path.includes('/permissions/grants')) return readFails ? json({ code: 'internal.unexpected', message: 'x' }, 500)
      : json({ items: [{ id: id(9), actor_id: PERSON, capability: 'voc.create', managed_system_id: A, granted_by_actor_id: PERSON, granted_at: '2026-11-01T00:00:00Z', expires_at: null }] });
    if (path.includes('/actors?')) return json({ actors: [{ id: PERSON, display_name: '김민서', email: 'u@example.com', role_level: 'user', actor_type: 'internal_member' }, { id: id(7), display_name: '이지훈', email: 'v@example.com', role_level: 'user', actor_type: 'internal_member' }] });
    return json({ items: systems.map(({ archived, ...system }) => ({ ...system, slug: system.id, archived_at: archived || archivedLater.includes(system.id) ? '2026-01-01T00:00:00Z' : null, voc_create_mode: modes[system.id], updated_at: updatedAt[system.id] })), total: systems.length });
  }));
});
afterEach(() => { cleanup(); featureQueryClient.clear(); setFeatureApi(null); restore(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const row = (target: string) => document.querySelector<HTMLElement>(`[data-row-id="${target}"]`)!;
const bar = () => document.querySelector<HTMLElement>('[data-table-selection-bar]')!;
const pick = async (...names: string[]) => { for (const name of names) fireEvent.click(await screen.findByRole('checkbox', { name: `선택 ${name}` })); };
const described = (element: HTMLElement) => document.getElementById(element.getAttribute('aria-describedby') ?? '')?.textContent;
const isOff = (element: HTMLElement) => (element as HTMLButtonElement).disabled;
const press = (name: string) => { const button = screen.getByRole('button', { name }); button.focus(); fireEvent.click(button); };
async function mount() {
  mountAt('/operations/systems');
  await screen.findByRole('checkbox', { name: '선택 생산 분석' }, { timeout: 20_000 });
}
async function ask(mode: string, ...names: string[]) {
  await pick(...names);
  press(mode);
  return screen.findByRole('dialog', { name: /VOC 등록을/ });
}
const fact = (dialog: HTMLElement, term: RegExp) => within(dialog).getByText(term).nextElementSibling;
async function draftOf(target: string) {
  fireEvent.click(within(row(target)).getByText(systems.find(system => system.id === target)!.name));
  const drawer = await screen.findByRole('dialog');
  fireEvent.click(within(drawer).getByRole('radio', { name: '지정한 사람만' }));
  return drawer;
}

describe('rows', () => {
  it('locks the platform and an archived system with the reason, on the same line as the others', async () => {
    await mount();
    expect(described(within(row(P)).getByRole('button', { name: '플랫폼 선택 잠김' }))).toMatch(/항상 모두/);
    expect(described(within(row(D)).getByRole('button', { name: '이전 자료 보관소 선택 잠김' }))).toMatch(/보관된 시스템/);
    expect(row(P).querySelector('[data-column="voc"]')!.innerHTML).toBe(row(B).querySelector('[data-column="voc"]')!.innerHTML);
    expect(within(row(C)).getByText('직접 지정 없음')).toBeTruthy();
    expect(within(row(C)).getByTitle(/전체 부여·명시적 거부/)).toBeTruthy();
  });

  it('selects nothing and says «확인 필요» while the settings are unknown, and reads again inside the card', async () => {
    readFails = true;
    mountAt('/operations/systems');
    const again = await screen.findByRole('button', { name: '설정 다시 불러오기' }, { timeout: 20_000 });
    expect(again.closest('section')?.contains(row(A))).toBe(true);
    expect(within(row(A)).getByText('확인 필요')).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1); // the disabled header one
    readFails = false;
    fireEvent.click(again);
    await screen.findByRole('checkbox', { name: '선택 생산 분석' });
    expect(screen.queryByText('확인 필요')).toBeNull();
  });
});

it('sorts «VOC 등록» by how far the setting is narrowed, not by its words', async () => {
  await mount();
  const order = () => [...document.querySelectorAll('[data-row-id]')].map(element => element.getAttribute('data-row-id'));
  const sort = () => fireEvent.click(within(screen.getByRole('columnheader', { name: /VOC 등록/ })).getAllByRole('button')[0]!);
  sort();
  await waitFor(() => expect(order()[0]).toBe(C));
  sort();
  await waitFor(() => expect(order().at(-1)).toBe(C));
});

describe('filter', () => {
  const only = async (label: string) => {
    fireEvent.click(within(screen.getByRole('group', { name: '필터' })).getAllByRole('button', { name: /VOC 등록/ })[0]!);
    fireEvent.click(await screen.findByRole('checkbox', { name: label }));
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
  };
  it('stays while rows are selected and the confirmation says how many of them it hides', async () => {
    await mount();
    await pick('설비 점검', '교대 일지');
    await only('모두');
    await waitFor(() => expect(row(C)).toBeNull());
    expect(bar().textContent).toContain('2개 선택');
    press('지정한 사람만으로');
    expect((await screen.findByRole('dialog')).textContent).toContain('2개 선택 · 필터로 숨겨진 1개 포함');
  });

  it('drops the hidden-rows phrase when the dialog is asked about fewer rows than are selected', async () => {
    await mount();
    // Make B unknown under 'restricted' via a 500 response.
    const originalFetch = fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH' && String(input).endsWith(`/${B}`)) {
        return json({ code: 'internal.unexpected', message: 'lost' }, 500);
      }
      return originalFetch(input, init);
    }));
    const first = await ask('지정한 사람만으로', '설비 점검');
    fireEvent.click(within(first).getByRole('button', { name: '1개 시스템에 적용' }));
    await waitFor(() => expect(bar()?.textContent).toContain('1개 미확정'));
    // Now also select A (open) and C (restricted), then filter to '모두' so C is hidden.
    // B is still selected and unknown, so rule 5 leaves B out -> asked (2) < selected (3).
    await pick('생산 분석', '교대 일지');
    await only('모두');
    await waitFor(() => expect(row(C)).toBeNull());
    press('지정한 사람만으로');
    const dialog = await screen.findByRole('dialog', { name: /VOC 등록을/ });
    expect(dialog.textContent).toContain('2개 선택');
    expect(dialog.textContent).not.toContain('필터로 숨겨진');
  });

  it('keeps an empty result in the card with the way back', async () => {
    modes[C] = 'open';
    await mount();
    await only('지정한 사람만');
    const none = await screen.findByText('조건에 맞는 시스템이 없습니다.');
    expect(none.closest('section')?.querySelector('[role="group"][aria-label="필터"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '조건 초기화' }));
    await waitFor(() => expect(row(A)).not.toBeNull());
  });
});

describe('confirmation', () => {
  it('says what changes, what stays and who can register, and sends nothing on cancel', async () => {
    await mount();
    const dialog = await ask('지정한 사람만으로', '생산 분석', '설비 점검', '교대 일지');
    expect(fact(dialog, /^변경 2개$/)?.textContent).toContain('생산 분석, 설비 점검');
    expect(fact(dialog, /^이미 같은 설정 1개$/)?.textContent).toContain('교대 일지');
    expect(fact(dialog, /^지정한 사람$/)?.textContent).toContain('그대로 유지');
    // 교대 일지 has nobody either, but it does not change.
    const notice = dialog.querySelector('[data-tone="amber"]')!;
    expect(notice?.textContent).toContain('1개는 직접 지정한 사람이 없음: 설비 점검');
    expect(notice?.textContent).toContain('전체 부여·명시적 거부는 별도로 적용됩니다.');
    expect(notice.querySelector('svg')).not.toBeNull();
    expect(within(dialog).queryByText(/미저장 초안/)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '지정한 사람만으로' })));
    expect(writes).toEqual([]);
  });

  it('says that a draft is not applied and keeps it', async () => {
    await mount();
    const drawer = await draftOf(B);
    fireEvent.click(within(drawer).getByRole('button', { name: '상세 닫기' }));
    expect(within(row(B)).getByText('미저장')).toBeTruthy();
    const dialog = await ask('지정한 사람만으로', '생산 분석', '설비 점검');
    expect(fact(dialog, /^미저장 초안 1개$/)?.textContent).toContain('설비 점검: 저장된 설정에서 바꿉니다. 초안에 적은 내용은 적용하지 않고 남겨 둡니다.');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    press('모두로');
    expect(isOff(within(await screen.findByRole('dialog')).getByRole('button', { name: '0개 시스템에 적용' }))).toBe(true);
    expect(within(row(B)).getByText('미저장')).toBeTruthy();
  });
});

describe('apply and undo', () => {
  it('counts only the rows that really changed, keeps an already equal one out of the result, and undoes', async () => {
    await mount();
    const dialog = await ask('지정한 사람만으로', '생산 분석', '교대 일지');
    fireEvent.click(within(dialog).getByRole('button', { name: '1개 시스템에 적용' }));
    await waitFor(() => expect(bar()?.textContent).toContain('1개 완료 · 0개 실패'));
    // C10: verify path, method and whole body of each PATCH
    expect(writes).toEqual([{
      id: A,
      method: 'PATCH',
      path: `/api/features/managed-systems/${A}`,
      body: { voc_create_mode: 'restricted', expected_updated_at: '2026-11-01T00:00:01.000Z' },
    }]);
    const appliedAtA = updatedAt[A];
    // With C6, only approved changing rows enter the run: A is deselected on completion, C was never sent.
    expect(screen.getByRole('checkbox', { name: '선택 생산 분석' }).getAttribute('aria-checked')).toBe('false');
    const undo = screen.getByRole('button', { name: '일괄 변경 되돌리기' });
    await waitFor(() => expect(document.activeElement).toBe(undo));
    await act(async () => { fireEvent.click(undo); });
    await waitFor(() => expect(bar()?.textContent).toContain('1개를 되돌렸습니다.'));
    expect(writes[1]).toEqual({
      id: A,
      method: 'PATCH',
      path: `/api/features/managed-systems/${A}`,
      body: { voc_create_mode: 'open', expected_updated_at: appliedAtA },
    });
    expect(modes).toMatchObject({ [A]: 'open', [C]: 'restricted' });
    expect(document.activeElement).not.toBe(document.body);
  });

  it('C6: confirm returns only changing IDs so a row that was already in target mode is never sent even if another admin changes it while dialog is open', async () => {
    await mount();
    // C is already 'restricted'; A is 'open'. Dialog lists only A as changing.
    const dialog = await ask('지정한 사람만으로', '생산 분석', '교대 일지');
    expect(fact(dialog, /^변경 1개$/)?.textContent).toContain('생산 분석');
    expect(fact(dialog, /^이미 같은 설정 1개$/)?.textContent).toContain('교대 일지');
    // Another admin flips C to 'open' while the confirm dialog is open.
    modes[C] = 'open';
    updatedAt[C] = '2026-11-01T00:00:09.000Z';
    fireEvent.click(within(dialog).getByRole('button', { name: '1개 시스템에 적용' }));
    await waitFor(() => expect(bar()?.textContent).toContain('1개 완료 · 0개 실패'));
    expect(writes.map(w => w.id)).toEqual([A]);
  });

  // The first row's fresh read reaches the table before the later rows are sent, so each place in the run must give the same answer.
  it.each((['kept its mode', 'got the asked mode', 'was archived'] as const).flatMap(how => ([['first', A, '생산 분석', B], ['later', B, '설비 점검', A]] as const).map(row => [how, ...row] as const)))('names a system that %s by another admin meanwhile, never as failed, as the %s row of the run', async (how, _place, changed, name, other) => {
    saveTakes = 30; // as on a real network, the table is drawn again before the next row
    await mount();
    const dialog = await ask('지정한 사람만으로', '생산 분석', '설비 점검');
    updatedAt[changed] = '2026-11-01T00:00:09.000Z';
    if (how === 'got the asked mode') modes[changed] = 'restricted';
    if (how === 'was archived') archivedLater = [changed];
    fireEvent.click(within(dialog).getByRole('button', { name: '2개 시스템에 적용' }));
    await waitFor(() => expect(bar()?.textContent).toContain('1개 완료 · 0개 실패'));
    expect(bar().textContent).toContain(`다른 사람이 먼저 바꿈: ${name}.`);
    expect(writes.map(write => write.id)).toEqual([other]);
    expect(screen.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();
    expect(bar().textContent).not.toContain('개 선택');
  });

  it('C10: changes only the saved mode under an unsaved draft of people, right after the apply and after the undo', async () => {
    modes[A] = 'restricted';
    await mount();
    fireEvent.click(within(row(A)).getByText('생산 분석'));
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(await within(drawer).findByRole('button', { name: '이지훈 추가' }));
    const states = () => [within(drawer).getByText(/^미저장 · /).textContent, within(drawer).getByText(/^저장됨 · /).textContent];
    expect(states()).toEqual(['미저장 · 지정 2명', '저장됨 · 지정 1명']);
    await pick('생산 분석');
    press('모두로');
    fireEvent.click(await screen.findByRole('button', { name: '1개 시스템에 적용' }));
    await waitFor(() => expect(bar()?.textContent).toContain('1개 완료 · 0개 실패'));
    expect(states()).toEqual(['미저장 · 지정 2명', '저장됨 · 모두']);
    press('일괄 변경 되돌리기');
    await waitFor(() => expect(bar()?.textContent).toContain('1개를 되돌렸습니다.'));
    expect(states()).toEqual(['미저장 · 지정 2명', '저장됨 · 지정 1명']);
    expect(writes.map(write => Object.keys(write.body).sort().join())).toEqual(['expected_updated_at,voc_create_mode', 'expected_updated_at,voc_create_mode']);
  });

  it('C10: hides the undo button after the last applied system is saved on its own', async () => {
    await mount();
    const dialog = await ask('지정한 사람만으로', '설비 점검');
    fireEvent.click(within(dialog).getByRole('button', { name: '1개 시스템에 적용' }));
    await waitFor(() => expect(bar()?.textContent).toContain('1개 완료 · 0개 실패'));
    expect(screen.getByRole('button', { name: '일괄 변경 되돌리기' })).toBeTruthy();
    // Save B on its own in the drawer.
    fireEvent.click(within(row(B)).getByText('설비 점검'));
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(within(drawer).getByRole('radio', { name: '모두' }));
    fireEvent.click(within(drawer).getByRole('button', { name: '저장' }));
    await within(drawer).findByText('VOC 등록 권한을 저장했습니다.');
    expect(screen.queryByRole('button', { name: '일괄 변경 되돌리기' })).toBeNull();
  });

  it('says which system failed and names the one another admin changed before the undo', async () => {
    refuse = B;
    modes[C] = 'open';
    await mount();
    const dialog = await ask('지정한 사람만으로', '생산 분석', '설비 점검', '교대 일지');
    fireEvent.click(within(dialog).getByRole('button', { name: '3개 시스템에 적용' }));
    await waitFor(() => expect(bar()?.textContent).toContain('2개 완료 · 1개 실패'));
    expect(within(bar()).getByRole('listitem')?.textContent).toContain('설비 점검');
    expect(screen.getByRole('checkbox', { name: '선택 설비 점검' }).getAttribute('aria-checked')).toBe('true');
    // C10: failed row B was sent once and is not sent again during undo.
    expect(writes.filter(w => w.id === B)).toHaveLength(1);
    modes[A] = 'open';
    updatedAt[A] = '2026-11-01T00:00:50.000Z';
    press('일괄 변경 되돌리기');
    await waitFor(() => expect(bar()?.textContent).toContain('다른 관리자가 먼저 바꿔 되돌리지 않음: 생산 분석'));
    expect(bar()?.textContent).toContain('1개를 되돌렸습니다.');
    expect(writes.filter(w => w.id === A)).toHaveLength(1);
    expect(writes.filter(w => w.id === B)).toHaveLength(1);
  });
});

describe('drawer', () => {
  it('shows the saved message where the admin saved and keeps it in the card after closing', async () => {
    await mount();
    const drawer = await draftOf(B);
    fireEvent.click(within(drawer).getByRole('button', { name: '저장' }));
    expect(await within(drawer).findByText('VOC 등록 권한을 저장했습니다.')).toBeTruthy();
    expect(bar()?.textContent).not.toContain('저장했습니다');
    fireEvent.click(within(drawer).getByRole('button', { name: '상세 닫기' }));
    await waitFor(() => expect(bar()?.textContent).toContain('설비 점검 · VOC 등록 권한을 저장했습니다.'));
    await pick('교대 일지');
    const [saved, count] = [within(bar()).getByText(/저장했습니다/), within(bar()).getByTestId('selected-count')];
    expect(saved.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(row(B)).getByText('설비 점검'));
    expect(within(await screen.findByRole('dialog')).getByText('VOC 등록 권한을 저장했습니다.')).toBeTruthy();
  });
});
