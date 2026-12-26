// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuQuery } from '@ap/contracts';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { QueryState } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ConceptMappingRow, ConceptSuggestion } from '../../../endpoints';
import { knowledgeRegistry, mountWith, treeWith } from '../../test-support';
import { ConceptReview } from '../ConceptReview';
import SpecScreen from '../SpecScreen';

/** A re-check of a concept card that the server says will not pass takes back what the card copied, like a refusal (#4702). */
const modelId = '00000003-0000-4000-8000-000000000008', other = '00000003-0000-4000-8000-000000000009';
const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:spec-publish', 'knowledge:item-publish'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const row = (id: string, patch: Partial<ConceptMappingRow> = {}) => ({
  id, conceptId: 'c', conceptLabel: '로봇 이동', kind: 'event', modelId, modelName: 'A-100', targetKind: 'event', targetKey: 'ROBOT/MOVE', targetName: 'Move',
  targetState: 'present', relationKind: 'equivalent', reviewState: 'proposed', origin: 'human', similarityScore: null, similarityBasis: null, rejectReason: null, version: 1, ...patch,
}) as unknown as ConceptMappingRow;
const suggestion: ConceptSuggestion = {
  kind: 'event', source: { modelId, targetKey: 'ROBOT/MOVE', name: '로봇 이동' }, candidate: { modelId: other, modelName: 'B-10', targetKey: 'ROBOT/MOVE', name: '로봇 이송' }, score: 0.8, basis: { name_trgm: 1 }, proposal: true,
};
const reply = (patch: Partial<ApiResponse<unknown>>) => ({ outcome: 'ok', data: null, assessments: [], trust: null, correlationId: 'test', ...patch }) as ApiResponse<never>;
const lost = reply({ outcome: 'error', recovery: { retryable: false } });
const passing = reply({ outcome: 'error', recovery: { retryable: true } });
const unknownFailure = reply({ outcome: 'error' });
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30_000 });

let rows: ConceptMappingRow[], suggestions: ConceptSuggestion[], planning: ApiResponse<never> | null, recovery: ApiResponse<never> | null, listReads: number, holdRecovery: Promise<void> | null, conceptReads: number, restore: () => void;
/** The pair a proposal saves; unset, every write answers a conflict. */
let savedPair: ConceptMappingRow[] | null, writes: string[];
beforeEach(() => {
  rows = [row('a'), row('b', { modelId: other, modelName: 'B-10' })];
  suggestions = []; planning = null; recovery = null; holdRecovery = null; conceptReads = 0; listReads = 0; savedPair = null; writes = [];
  restore = stubCompactTableGeometry();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); restore(); vi.restoreAllMocks(); });

