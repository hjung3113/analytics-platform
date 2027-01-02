// The life of a post-confirm answer as a model: each command runs only where the model's state allows it, presses the real controls, and
// is followed by a check of the whole screen, the uploads and the requests (#5010).
import { fireEvent, screen, waitFor } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importActual) => ({
  ...(await importActual<typeof import('@ap/ui')>()),
  RichEditor: (await import('./textarea-editor')).TextareaEditor,
}));

import { REPORTER_STATUS_LABELS } from '../../../../../lib/copy/reporter-status-labels';
import { VOC_TRIAGE_PUBLIC_UPDATE_COPY } from '../../../../../lib/copy/voc';
import { VOC_TRIAGE_GATE_ERROR_TITLES } from '../../../../../lib/copy/voc-views';
import { type Access, ACTOR_1, ACTOR_2, type Address, type Drafts, MS_A, MS_B, mountDrafts, VOCS_A } from './drafts-harness';

const STATUS = REPORTER_STATUS_LABELS;
type Status = 'received' | 'reviewing' | 'progress';

interface Draft {
  vocId: string;
  text: string;
  /** The send without an answer. `edited`: the draft changed since, so a success does not clear it. */
  sent: { files: string[]; edited: boolean; request: number } | null;
  status: Status;
  files: string[];
  running: number[];
}
/** What the screen knows from one permission read: the Systems of its last answer, and how the newest attempt stands. */
interface Read {
  systems: string | null;
  attempt: 'answered' | 'refused' | 'failed' | 'held';
  failedBefore: boolean;
  refusedBefore?: boolean;
  /** A publish was refused since the last answer: it arms nothing, and the next reader asks again. */
  invalidated?: boolean;
}
interface Model {
  address: Address;
  a: Access;
  b: Access;
  /** The point check of A, that of B, and the scope of both. */
  reads: Record<'a' | 'b' | 'scope', Read>;
  queue: 'allow' | 'refuse';
  actor: string;
  /** VOCs of A that are not confirmed yet. */
  left: number;
  draft: Draft | null;
  publishes: number;
  /** Uploads and publishes whose draft has gone and that are not answered yet. */
  orphanUploads: number[];
  orphanPublishes: number[];
  /** A confirmation the server accepted and whose answer is on its way. */
  confirming: boolean;
  /** The addresses whose queue was last refused: the same refusal again is no news. */
  refusedQueues: Set<Address>;
}
interface Real { drafts: Drafts; node: HTMLElement | null }
type Command = fc.AsyncCommand<Model, Real>;

const unread = (): Read => ({ systems: null, attempt: 'held', failedBefore: false });
const newModel = (): Model => ({
  address: 'A', a: 'allow', b: 'allow',
  reads: { a: { systems: 'a', attempt: 'answered', failedBefore: false }, b: unread(), scope: unread() }, queue: 'allow', actor: ACTOR_1, left: VOCS_A.length, draft: null, publishes: 0,
  orphanUploads: [], orphanPublishes: [], confirming: false, refusedQueues: new Set(),
});

/** What the point check of A says: the draft asks no other read, whatever the address is. */
function accessOfA(m: Model): 'allowed' | 'lost' | 'unknown' {
  const read = m.reads.a;
  if (read.attempt === 'refused') return 'lost';
  if (read.systems === null || read.invalidated === true || failed(read)) return 'unknown';
  return read.systems.includes('a') ? 'allowed' : 'lost';
}
/** A failure stands until an answer, also while the next attempt waits. */
const failed = (read: Read): boolean => read.attempt === 'failed' || (read.attempt === 'held' && read.failedBefore);
function gateOpen(m: Model): boolean {
  if (m.address === 'all') return (m.reads.scope.systems ?? '') !== '';
  return (m.address === 'A' ? m.reads.a : m.reads.b).systems?.includes(m.address.toLowerCase()) === true;
}
/** The reads on screen ask again. */
function refresh(m: Model): void {
  for (const key of ['a', 'b', 'scope'] as const) if (watched(m, key)) ask(m, key);
}
const watched = (m: Model, key: keyof Model['reads']): boolean =>
  (key === 'scope' ? 'all' : key.toUpperCase()) === m.address || (key === 'a' && m.draft !== null);
