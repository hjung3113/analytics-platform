import { lifecycleIds } from '../../lifecycleApi';
/**
 * Test host for the VF item detail tests moved from `@ap/feature-screens` (#3809). The Round screen renders as before with a
 * fake `api` and fake presentation; only `vfItemDetail` is the menu's real `VfItemDetail` inside the platform frame, so the
 * moved assertions run against the detail as it ships.
 */
import '@testing-library/jest-dom/vitest';
import { DetailRegions } from '@ap/components';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { act, render, within } from '@testing-library/react';
import { Cpu } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { vi } from 'vitest';
import { MenuQueryHost, ProjectScreen as MountedProjectScreen, type Presentation, type ProtectedLifecycleApi, type Project, type ReadState, type RoundDetail, type ScreenProps, type TableParts, type WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { manifests } from '../../../index';
import { ProtectedVfItemDetail } from '../VfItemDetail';
import { VfIssueDraftScope, type VfIssueRights } from '../VfIssueLink';

const ACTOR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const time = { list: (at: string) => at, summary: (at: string) => at, feed: (at: string) => ({ text: at }) };

/** The one fake `ui.table` of the moved tests (a copy of the screen package's test table). */
export function Table<T extends { id: string }>(p: TableParts<T>) {
  return <>
    <div data-testid="table-frame" data-filter-key={p.filterKey}><div data-testid="controls">{p.pageControls}</div></div>
    {p.summary}
    <table aria-label={p.title}>
      <thead><tr>{p.columns.map(c => <th key={c.id}>{c.header}</th>)}</tr></thead>
      <tbody>{p.rows.map(r => <tr key={r.id}>{p.columns.map(c => <td key={c.id}>{c.cell(r)}</td>)}{p.rowAction && <td>{p.rowAction(r)}</td>}</tr>)}</tbody>
    </table>
    {p.rows.length === 0 ? p.emptyAction : null}
    {p.pagination}
  </>;
}

/**
 * The fake presentation of the moved tests with the real VF item detail. `api` is the screen's own fake, so the detail reads
 * and writes through the same answers the test scripts. `issueRights` defaults to none, as in the moved tests' sessions.
 */
export function vfUi(api: () => ScreenProps['api'], issueRights: VfIssueRights = { create: false, link: false }, overrides: Partial<Presentation> = {}): Presentation {
  return {
    page: p => <>
      {p.primaryAction ? <button type="button" onClick={p.primaryAction.onSelect}>{p.primaryAction.label}</button> : null}
      {p.secondaryActions?.map(a => <button type="button" key={a.label} disabled={a.allowed === false} onClick={a.onSelect}>{a.label}</button>)}
      {p.children}
    </>,
    table: Table,
    drawer: p => <section role="dialog" aria-label={String(p.title)}>{p.subtitle}{p.body}<button type="button" onClick={p.requestClose}>상세 닫기</button></section>,
    timeline: () => null,
    trust: () => null,
    sourceView: () => <p>합성 원본</p>,
    vfItemDetail: parts => {
      const source = api();
      return <VfIssueDraftScope key={parts.itemId} api={source}><ProtectedVfItemDetail {...parts} nested issueRights={issueRights} api={{
        ...source,
        useSharedRead: source.useRead,
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true, readKey?: string) => {
          const value = source.useRead<T>(name, params, enabled, readKey);
          const outcome = value.denied ? 'lost' : value.status === 'loading' ? 'pending'
            : value.status === 'error' ? 'blocked' : value.data === null ? 'empty' : 'answered';
          return { ...value, protection: { key: JSON.stringify(params), refreshEpoch: 0, gateClosed: !enabled, outcome } };
        },
      }} /></VfIssueDraftScope>;
    },
    ...overrides,
  };
}

function DetailHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

const registry = createRegistry({
  permissions: [],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});

/** jsdom gaps the platform frame meets (the screen package's test setup stubs the same ones). */
let preferences = memoryStorage();
/** The stubbed browser storage of the current test: a moved test counts its keys to prove drafts are never stored. */
export const vfStorage = () => preferences;