async function mount(name: string | RegExp) {
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&scopeId=MEM&tab=concept`);
  const session = testSession(['platform:view', 'knowledge:spec-publish', 'knowledge:item-publish']);
  const mappings = async ({ params }: MenuQuery) => {
    const { pageSize, reviewState, conceptId } = params as { pageSize?: number; reviewState?: string; conceptId?: string };
    if (pageSize === 50 && planning) return planning;
    if (reviewState === 'proposed' && pageSize !== 50) listReads++;
    // The card's own re-check, and the section's read of the same concept, ask for every review state at once.
    if (pageSize === 200 && !reviewState) { conceptReads++; await holdRecovery; if (recovery) return recovery; }
    if (savedPair && conceptId === 'saved') return reply({ data: { rows: savedPair, total: savedPair.length } });
    return reply({ data: { rows, total: rows.length } });
  };
  mountWith({ registry, slot: true, ui: <SpecScreen params={{ modelId }} />, adapter: testAdapter({
    session: () => session,
    menuQuery: async req => {
      if (req.endpoint === 'logKnowledge.conceptMappings') return mappings(req);
      if (req.endpoint === 'logKnowledge.conceptSuggestions') return reply({ data: { rows: suggestions, total: suggestions.length } });
      return req.endpoint === 'logKnowledge.modelSpec' ? reply({ outcome: 'empty' }) : reply({ data: { rows: [], total: 0 } });
    },
    menuAction: async req => {
      writes.push(req.action);
      const saved = savedPair && (req.action === 'logKnowledge.conceptPropose' ? { conceptId: 'saved', mappingId: 'saved-a', pairMappingId: 'saved-b' } : {});
      return { outcome: saved ? 'ok' : 'conflict', data: saved, version: null, fieldErrors: [] } as unknown as ActionResponse<never>;
    },
  }) });
  return within(await screen.findByRole('article', { name }, slow));
}
type Card = Awaited<ReturnType<typeof mount>>;
/** The card's own control for asking again, once it can be used. */
const reload = (card: Card) => waitFor(() => {
  const button = card.getByRole('button', { name: '최신 불러오기' }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  return button;
}, slow);

/** No attribute in `area`, itself included, carries a mapping id, a model id or a target key. */
function expectNoCopiedAttribute(area: Element, ...mappingIds: string[]) {
  const copied = [...mappingIds, modelId, other, 'ROBOT/MOVE'];
  const found = [area, ...area.querySelectorAll('*')].flatMap(element => [...element.attributes])
    .filter(({ value }) => copied.some(text => value.includes(text))).map(({ name, value }) => `${name}=${value}`);
  expect(found).toEqual([]);
}

describe('a conflict re-check', () => {
  async function conflict(first: ApiResponse<never>, name: string | RegExp = '검토 a') {
    const card = await mount(name);
    fireEvent.click(card.getByRole('button', { name: '거절' }));
    fireEvent.change(card.getByLabelText(/거절 사유/), { target: { value: '조건 다름' } });
    fireEvent.click(card.getByRole('button', { name: '거절하기' }));
    const button = await reload(card);
    // The section reads the concept again after the write; the prepared reply is for the card's own re-check.
    await waitFor(() => expect(conceptReads).toBe(2), slow);
    recovery = first;
    fireEvent.click(button);
    await card.findByText('데이터를 불러오지 못했습니다', {}, slow);
    return card;
  }
  const typed = (card: Card) => (card.getByLabelText(/거절 사유/) as HTMLTextAreaElement).value;

  it('withdraws the copied card content until an answer can be read, and keeps the way to ask again', async () => {
    const card = await conflict(lost);
    expect(card.queryByText('로봇 이동')).toBeNull();
    expect(typed(card)).toBe('조건 다름');

    // A next read that is under way, or fails with an error that may pass, brings nothing back.
    let release = () => {};
    holdRecovery = new Promise(resolve => { release = resolve; });
    recovery = passing;
    fireEvent.click(await reload(card));
    expect(card.queryByText('로봇 이동')).toBeNull();
    release();
    const retry = await card.findByRole('button', { name: '다시 시도' }, slow);
    expect(card.queryByText('로봇 이동')).toBeNull();

    recovery = null;
    await waitFor(() => { fireEvent.click(retry); expect(card.getByText('로봇 이동')).toBeTruthy(); }, slow);
    expect(typed(card)).toBe('조건 다름');
    expect((card.getByRole('button', { name: '거절하기' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('carries nothing copied in the name or description of a withdrawn stored card', async () => {
    const card = await conflict(lost);
    const article = screen.getByRole('article');
    expect(article.getAttribute('aria-label')).toBe('검토');
    expect(article.hasAttribute('aria-description')).toBe(false);
    recovery = null;
    fireEvent.click(await reload(card));
    await waitFor(() => expect(article.getAttribute('aria-label')).toBe('검토 a'), slow);
    expect(article.getAttribute('aria-description')).toBe('a');
  });

  it('carries no copied id or key in any attribute of a withdrawn stored card', async () => {
    rows = [row('mapping-1'), rows[1]!];
    await conflict(lost, /검토 mapping/);
    expectNoCopiedAttribute(screen.getByRole('article'), 'mapping-1');
  });

  it.each([
    ['is missing', () => reply({ data: { rows: [rows[1]], total: 1 } })],
    ['is missing from an empty answer', () => reply({ outcome: 'empty' })],
    ['is already decided', () => reply({ data: { rows: [row('a', { reviewState: 'confirmed' }), rows[1]!], total: 2 } })],
  ] as const)('stays withdrawn when its row %s, says so and reads the list again', async (_name, answer) => {
    const card = await conflict(lost);
    const before = listReads;
    recovery = answer();
    fireEvent.click(await reload(card));
    expect(await screen.findByText('이 제안은 이미 처리됐거나 사라졌습니다.', {}, slow)).toBeTruthy();
    expect(card.queryByText('로봇 이동')).toBeNull();
    await waitFor(() => expect(listReads).toBeGreaterThan(before), slow);
  });

  it('moves focus from the control that went to the way on, or to the section heading without one', async () => {
    const card = await mount('검토 a');
    fireEvent.click(card.getByRole('button', { name: '거절' }));
    fireEvent.change(card.getByLabelText(/거절 사유/), { target: { value: '조건 다름' } });
    fireEvent.click(card.getByRole('button', { name: '거절하기' }));
    const button = await reload(card);
    await waitFor(() => expect(conceptReads).toBe(2), slow);
    button.focus();
    recovery = lost;
    fireEvent.click(button);
    await card.findByText('데이터를 불러오지 못했습니다', {}, slow);
    expect(document.activeElement).toBe(await reload(card));
    recovery = reply({ outcome: 'forbidden' });
    fireEvent.click(await reload(card));
    await card.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: '개념 매핑 검토' })), slow);
  });

  it.each([['with Retry', passing, '다시 시도'], ['without recovery', unknownFailure, '최신 불러오기']] as const)('keeps the content on an error that may pass (%s)', async (_name, response, control) => {
    const card = await conflict(response);
    expect(card.getByText('로봇 이동')).toBeTruthy();
    expect(card.getAllByRole('button', { name: /다시 시도|최신 불러오기/ }).map(button => button.textContent)).toEqual([control]);
    expect(typed(card)).toBe('조건 다름');
  });
});

it('withdraws a computed pair when the read before its proposal is lost, and offers it again after a readable answer', async () => {
  rows = [];
  suggestions = [suggestion];
  planning = lost;
  const card = await mount(/검토 ROBOT\/MOVE/);
  const confirm = card.getByRole('button', { name: '같은 개념으로 확정' });
  confirm.focus();
  fireEvent.click(confirm);
  await card.findByText('데이터를 불러오지 못했습니다', {}, slow);
  expect(document.activeElement).toBe(await reload(card));
  expect(card.queryByText('로봇 이송')).toBeNull();
  expect(screen.getByRole('article').getAttribute('aria-label')).toBe('검토');
  expectNoCopiedAttribute(screen.getByRole('article'));
  planning = null;
  fireEvent.click(await reload(card));
  // The section asks for its suggestions again, so the card may be a new one.
  expect(await screen.findByRole('button', { name: '같은 개념으로 확정' }, slow)).toBeTruthy();
  expect(screen.getByText('로봇 이송')).toBeTruthy();
});

const LOST = [
  ['forbidden', reply({ outcome: 'forbidden' })],
  ['too_large', reply({ outcome: 'too_large' })],
  ['error that will not pass', lost],
  ['timeout that will not pass', reply({ outcome: 'timeout', recovery: { retryable: false } })],
] as const;

describe('the read right after a saved proposal', () => {
  const STALE = '제안은 저장됐습니다. 최신 불러오기로 검토 목록을 확인하세요.';
  async function propose(answer: ApiResponse<never>) {
    rows = [];
    suggestions = [suggestion];
    savedPair = [row('saved-a', { conceptId: 'saved' }), row('saved-b', { conceptId: 'saved', modelId: other, modelName: 'B-10' })];
    recovery = answer;
    const card = await mount(/검토 ROBOT\/MOVE/);
    fireEvent.click(card.getByRole('button', { name: '같은 개념으로 확정' }));
    expect(await card.findByText(STALE, {}, slow)).toBeTruthy();
    return card;
  }

  it.each(LOST)('withdraws the copied pair on a %s, says the proposal is saved and can be read again', async (_name, answer) => {
    const card = await propose(answer);
    expect(card.queryByText('로봇 이송')).toBeNull();
    expect(card.queryByRole('button', { name: '같은 개념으로 확정' })).toBeNull();
    // The name of a withdrawn card carries nothing copied either.
    expect(screen.getByRole('article').getAttribute('aria-label')).toBe('검토');
    expectNoCopiedAttribute(screen.getByRole('article'), 'saved-a', 'saved-b');

    // Lost once more: the way on stays.
    fireEvent.click(await reload(card));
    await waitFor(() => expect(conceptReads).toBe(2), slow);
    const again = await reload(card);
    expect(card.getByText(STALE)).toBeTruthy();

    recovery = null;
    fireEvent.click(again);
    expect(await card.findByText('로봇 이송', {}, slow)).toBeTruthy();
    expect(screen.getByRole('article', { name: '검토 ROBOT/MOVE · B-10 · ROBOT/MOVE' })).toBeTruthy();
    expect(card.queryByText(STALE)).toBeNull();
    fireEvent.click(card.getByRole('button', { name: '같은 개념으로 확정' }));
    await waitFor(() => expect(writes).toEqual(['logKnowledge.conceptPropose', 'logKnowledge.conceptConfirm', 'logKnowledge.conceptConfirm']), slow);
  });

  it.each([
    ['one is missing', () => [savedPair![0]!], '검토 대상을 찾을 수 없습니다. 목록을 다시 확인하세요.'],
    ['one is already decided', () => [savedPair![0]!, { ...savedPair![1]!, reviewState: 'rejected' as const }], '이 제안은 이미 처리됐거나 사라졌습니다.'],
  ] as const)('stays withdrawn when of the pair %s, says so and reads the list again', async (_name, pair, said) => {
    const card = await propose(lost);
    const before = listReads;
    recovery = reply({ data: { rows: pair(), total: pair().length } });
    // The saved pair is no suggestion any more.
    suggestions = [];
    fireEvent.click(await reload(card));
    expect(await screen.findByText(said, {}, slow)).toBeTruthy();
    expect(screen.queryByText('로봇 이송')).toBeNull();
    await waitFor(() => expect(listReads).toBeGreaterThan(before), slow);
    await waitFor(() => expect(screen.queryByRole('article')).toBeNull(), slow);
    expect(screen.queryByText('로봇 이송')).toBeNull();
    expect(screen.getByText(said)).toBeTruthy();
  });

  it.each([['with Retry', passing], ['without recovery', unknownFailure]] as const)('keeps the pair on an error that may pass (%s)', async (_name, answer) => {
    const card = await propose(answer);
    expect(card.getByText('로봇 이송')).toBeTruthy();
    expect(screen.getByRole('article', { name: '검토 ROBOT/MOVE · B-10 · ROBOT/MOVE' })).toBeTruthy();
    expect(await reload(card)).toBeTruthy();
  });
});

describe('the list the cards come from', () => {
  type Mappings = QueryState<{ rows: ConceptMappingRow[]; total: number }>;
  const listRefetch = vi.fn(), suggestRefetch = vi.fn(), historyRefetch = vi.fn();
  beforeEach(() => { listRefetch.mockClear(); suggestRefetch.mockClear(); historyRefetch.mockClear(); });
  const query = (response: ApiResponse<never> | null, refetch: () => void = () => {}) => ({ response, status: response ? 'done' : 'loading', missing: [], completedAt: null, refetch }) as unknown as Mappings;
  const readable = () => reply({ data: { rows, total: rows.length } });
  /** The section alone, so that each answer of the list is given by hand. `write` is what every write answers. */
  function section(write = 'forbidden', past = reply({ outcome: 'empty' })) {
    window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&scopeId=MEM&tab=concept`);
    const sessionOf = (id: string) => testSession(['platform:view', 'knowledge:spec-publish', 'knowledge:item-publish'], { user: { id } }), history = [query(past, historyRefetch), query(reply({ outcome: 'empty' }))];
    let session = sessionOf('person-1');
    const listeners = new Set<() => void>();
    const adapter = testAdapter({
      session: () => session,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      menuQuery: async req => {
        if (req.endpoint !== 'logKnowledge.conceptMappings') return reply({ outcome: 'empty' });
        conceptReads++;
        return recovery ?? readable();
      },
      menuAction: async req => { writes.push(req.action); return { outcome: write, data: null, version: null, fieldErrors: [] } as unknown as ActionResponse<never>; },
    });
    const tree = (response: ApiResponse<never> | null, model: string, suggest: ApiResponse<never> | null) => treeWith({ registry, slot: true, adapter, ui: <ConceptReview modelId={model} current={null} mappings={query(response, listRefetch)}
      suggestions={query(suggest, suggestRefetch) as never} reload={() => {}} historyQueries={history} page={0} onPage={() => {}} historyPage={0} onHistoryPage={() => {}} /> });
    const suggested = () => reply(suggestions.length ? { data: { rows: suggestions, total: suggestions.length } } : { outcome: 'empty' });
    const view = render(tree(readable(), modelId, suggested()));
    const show = (response: ApiResponse<never> | null, model = modelId) => view.rerender(tree(response, model, suggested()));
    return Object.assign(show, {
      suggest: (answer?: ApiResponse<never> | null) => view.rerender(tree(readable(), modelId, answer === undefined ? suggested() : answer)),
      person: (id: string) => act(() => { session = sessionOf(id); for (const listener of listeners) listener(); }),
    });
  }
  const cardOf = () => screen.findByRole('article', { name: '검토 a' }, slow);
  const gone = () => { expect(screen.queryByRole('article')).toBeNull(); expect(screen.queryByText('로봇 이동')).toBeNull(); };

  it.each(LOST)('withdraws the earlier cards on a %s until an answer can be read, and returns the reason of a refused rejection', async (_name, answer) => {
    const show = section();
    const card = within(await cardOf());
    fireEvent.click(card.getByRole('button', { name: '거절' }));
    fireEvent.change(card.getByLabelText(/거절 사유/), { target: { value: '조건 다름' } });
    fireEvent.click(card.getByRole('button', { name: '거절하기' }));
    await screen.findByText('명세 관리 권한을 관리자에게 요청하세요.', {}, slow);
    show(answer); gone();
    show(null); gone();
    show(passing); gone();
    show(readable());
    expect((within(await cardOf()).getByLabelText(/거절 사유/) as HTMLTextAreaElement).value).toBe('조건 다름');
  });

  it.each([['error', passing], ['error without recovery', unknownFailure], ['timeout', reply({ outcome: 'timeout', recovery: { retryable: true } })]] as const)('keeps the earlier cards on a %s that may pass', async (_name, answer) => {
    const show = section();
    const card = await cardOf();
    show(null);
    show(answer);
    expect(await cardOf()).toBe(card);
  });

  const RELOAD = '최신 불러오기';
  const FINAL = [['error without recovery', unknownFailure], ['error that will not pass', lost], ['timeout without recovery', reply({ outcome: 'timeout' })]] as const;
  it.each(FINAL)('reads the list again on «최신 불러오기» after a %s, and the draft can go on', async (_name, answer) => {
    const show = section();
    type(await cardOf());
    show(answer);
    fireEvent.click(await screen.findByRole('button', { name: RELOAD }));
    expect(listRefetch).toHaveBeenCalledTimes(1);
    show(readable());
    const back = await cardOf();
    expect(reasonIn(back)?.value).toBe('조건 다름');
    expect(screen.queryByRole('button', { name: RELOAD })).toBeNull();
  });
  it.each(FINAL)('reads the members of a concept again after a %s', async (_name, answer) => {
    recovery = answer;
    rows = [rows[0]!];
    section();
    const button = await screen.findByRole('button', { name: RELOAD }, slow);
    expect(screen.queryByRole('article')).toBeNull();
    recovery = null;
    const before = conceptReads;
    fireEvent.click(button);
    expect(await cardOf()).toBeTruthy();
    expect(conceptReads).toBe(before + 1);
    expect(listRefetch).not.toHaveBeenCalled();
  });
  it('moves focus in a card whose members can no longer be read to their own way on, which carries no copied id or key', async () => {
    rows = [row('mapping-1'), rows[1]!];
    section('conflict', unknownFailure);
    const card = await screen.findByRole('article', { name: /검토 mapping/ }, slow);
    type(card);
    const button = within(card).getByRole('button', { name: '거절하기' });
    button.focus();
    recovery = lost;
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('article')).toBeNull(), slow);
    const place = document.querySelector('[data-review-card]')!;
    await waitFor(() => expect(document.activeElement).toBe(within(place as HTMLElement).getByRole('button', { name: RELOAD })), slow);
    expectNoCopiedAttribute(place, 'mapping-1');
  });
  it('reads suggestions and history again the same way', async () => {
    const show = section('forbidden', unknownFailure);
    await cardOf();
    fireEvent.click(screen.getByRole('button', { name: RELOAD }));
    expect(historyRefetch).toHaveBeenCalledTimes(1);
    show.suggest(unknownFailure);
    fireEvent.click(screen.getAllByRole('button', { name: RELOAD })[0]!);
    expect(suggestRefetch).toHaveBeenCalledTimes(1);
  });
  it.each([['forbidden', reply({ outcome: 'forbidden' })], ['too_large', reply({ outcome: 'too_large' })], ['error with Retry', passing]] as const)('offers no second way on after %s', async (_name, answer) => {
    const show = section();
    await cardOf();
    show(answer);
    expect(screen.queryByRole('button', { name: RELOAD })).toBeNull();
  });

  it.each([['«최신 불러오기»', lost, () => screen.getByRole('button', { name: RELOAD })], ['the section heading', reply({ outcome: 'forbidden' }), () => screen.getByRole('heading', { name: '개념 매핑 검토' })]] as const)('moves focus in a card that leaves with the list to %s', async (_name, answer, target) => {
    const show = section();
    within(await cardOf()).getByRole('button', { name: '거절' }).focus();
    show(answer);
    expect(document.activeElement).toBe(target());
  });

  it('moves focus in a suggestion card that leaves with the suggestions to their own «최신 불러오기»', async () => {
    rows = []; suggestions = [suggestion];
    const show = section();
    within(await screen.findByRole('article', { name: /검토 ROBOT/ }, slow)).getByRole('button', { name: '거절' }).focus();
    show.suggest(lost);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: RELOAD }));
  });

  const REASON = /거절 사유/;
  const reasonIn = (card: HTMLElement) => within(card).queryByLabelText(REASON) as HTMLTextAreaElement | null;
  function type(card: HTMLElement, text = '조건 다름') {
    fireEvent.click(within(card).getByRole('button', { name: '거절' }));
    fireEvent.change(reasonIn(card)!, { target: { value: text } });
  }
  const send = (card: HTMLElement) => fireEvent.click(within(card).getByRole('button', { name: '거절하기' }));
  const noForm = () => { expect(screen.queryByLabelText(REASON)).toBeNull(); expect(screen.queryByRole('button', { name: '거절하기' })).toBeNull(); };
  const STAGES = [
    ['was never sent', 'forbidden', null],
    ['met a conflict', 'conflict', '다른 사람이 먼저 바꿨습니다. 입력은 유지됩니다.'],
    ['was refused', 'forbidden', '명세 관리 권한을 관리자에게 요청하세요.'],
  ] as const;
  const CASES = LOST.flatMap(([name, answer]) => STAGES.map(([stage, write, said]) => [name, stage, answer, write, said] as const));

  describe.each(['stored', 'suggestion'] as const)('a typed rejection reason on a %s card', kind => {
    const card = () => screen.findByRole('article', { name: kind === 'stored' ? '검토 a' : /검토 ROBOT/ }, slow);
    function open(write?: string) {
      if (kind === 'suggestion') { rows = []; suggestions = [suggestion]; }
      const show = section(write);
      return { show, lose: (answer: ApiResponse<never> | null) => kind === 'stored' ? show(answer) : show.suggest(answer), read: () => kind === 'stored' ? show(readable()) : show.suggest() };
    }

    it.each(CASES)('comes back after a %s when the write %s', async (_name, _stage, answer, write, said) => {
      const { lose, read } = open(write);
      const first = await card();
      type(first);
      if (said) { send(first); await screen.findByText(said, {}, slow); }
      for (const next of [answer, null, passing]) { lose(next); gone(); noForm(); }
      read();
      const back = await card();
      expect(reasonIn(back)?.value).toBe('조건 다름');
      expect((within(back).getByRole('button', { name: '거절하기' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('is dropped on cancel', async () => {
      const { lose, read } = open();
      const first = await card();
      type(first);
      fireEvent.click(within(first).getByRole('button', { name: '취소' }));
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
      lose(lost); read();
      const back = await card();
      noForm();
      fireEvent.click(within(back).getByRole('button', { name: '거절' }));
      expect(reasonIn(back)?.value).toBe('');
    });
  });

  it.each([['reject', '거절하기', '제안을 거절했습니다.'], ['confirm', '같은 개념으로 확정', '제안을 확정했습니다.']] as const)('drops the typed reason after a completed %s', async (_name, button, said) => {
    const show = section('ok');
    const card = await cardOf();
    type(card);
    fireEvent.click(within(card).getByRole('button', { name: button }));
    await screen.findByText(said, {}, slow);
    show(lost); show(readable());
    await cardOf();
    noForm();
  });

  it('gives another person and another model nothing of a typed reason, and its own person the text again', async () => {
    const show = section();
    type(await cardOf());
    show.person('person-2');
    await cardOf();
    noForm();
    show.person('person-1');
    expect(reasonIn(await cardOf())?.value).toBe('조건 다름');
    const own = rows;
    rows = [row('a', { modelId: other, modelName: 'B-10' })];
    show(readable(), other);
    await cardOf();
    noForm();
    rows = own;
    show(readable());
    expect(reasonIn(await cardOf())?.value).toBe('조건 다름');
  });

  it('keeps the same field focused while the person types', async () => {
    section();
    const card = await cardOf();
    type(card, '조');
    const field = reasonIn(card)!;
    field.focus();
    fireEvent.compositionStart(field);
    for (const value of ['조ㄱ', '조거', '조건']) fireEvent.change(field, { target: { value } });
    expect(reasonIn(card)).toBe(field);
    expect(field.value).toBe('조건');
    expect(document.activeElement).toBe(field);
  });
});
