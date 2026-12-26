import { useState, type ComponentProps } from 'react';
import { ProjectScreen as MountedProjectScreen } from '../ProjectScreen';
import { RoundFrame as MountedRoundFrame } from '../RoundScreen';
import type { Params, Presentation, Project, ProtectedDrawerParts, ProtectedLifecycleApi, ProtectedPresentation, ReadState, ScreenProps, TableParts } from '../contracts';
import type { ProtectedRead } from '../readAdmission';

/** The one fake `ui.table` for these tests: renders every `TableParts` slot, so a new slot is added here once (#2365). */
export function Table<T extends { id: string }>(p: TableParts<T>) {
  // A fragment, so the table's parent stays the screen's own wrapper; the frame element carries the controls and the read identity.
  return <>
    <div data-testid="table-frame" data-filter-key={p.filterKey}><div data-testid="controls">{p.pageControls}</div></div>
    {p.summary}
    <table aria-label={p.title}>
      <thead><tr>{p.columns.map(c => <th key={c.id}>{c.header}</th>)}</tr></thead>
      <tbody>{p.rows.map(r => <tr key={r.id}>{p.columns.map(c => <td key={c.id}>{c.cell(r)}</td>)}{p.rowAction && <td>{p.rowAction(r)}</td>}</tr>)}</tbody>
    </table>
    {p.rows.length === 0 ? <>{p.emptyText ? <p>{p.emptyText}</p> : null}{p.emptyAction}</> : null}
    {p.pagination}
  </>;
}

/** The shared fake `Presentation`; a test overrides only the parts it checks, and `undefined` removes an optional part. */
export function fakeUi(overrides: { [K in keyof Presentation]?: Presentation[K] | undefined } = {}): Presentation {
  const defaults: Presentation = {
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
  };
  const ui: Record<string, unknown> = { ...defaults, ...overrides };
  for (const key of Object.keys(ui)) if (ui[key] === undefined) delete ui[key];
  return ui as Presentation;
}

export function fixtureRead<T>(read: Omit<ReadState<T>, 'retry'> & { retry?: () => void }, key: string, enabled = true): ReadState<T> {
  const retry = read.retry ?? (() => undefined);
  if (read.protection) return { ...read, retry };
  const outcome: ProtectedRead['outcome'] = read.denied ? 'lost'
    : read.status === 'loading' || read.refreshing ? 'pending'
      : read.status === 'error' ? 'blocked'
        : read.data === null ? 'empty' : 'answered';
  return { ...read, retry, protection: { key, gateClosed: !enabled, refreshEpoch: 0, outcome } };
}

type RegionParts = Parameters<ProtectedPresentation['region']>[0];
function FixtureRegion(parts: RegionParts) {
  const [answer, setAnswer] = useState(parts.reading ? null : parts.children);
  if (!parts.reading && answer !== parts.children) setAnswer(parts.children);
  return <>
    {parts.reading ? <p role="status">불러오는 중…</p> : null}
    <div hidden={parts.reading}>{parts.reading ? answer : parts.children}</div>
  </>;
}
const protectedRegion: Pick<ProtectedPresentation, 'region'> = {
  region: parts => parts.terminal ? parts.children : <FixtureRegion key={parts.identity} {...parts} />,
};

export function protectedFixtures(props: ScreenProps) {
  const api: ProtectedLifecycleApi = {
    ...props.api,
    useRead<T>(name: string, params: Params, enabled = true, readKey?: string, refreshIds?: readonly string[]) {
      const read = refreshIds
        ? props.api.useRead<T>(name, params, enabled, readKey, refreshIds)
        : readKey === undefined
        ? props.api.useRead<T>(name, params, enabled)
        : props.api.useRead<T>(name, params, enabled, readKey);
      return fixtureRead(read, JSON.stringify([name, params, readKey]), enabled);
    },
    useSharedRead: props.api.useSharedRead ?? props.api.useRead,
  };
  const detailDrawer = ({ subject, fallbackTitle, ...parts }: ProtectedDrawerParts) =>
    props.ui.drawer({ ...parts, subject, fallbackTitle, title: subject.isHeld ? parts.title : fallbackTitle });
  return { ...props, api, detailDrawer, protectedRegion };
}

export function ProjectScreen(props: Omit<ComponentProps<typeof MountedProjectScreen>, 'api' | 'protectedRegion'> & ScreenProps) {
  return <MountedProjectScreen {...props} {...protectedFixtures(props)} />;
}

type RoundFixtures = Omit<ComponentProps<typeof MountedRoundFrame>, 'api' | 'protectedRegion'> & ScreenProps;
export function RoundFrame(props: RoundFixtures) {
  return <MountedRoundFrame {...props} {...protectedFixtures(props)} projectQuery={fixtureRead(props.projectQuery, props.projectId)} />;
}

export function RoundScreen({ project, ...props }: ScreenProps & { roundId: string; project: Project }) {
  return <RoundFrame {...props} projectId={project.id} projectQuery={{ status: 'done', data: project, retry: () => undefined }} />;
}