/** The check of A that nobody watches any more is cancelled: what it said before stands. */
function unwatch(m: Model): void {
  const read = m.reads.a;
  if (watched(m, 'a') || read.attempt !== 'held') return;
  m.reads.a = { ...read, attempt: read.failedBefore ? 'failed' : read.systems === null ? 'refused' : 'answered', failedBefore: false };
}
function ask(m: Model, key: keyof Model['reads']): void {
  const read = m.reads[key];
  const modes = key === 'scope' ? [m.a, m.b] : [m[key]];
  const failedBefore = failed(read);
  const refusedBefore = read.attempt === 'refused' || (read.attempt === 'held' && read.refusedBefore === true);
  if (modes.includes('hold')) m.reads[key] = { ...read, attempt: 'held', failedBefore, refusedBefore };
  else if (modes.includes('refuse')) m.reads[key] = { systems: null, attempt: 'refused', failedBefore };
  else if (modes.includes('fail')) m.reads[key] = { ...read, attempt: 'failed', failedBefore };
  else {
    const systems = (['a', 'b'] as const).filter((system) => (key === 'scope' || key === system) && m[system] === 'allow').join('');
    m.reads[key] = { systems, attempt: 'answered', failedBefore };
  }
}
function endDraft(m: Model): void {
  if (m.draft === null) return;
  m.orphanUploads.push(...m.draft.running);
  if (m.draft.sent !== null) m.orphanPublishes.push(m.draft.sent.request);
  m.draft = null;
  unwatch(m);
}
/** The server refused a publish, of whoever sent it: every check on screen asks again, and the answer of A arms nothing until then. */
function refusePublish(m: Model): void {
  m.reads.a.invalidated = true;
  refresh(m);
  if (accessOfA(m) === 'lost') endDraft(m);
}
/**
 * A queue that is newly refused makes every check out of date: those on screen ask again, and the answer of A arms nothing until then. A
 * check that was itself refused has nothing to doubt.
 */
function noteQueue(m: Model): void {
  if (!gateOpen(m)) return;
  if (m.queue === 'allow') { m.refusedQueues.delete(m.address); return; }
  if (m.refusedQueues.has(m.address)) return;
  m.refusedQueues.add(m.address);
  if (m.reads.a.systems !== null) m.reads.a.invalidated = true;
  for (const key of ['a', 'b', 'scope'] as const) if (watched(m, key) && m.reads[key].attempt !== 'refused') ask(m, key);
}
function openDraft(m: Model): void {
  m.draft = {
    vocId: VOCS_A[VOCS_A.length - m.left - 1] ?? '', text: VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill, sent: null, status: 'reviewing',
    files: [], running: [],
  };
}
const canPublish = (m: Model) =>
  m.draft !== null && accessOfA(m) === 'allowed' && m.draft.running.length === 0 && m.draft.sent === null;
function edit(m: Model): void {
  if (m.draft === null) return;
  if (m.draft.sent !== null) m.draft.sent.edited = true;
}

