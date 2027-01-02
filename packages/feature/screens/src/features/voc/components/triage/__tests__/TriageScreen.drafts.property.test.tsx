// The life of a post-confirm answer as a model: each command runs only where the model's state allows it, presses the real controls, and
// is followed by a check of the whole screen, the uploads and the requests (#5010).
import { screen, waitFor } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importActual) => ({
  ...(await importActual<typeof import('@ap/ui')>()),
  RichEditor: (await import('./textarea-editor')).TextareaEditor,
}));

import { REPORTER_STATUS_LABELS } from '../../../../../lib/copy/reporter-status-labels';
import { VOC_TRIAGE_PUBLIC_UPDATE_COPY } from '../../../../../lib/copy/voc';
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
interface Model {
  address: Address;
  a: Access;
  b: Access;
  queue: 'allow' | 'refuse';
  actor: string;
  /** VOCs of A that are not confirmed yet. */
  left: number;
  draft: Draft | null;
  publishes: number;
  /** Uploads and publishes whose draft has gone and that are not answered yet. */
  orphanUploads: number[];
  orphanPublishes: number[];
}
interface Real { drafts: Drafts; node: HTMLElement | null }
type Command = fc.AsyncCommand<Model, Real>;

const newModel = (): Model => ({
  address: 'A', a: 'allow', b: 'allow', queue: 'allow', actor: ACTOR_1, left: VOCS_A.length, draft: null, publishes: 0,
  orphanUploads: [], orphanPublishes: [],
});

/** What the reads say about System A: without a selected System the one scope answer speaks for both. */
function accessOfA(m: Model): 'allowed' | 'lost' | 'unknown' {
  const modes = m.address === 'all' ? [m.a, m.b] : [m.a];
  if (modes.includes('refuse')) return 'lost';
  if (modes.includes('fail')) return 'unknown';
  return m.a === 'allow' ? 'allowed' : 'lost';
}
function gateOpen(m: Model): boolean {
  if (m.address === 'A') return m.a === 'allow';
  if (m.address === 'B') return m.b === 'allow';
  return accessOfA(m) === 'allowed';
}
function endDraft(m: Model): void {
  if (m.draft === null) return;
  m.orphanUploads.push(...m.draft.running);
  if (m.draft.sent !== null) m.orphanPublishes.push(m.draft.sent.request);
  m.draft = null;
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
    for (const index of draft.running) expect(drafts.uploads[index]?.signal?.aborted).toBe(false);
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
      await verify(m, r);
    },
    toString: () => name,
  };
}

const open = command('open',
  (m) => m.draft === null && m.address === 'A' && gateOpen(m) && m.queue === 'allow' && m.left > 1,
  async (m, r) => {
    r.node = await r.drafts.open();
    m.draft = {
      vocId: VOCS_A[VOCS_A.length - m.left] ?? '', text: VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill, sent: null, status: 'reviewing',
      files: [], running: [],
    };
    m.left -= 1;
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
    if (kind === 'refuse' || (kind === 'ok' && !sent.edited)) endDraft(m);
    else if (kind === 'ok') draft.files = draft.files.filter((id) => !sent.files.includes(id));
  });

const latePublish = command('late publish answers ok', (m) => m.orphanPublishes.length > 0, async (m, r) => {
  const request = m.orphanPublishes.shift();
  if (request !== undefined) await r.drafts.publishes[request]?.answer('ok');
});

const discard = command('discard', (m) => m.draft !== null, async (m, r) => {
  await r.drafts.discard();
  endDraft(m);
});

const reread = async (m: Model, r: Real) => {
  await r.drafts.rereadAccess();
  if (accessOfA(m) === 'lost') endDraft(m);
};
const go = (address: Address) => command(`go ${address}`, (m) => m.address !== address, async (m, r) => {
  await r.drafts.go(address);
  m.address = address;
  await reread(m, r);
  if (!gateOpen(m) && address === 'B') expect(screen.queryByRole('tab', { name: /미분류/, hidden: true })).toBeNull();
});
const setAccess = (system: 'a' | 'b', access: Access) => command(`${system} ${access}`, (m) => m[system] !== access, async (m, r) => {
  m[system] = access;
  r.drafts.server.access[system === 'a' ? MS_A : MS_B] = access;
  await reread(m, r);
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

const changeActor = command('new actor', () => true, async (m, r) => {
  m.actor = m.actor === ACTOR_1 ? ACTOR_2 : ACTOR_1;
  await r.drafts.changeActor(m.actor);
  endDraft(m);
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
    ['a refused check of another System', [open, type, attach, setAccess('b', 'refuse'), go('B'), answerUpload(true), press, answerPublish('ok')]],
    ['a failed check of another System', [open, type, setAccess('b', 'fail'), go('B'), press, type, answerPublish('ok'), press]],
    ['its own refused check', [open, type, attach, go('B'), setAccess('a', 'refuse'), lateUpload(false)]],
    ['a scope that narrows', [open, type, go('all'), setAccess('a', 'deny')]],
    ['a failed own check', [open, type, setAccess('a', 'fail'), type, setAccess('a', 'allow'), press]],
    ['a late upload answer', [open, attach, discard, lateUpload(true), open, attach, discard, lateUpload(false)]],
    ['a new actor that publishes', [open, type, press, changeActor, latePublish, open, type, press, answerPublish('ok')]],
    ['a refused write', [open, type, press, answerPublish('refuse'), open, press]],
    ['a failed write', [open, type, press, answerPublish('fail'), press, answerPublish('ok')]],
  ])('%s', (_name, commands) => runAll(commands));

  it('holds over generated command sequences', async () => {
    const actions = [
      open, type, pick('progress'), pick('received'), attach, answerUpload(true), answerUpload(false), lateUpload(true), lateUpload(false),
      press, answerPublish('ok'), answerPublish('refuse'), answerPublish('fail'), latePublish, discard, go('A'), go('B'), go('all'),
      setAccess('a', 'allow'), setAccess('a', 'deny'), setAccess('a', 'refuse'), setAccess('a', 'fail'),
      setAccess('b', 'allow'), setAccess('b', 'deny'), setAccess('b', 'refuse'), setAccess('b', 'fail'),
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