export function installVfDom(lang: 'ko' | 'en' = 'ko') {
  preferences = memoryStorage();
  preferences.setItem('platform:lang', lang);
  // The platform records the viewer's recent pages on mount; seeded, so a test counting stored keys sees only the screen's.
  preferences.setItem(`platform:recent:${ACTOR}`, '[]');
  vi.stubGlobal('localStorage', preferences);
  vi.stubGlobal('sessionStorage', memoryStorage());
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  }
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
}

let switchLanguage: ((lang: 'ko' | 'en') => void) | undefined;
/** Switches the Kernel language, which the screen host follows as `LifecyclePage` passes it. */
export function setVfLanguage(lang: 'ko' | 'en') {
  act(() => switchLanguage?.(lang));
}

/** The screen host in the Kernel's language, as `LifecyclePage` mounts it. */
function ScreenHost({ children }: { children: ReactNode }) {
  const { lang, setLang } = useI18n();
  switchLanguage = setLang;
  return <MenuQueryHost time={time} lang={lang} ids={lifecycleIds}>{children}</MenuQueryHost>;
}

/** The platform around the Round screen: Kernel (language from `installVfDom`), detail slot and the screen host. */
export function VfProviders({ children }: { children: ReactNode }) {
  const [adapter] = useState(() => {
    const session = testSession(['platform:view'], { user: { id: ACTOR } });
    return testAdapter({ session: () => session });
  });
  return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>
    <ScreenHost>{children}</ScreenHost>
    <DetailHost />
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider>;
}

/** The VF item detail: the one detail drawer in the platform's detail slot (fake drawers render in place). */
export function vfDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('aside [role="dialog"]');
}
export const drawer = () => {
  const dialog = vfDialog();
  if (!dialog) throw new Error('The VF item detail is not open');
  return within(dialog);
};

type Answer = { status: 'done' | 'error' | 'loading'; data: unknown; denied?: boolean; code?: string };
type Run = (input: Record<string, unknown>, options?: { expectedVersion?: string }) => Promise<WriteResult>;
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export function ProjectScreen(props: ScreenProps & { projectId: string; roundId: string }) {
  const api: ProtectedLifecycleApi = {
    ...props.api,
    useRead<T>(name: string, params: Record<string, unknown>, enabled = true, readKey?: string, refreshIds?: readonly string[]) {
      const read = props.api.useRead<T>(name, params, enabled, readKey, refreshIds);
      if (read.protection) return read;
      return { ...read, protection: { key: JSON.stringify([name, params, readKey]), refreshEpoch: 0, gateClosed: !enabled,
        outcome: read.denied ? 'lost' : read.status === 'loading' ? 'pending' : read.status === 'error' ? 'blocked' : read.data === null ? 'empty' : 'answered' } };
    },
    useSharedRead: props.api.useSharedRead ?? props.api.useRead,
  };
  return <MountedProjectScreen {...props} api={api} protectedRegion={{ region: parts => <DetailRegions {...parts} /> }} />;
}

const AT = '2026-12-01T00:20:00Z';
/** One open Round of one project with one succeeded attempt: the fixture of the detail tests written for #3809. */
export const vfFixture = {
  id: ID, at: AT,
  project: { id: ID, model: { code: 'SYN-300' } } as Project,
  round: {
    id: ID, projectId: ID, seq: 3, status: 'open', gateDecisions: [], sampleSet: { files: [] },
    gateAvailability: { projectVersion: '1', targetStage: null, reasons: [], basis: null, decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] } } },
  } as unknown as RoundDetail,
  request: { id: ID, roundId: ID, projectId: ID, attempts: [{ id: ID, attemptNo: 1, outcome: 'succeeded', counts: {}, manifestMatches: true }] },
};
export const ok = (data: Record<string, unknown> | null = {}): WriteResult => ({ outcome: 'ok', data, version: null, fieldErrors: [] });