/** The screen, the uploads and the requests, after every command. */
async function verify(m: Model, { drafts, node }: Real): Promise<void> {
  const { draft } = m;
  if (draft === null) {
    await waitFor(() => expect(drafts.editor()).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  } else {
    expect(drafts.editor() === node).toBe(true);
    expect(drafts.editor()).toHaveValue(draft.text);
    expect(drafts.statusBox()).toHaveTextContent(STATUS[draft.status]);
    await waitFor(() => expect(drafts.publishButton().disabled).toBe(!canPublish(m)));
    // The reason stands beside Publish while the read that owns the answer has failed, and not while one only waits.
    expect(drafts.recheckButton() !== null && drafts.recheckButton()?.getAttribute('aria-busy') !== 'true')
      .toBe(m.reads.a.attempt === 'failed');
    for (const index of draft.running) expect(drafts.uploads[index]?.signal?.aborted).toBe(false);
  }
  // The queue keeps the answer it has through a refused publish.
  if (m.address === 'A' && gateOpen(m) && m.queue === 'allow') expect(screen.getByRole('tab', { name: /미분류/, hidden: true })).toBeInTheDocument();
  if (m.address === 'A' && m.reads.a.systems === null) expect(screen.queryByRole('tab', { name: /미분류/, hidden: true })).toBeNull();
  if (m.address === 'B' && m.reads.b.systems === null) {
    expect(screen.queryByRole('tab', { name: /미분류/, hidden: true })).toBeNull();
    if (m.reads.b.attempt === 'held' && !m.reads.b.failedBefore && !m.reads.b.refusedBefore) expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
    if (m.reads.b.attempt === 'failed') {
      const dialog = screen.queryByTestId('triage-public-update-dialog');
      expect(screen.getAllByText(VOC_TRIAGE_GATE_ERROR_TITLES.permission).some((title) => !dialog?.contains(title))).toBe(true);
    }
  }
  for (const index of m.orphanUploads) expect(drafts.uploads[index]?.signal?.aborted).toBe(true);
  expect(drafts.publishes).toHaveLength(m.publishes);
}

function command(name: string, check: (m: Model) => boolean, run: (m: Model, r: Real) => Promise<void> | void): Command {
  return {
    check: (m) => check(m),
    async run(m, r) {
      await run(m, r);
      await r.drafts.settle();
      noteQueue(m);
      await verify(m, r);
    },
    toString: () => name,
  };
}

const canConfirm = (m: Model) =>
  m.draft === null && !m.confirming && m.address === 'A' && gateOpen(m) && m.queue === 'allow' && m.left > 1;
const open = command('open', canConfirm, async (m, r) => {
  r.node = await r.drafts.open();
  m.left -= 1;
  openDraft(m);
});

const confirm = command('confirm without an answer', canConfirm, async (m, r) => {
  r.drafts.server.holdConfirms = true;
  await r.drafts.confirm();
  r.drafts.server.holdConfirms = false;
  m.left -= 1;
  m.confirming = true;
});
/** The answer of that confirmation opens its draft, whatever happened to the screen and the access since. */
const confirmed = command('the confirm answer', (m) => m.confirming, async (m, r) => {
  await r.drafts.releaseConfirms();
  m.confirming = false;
  const unasked = !watched(m, 'a') && (m.reads.a.systems === null || m.reads.a.invalidated === true);
  openDraft(m);
  // The failure of a read from before the draft is not its outcome while that read runs again.
  if (unasked) {
    if (m.reads.a.systems === null) m.reads.a = unread();
    ask(m, 'a');
  }
  if (m.reads.a.attempt === 'held' && m.reads.a.systems === null) m.reads.a.failedBefore = false;
  if (accessOfA(m) === 'lost') endDraft(m);
  else r.node = await screen.findByTestId('draft-editor');
});

let revision = 0;
const type = command('type', (m) => m.draft !== null, (m, r) => {
  if (m.draft === null) return;
  m.draft.text = `draft-${(revision += 1)}`;
  edit(m);
  r.drafts.type(m.draft.text);
});

const pick = (status: Status) => command(`pick ${status}`, (m) => m.draft !== null && m.draft.status !== status && m.draft.sent === null,
  async (m, r) => {
    if (m.draft === null) return;
    await r.drafts.pickStatus(STATUS[status]);
    m.draft.status = status;
    edit(m);
  });

const attach = command('attach', (m) => m.draft !== null, async (m, r) => {
  await r.drafts.attach();
  m.draft?.running.push(r.drafts.uploads.length - 1);
  edit(m);
});

const answerUpload = (ok: boolean) => command(`upload ${ok ? 'ends' : 'fails'}`, (m) => (m.draft?.running.length ?? 0) > 0, async (m, r) => {
  const index = m.draft?.running.shift();
  if (m.draft === null || index === undefined) return;
  const id = `10000000-0000-4000-8000-0000000007${String(index).padStart(2, '0')}`;
  r.drafts.notifyError.mockClear();
  await r.drafts.uploads[index]?.answer(ok ? id : null);
  if (ok) m.draft.files.push(id);
  expect(r.drafts.notifyError).toHaveBeenCalledTimes(ok ? 0 : 1);
});

const lateUpload = (ok: boolean) => command(`late upload ${ok ? 'ends' : 'fails'}`, (m) => m.orphanUploads.length > 0, async (m, r) => {
  const index = m.orphanUploads.shift();
  if (index === undefined) return;
  r.drafts.notifyError.mockClear();
  await r.drafts.uploads[index]?.answer(ok ? '10000000-0000-4000-8000-000000000799' : null);
  expect(r.drafts.notifyError).not.toHaveBeenCalled();
});

const press = command('press', canPublish, async (m, r) => {
  const { draft } = m;
  if (draft === null) return;
  await r.drafts.press();
  draft.sent = { files: [...draft.files], edited: false, request: m.publishes };
  m.publishes += 1;
  expect(r.drafts.publishes.at(-1)).toMatchObject({
    vocId: draft.vocId, actor: m.actor, text: draft.text, status: draft.status, attachmentIds: draft.files,
  });
});

const answerPublish = (kind: 'ok' | 'refuse' | 'fail') => command(`publish answers ${kind}`, (m) => (m.draft?.sent ?? null) !== null,
  async (m, r) => {
    const { draft } = m;
    if (draft === null || draft.sent === null) return;
    const { sent } = draft;
    await r.drafts.publishes[sent.request]?.answer(kind);
    draft.sent = null;
    if (kind === 'refuse') {
      // The composer that sent it closes its own draft.
      endDraft(m);
      refusePublish(m);
    } else if (kind === 'ok' && !sent.edited) endDraft(m);
    else if (kind === 'ok') draft.files = draft.files.filter((id) => !sent.files.includes(id));
  });

const latePublish = (kind: 'ok' | 'refuse') => command(`late publish answers ${kind}`, (m) => m.orphanPublishes.length > 0, async (m, r) => {
  const request = m.orphanPublishes.shift();
  if (request === undefined) return;
  await r.drafts.publishes[request]?.answer(kind);
  if (kind === 'refuse') refusePublish(m);
});

/** The oldest waiting check of A answers «approved», as the server would have said when it was asked. Only the newest check may answer. */
const olderApproval = command('the oldest check of A approves', (m) => m.a === 'hold' && m.reads.a.attempt === 'held' && watched(m, 'a'), async (m, r) => {
  const newest = (await r.drafts.releaseOldest(MS_A, 'allow')) === 0;
  if (newest) m.reads.a = { systems: 'a', attempt: 'answered', failedBefore: false };
});

const discard = command('discard', (m) => m.draft !== null, async (m, r) => {
  await r.drafts.discard();
  endDraft(m);
});

const reread = async (m: Model, r: Real) => {
  // What was held is answered with what the server says now; a read that is still held asks nothing new.
  await r.drafts.releaseReads();
  await r.drafts.rereadAccess();
  refresh(m);
  if (accessOfA(m) === 'lost') endDraft(m);
};
const go = (address: Address) => command(`go ${address}`, (m) => m.address !== address, async (m, r) => {
  await r.drafts.go(address);
  m.address = address;
  unwatch(m);
  // An outcome of an earlier visit is not that of the read that runs now.
  if (address === 'B' && m.reads.b.systems === null) m.reads.b = unread();
  await reread(m, r);
});
const setAccess = (system: 'a' | 'b', access: Access) => command(`${system} ${access}`, (m) => m[system] !== access, async (m, r) => {
  m[system] = access;
  r.drafts.server.access[system === 'a' ? MS_A : MS_B] = access;
  await reread(m, r);
});

/** «다시 확인» beside Publish, after the outage of A has ended. */
const recheck = command('check again', (m) => m.draft !== null && m.reads.a.attempt === 'failed', async (m, r) => {
  if (m.a === 'fail') {
    m.a = 'allow';
    r.drafts.server.access[MS_A] = 'allow';
  }
  fireEvent.click(r.drafts.recheckButton() as HTMLButtonElement);
  await r.drafts.settle();
  ask(m, 'a');
  if (accessOfA(m) === 'lost') endDraft(m);
});

const refuseQueue = command('queue refused', (m) => m.queue === 'allow' && gateOpen(m), async (m, r) => {
  m.queue = 'refuse';
  r.drafts.server.queue = 'refuse';
  await r.drafts.rereadQueue();
  expect(screen.queryByRole('tab', { name: /미분류/, hidden: true })).toBeNull();
});
const restoreQueue = command('queue allowed', (m) => m.queue === 'refuse' && gateOpen(m), async (m, r) => {
  m.queue = 'allow';
  r.drafts.server.queue = 'allow';
  await r.drafts.rereadQueue();
});

const changeActor = command('new actor', (m) => !m.confirming, async (m, r) => {
  endDraft(m);
  m.actor = m.actor === ACTOR_1 ? ACTOR_2 : ACTOR_1;
  m.refusedQueues.clear();
  await r.drafts.changeActor(m.actor);
});

async function run(commands: Iterable<Command>): Promise<void> {
  const drafts = mountDrafts();
  try {
    await fc.asyncModelRun(() => ({ model: newModel(), real: { drafts, node: null } }), commands);
  } finally {
    await drafts.dispose();
  }
}

/** A named sequence may not skip a command: one the state does not allow is a mistake in the case. */
async function runAll(commands: Command[]): Promise<void> {
  const ran: string[] = [];
  await run(commands.map((step) => ({
    check: step.check,
    run: async (m: Model, r: Real) => { await step.run(m, r); ran.push(String(step)); },
    toString: () => String(step),
  })));
  expect(ran).toEqual(commands.map(String));
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('the life of a post-confirm answer (#5010)', () => {
  it.each<[string, Command[]]>([
    ['a refused queue', [open, type, pick('progress'), attach, refuseQueue, answerUpload(true), press, answerPublish('ok')]],
    ['a refused queue while its own check waits', [open, type, setAccess('a', 'hold'), refuseQueue, type, setAccess('a', 'allow'), press]],
    ['a refused check of another System', [open, type, attach, setAccess('b', 'refuse'), go('B'), answerUpload(true), press, answerPublish('ok')]],
    ['a failed check of another System', [open, type, setAccess('b', 'fail'), go('B'), press, type, answerPublish('ok'), press]],
    ['a refused check of another System, asked again', [open, go('B'), setAccess('b', 'refuse'), setAccess('b', 'hold')]],
    ['its own refused check', [open, type, attach, go('B'), setAccess('a', 'refuse'), lateUpload(false)]],
    ['a held check of another System during a send', [open, type, press, setAccess('b', 'hold'), go('B'), answerPublish('ok')]],
    ['a held check of another System that fails', [
      open, type, pick('progress'), attach, setAccess('b', 'hold'), go('B'), setAccess('b', 'fail'), type, answerUpload(true), press,
      answerPublish('ok'),
    ]],
    ['a held check of another System that is allowed', [open, type, press, setAccess('b', 'hold'), go('B'), setAccess('b', 'allow'), type, answerPublish('ok'), press]],
    ['its own held check', [open, type, setAccess('a', 'hold'), press, setAccess('a', 'deny'), latePublish('ok')]],
    ['a failed own check, asked again', [open, type, go('B'), setAccess('a', 'fail'), recheck, press, answerPublish('ok')]],
    ['a failed check without a selected System, asked again', [open, type, go('all'), setAccess('a', 'fail'), recheck, press, answerPublish('ok')]],
    ['a scope that narrows', [open, type, go('all'), setAccess('a', 'deny')]],
    ['a failed own check', [open, type, setAccess('a', 'fail'), type, setAccess('a', 'allow'), press]],
    ['a late upload answer', [open, attach, discard, lateUpload(true), open, attach, discard, lateUpload(false)]],
    ['a new actor that publishes', [open, type, press, changeActor, latePublish('ok'), open, type, press, answerPublish('ok')]],
    ['a refused write', [open, type, press, answerPublish('refuse'), open, press]],
    ['a refused write whose check waits', [open, type, press, setAccess('a', 'hold'), answerPublish('refuse'), open, type, setAccess('a', 'allow'), press]],
    ['a refused write whose check fails', [open, type, press, setAccess('a', 'fail'), answerPublish('refuse'), open, type, recheck, press]],
    ['a refused write that no address reads', [open, type, go('all'), press, answerPublish('refuse'), go('A'), open, press]],
    ['a late refusal with another draft open', [
      open, press, discard, open, type, attach, setAccess('a', 'hold'), latePublish('refuse'), answerUpload(true), olderApproval, setAccess('a', 'allow'), press,
    ]],
    ['a confirmation accepted before a refusal', [
      open, press, discard, confirm, setAccess('a', 'hold'), latePublish('refuse'), confirmed, type, olderApproval, setAccess('a', 'allow'), press,
    ]],
    ['a confirmation accepted before a refusal, then a failed check', [
      open, press, discard, confirm, setAccess('a', 'hold'), latePublish('refuse'), confirmed, type, setAccess('a', 'fail'), recheck, press,
    ]],
    ['a refused write of an actor who has left asks again', [open, type, press, changeActor, open, type, latePublish('refuse'), press]],
    ['a failed write', [open, type, press, answerPublish('fail'), press, answerPublish('ok')]],
  ])('%s', (_name, commands) => runAll(commands));

  it('holds over generated command sequences', async () => {
    const actions = [
      open, type, pick('progress'), pick('received'), attach, answerUpload(true), answerUpload(false), lateUpload(true), lateUpload(false),
      press, answerPublish('ok'), answerPublish('refuse'), answerPublish('fail'), latePublish('ok'), latePublish('refuse'), olderApproval, confirm, confirmed, discard, go('A'), go('B'), go('all'),
      setAccess('a', 'allow'), setAccess('a', 'deny'), setAccess('a', 'refuse'), setAccess('a', 'fail'), setAccess('a', 'hold'), recheck,
      setAccess('b', 'allow'), setAccess('b', 'deny'), setAccess('b', 'refuse'), setAccess('b', 'fail'), setAccess('b', 'hold'),
      refuseQueue, restoreQueue, changeActor,
    ];
    await fc.assert(
      fc.asyncProperty(fc.commands([...[open, open, type, attach, press].map((action) => fc.constant(action)), ...actions.map((action) => fc.constant(action))], { maxCommands: 30 }), async (commands) => {
        await run([open, ...commands]);
      }),
      { numRuns: 25, endOnFailure: false },
    );
  }, 60_000);
});