/**
 * The Round with one VF item open, read through a fake `api` (`vfReviewItems` answers from `review`, the other reads from
 * `reads`) and writes through `actions`. Returns the read and write mocks and the page state the screen wrote.
 */
export function mountVfRound({ review, reads = {}, live = {}, actions = {}, issueRights, ui: overrides = {}, itemId = 'VF-002' }: {
  review(params: Record<string, unknown>): Answer; reads?: Record<string, unknown>;
  /**
   * Reads answered once per read instance, as the Round's protected reads are: a remount reads again, a re-render does not. A create or
   * link invalidates `vfReviewItems` on every answer except `invalid` and `error`, as the Kernel does, so a read that follows it
   * (`refreshIds`) is answered again.
   */
  live?: Record<string, () => unknown>;
  actions?: Record<string, Run>;
  issueRights?: VfIssueRights; ui?: Partial<Presentation>; itemId?: string;
}) {
  const vfRead = vi.fn(review);
  const runs = new Map<string, ReturnType<typeof vi.fn<Run>>>();
  const runOf = (name: string) => {
    let run = runs.get(name);
    if (!run) { run = vi.fn<Run>(actions[name] ?? (async () => ok())); runs.set(name, run); }
    return run;
  };
  const writes: Record<string, string | undefined>[] = [];
  let state: Record<string, string> = { request: ID, attempt: ID, vfItem: itemId };
  let currentApi: ScreenProps['api'] | undefined;
  const ui = vfUi(() => { if (!currentApi) throw new Error('api before render'); return currentApi; }, issueRights, overrides);
  const values: Record<string, unknown> = {
    projectDetail: vfFixture.project, roundDetail: vfFixture.round, requests: { rows: [vfFixture.request], total: 1 },
    requestDetail: vfFixture.request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: [] }, ...reads,
  };
  function Host() {
    const [page, setPage] = useState(state);
    state = page;
    const [reviewEpoch, setReviewEpoch] = useState(0);
    const props: ScreenProps = {
      ui, state: page, actorId: ID, sessionGeneration: 'gen-3809', workspaceId: 'ws-1', canProject: false, canRound: false, canGate: false, setSelection: vi.fn(),
      // The host calls a write's `onWritten` once it lands (`ScreenProps.setState`).
      setState: (patch, options) => { writes.push(patch); setPage(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))); options?.onWritten?.(); },
      api: {
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true, readKey?: string, refreshIds?: readonly string[]): ReadState<T> => {
          // Hook order is fixed per call site, so the cache is per read instance; only `live` reads use it.
          const [instance, setInstance] = useState<{ key: string; data: unknown } | null>(null);
          if (!enabled) {
            if (instance) setInstance(null);
            return { status: 'loading', data: null, retry: vi.fn() };
          }
          const answerOnce = live[name];
          if (answerOnce) {
            const key = JSON.stringify([name, params, readKey, refreshIds?.includes('logLifecycle.vfReviewItems') ? reviewEpoch : 0]);
            const current = instance?.key === key ? instance : { key, data: answerOnce() };
            if (current !== instance) setInstance(current);
            return { status: 'done', data: current.data as T | null, retry: vi.fn() };
          }
          const answer: Answer = name === 'vfReviewItems' ? vfRead(params) : { status: 'done', data: values[name] ?? null };
          return { ...answer, data: answer.data as T | null, retry: vi.fn() };
        },
        useAction: (name: string) => ({
          pending: false,
          run: name !== 'vfItemCreateIssue' && name !== 'vfItemLinkIssue' ? runOf(name) : async (...input: Parameters<Run>) => {
            const result = await runOf(name)(...input);
            if (result.outcome !== 'invalid' && result.outcome !== 'error') setReviewEpoch(old => old + 1);
            return result;
          },
        }),
      },
    };
    currentApi = props.api;
    return <ProjectScreen {...props} roundId={vfFixture.round.id} projectId={vfFixture.project.id} />;
  }
  const rendered = render(<Host />, { wrapper: VfProviders });
  return { ...rendered, vfRead, run: runOf, writes, state: () => state };
}
