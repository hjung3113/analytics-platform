import { useLayoutEffect, useRef, useState } from 'react';
import type { ActionResult } from '@ap/contracts';
import type { Text } from '@ap/kernel';
import { useInlineEditWrites } from './InlineEditScope';

/** A write answer compatible with the Kernel envelope and host-specific save adapters. */
export type InlineEditResult = {
  outcome: ActionResult<unknown>['outcome'] | (string & {});
  version?: string | null | undefined;
  fieldErrors?: ActionResult<unknown>['fieldErrors'] | undefined;
  message?: string | undefined;
  retry?: (() => Promise<InlineEditResult>) | undefined;
};

export type InlineEditSave = (value: string, context: { baseVersion: string | undefined }) => Promise<InlineEditResult>;

type Entry = { original: string; base: string | undefined };
type Draft = { entry: Entry; text: string };
type Feedback = { kind: 'validation'; text: Text } | { kind: 'response'; result: InlineEditResult };
type Replay = { run: () => Promise<InlineEditResult>; base: string | undefined; confirmation: symbol };
type Edit = Draft & (
  | { status: 'editing'; feedback?: Feedback }
  | { status: 'waiting' }
  | { status: 'saving' }
  | { status: 'unconfirmed'; replay?: Replay | undefined }
  | { status: 'conflict'; version: string | null; compare: boolean }
);

type EditOptions = {
  value: string;
  version?: string | undefined;
  canEdit: boolean;
  validate?: ((value: string) => Text | undefined) | undefined;
  onSave: InlineEditSave;
};

type Intent =
  | { type: 'cancel' }
  | { type: 'commit'; via: 'enter' | 'blur' }
  | { type: 'overwrite' }
  | { type: 'retry' };

function isConflict(result: InlineEditResult) {
  return result.outcome === 'conflict' || result.fieldErrors?.some(
    error => error.code === 'conflict' && error.path.includes('expectedVersion'),
  );
}

export function useInlineEdit({ value, version, canEdit, validate, onSave }: EditOptions) {
  const writes = useInlineEditWrites();
  const [storedEdit, setEdit] = useState<Edit | null>(null);
  const [saved, setSaved] = useState<{
    value: string;
    previous: string;
    previousVersion: string | undefined;
    version: string | null | undefined;
  } | null>(null);
  const active = useRef<Edit | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pencilRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  // Withdraw the draft in the render that withdraws permission. The scope still owns any running request.
  const edit = canEdit ? storedEdit : null;
  if (!canEdit && storedEdit) setEdit(null);
  const caughtUp = saved && (value !== saved.previous ||
    (saved.version != null && version !== saved.previousVersion && version === saved.version));
  if (caughtUp) setSaved(null);

  useLayoutEffect(() => () => { active.current = null; }, [canEdit, writes]);
  const editing = edit !== null;
  useLayoutEffect(() => {
    if (editing) inputRef.current?.focus();
    else if (returnFocus.current) pencilRef.current?.focus();
    returnFocus.current = false;
  }, [editing]);

  const displayValue = saved && !caughtUp ? saved.value : value;

  // Events update the ref synchronously so a second key/blur in the same React batch sees the transition.
  function update(next: Edit | null) {
    active.current = next;
    setEdit(next);
  }

  function open() {
    if (!canEdit || active.current) return;
    update({ status: 'editing', entry: { original: displayValue, base: writes.baseFor(version) }, text: displayValue });
  }

  function change(text: string) {
    const current = active.current;
    if (current?.status === 'editing') update({ status: 'editing', entry: current.entry, text });
  }

  function compare() {
    const current = active.current;
    if (current?.status === 'conflict') update({ ...current, compare: !current.compare });
  }

  function close({ restoreFocus }: { restoreFocus: boolean }) {
    returnFocus.current = restoreFocus;
    update(null);
  }

  function send(current: Edit, intent: Exclude<Intent, { type: 'cancel' }>, base: string | undefined, replay?: Replay) {
    const draft = { entry: current.entry, text: current.text };
    const submitted = draft.text.trim();
    const restoreFocus = intent.type !== 'commit' || intent.via === 'enter';
    const stillEditing = () => active.current?.entry === draft.entry;
    update({ ...draft, status: 'saving' });

    void writes.run(async queued => {
      if (!stillEditing()) return;
      if (queued) update({ ...draft, status: 'saving' });
      // An automatic save follows only confirmed sibling writes. Overwrite and replay keep their own tokens.
      const requestBase = intent.type === 'commit' ? writes.baseFor(base) : base;
      const confirmation = replay?.confirmation ?? writes.confirmation;
      let result: InlineEditResult;
      try {
        result = await (replay ? replay.run() : onSave(submitted, { baseVersion: requestBase }));
      } catch {
        // The write may have reached the server. Only a replay we already hold can safely confirm it.
        if (stillEditing()) update({ ...draft, status: 'unconfirmed', replay });
        return;
      }

      if (result.outcome === 'ok') {
        // A replay can return a stored answer older than another write already confirmed in this scope.
        if (writes.confirmation === confirmation) writes.accept(requestBase, result.version);
        if (stillEditing()) {
          setSaved({ value: submitted, previous: value, previousVersion: version, version: result.version });
          const focused = document.activeElement;
          const ownsFocus = focused === document.body || rootRef.current?.contains(focused);
          close({ restoreFocus: restoreFocus && !!ownsFocus });
        }
        return;
      }
      if (!stillEditing()) return;
      if (isConflict(result)) {
        update({ ...draft, status: 'conflict', version: result.version ?? null, compare: false });
        return;
      }
      if (result.outcome === 'unknown' || (result.outcome === 'error' && (replay || result.retry))) {
        const nextReplay = replay ?? (result.retry && { run: result.retry, base: requestBase, confirmation });
        update({ ...draft, status: 'unconfirmed', replay: nextReplay });
        return;
      }
      update({ ...draft, status: 'editing', feedback: { kind: 'response', result } });
    }, () => update({ ...draft, status: 'waiting' }));
  }

  function settle(intent: Intent) {
    const current = active.current;
    if (!current || !canEdit) return;
    switch (current.status) {
      case 'waiting':
      case 'saving':
        return;
      case 'unconfirmed':
        if (intent.type === 'retry' && current.replay) send(current, intent, current.replay.base, current.replay);
        return;
      case 'conflict':
        if (intent.type === 'cancel') close({ restoreFocus: true });
        if (intent.type === 'overwrite' && current.version !== null && version === current.version) {
          send(current, intent, current.version);
        }
        return;
      case 'editing': {
        if (intent.type === 'cancel') {
          close({ restoreFocus: true });
          return;
        }
        if (intent.type !== 'commit') return;
        if (intent.via === 'blur' && current.feedback) return;
        const text = current.text.trim();
        if (text === current.entry.original.trim()) {
          close({ restoreFocus: intent.via === 'enter' });
          return;
        }
        const error = validate?.(text);
        if (error) {
          update({ ...current, feedback: { kind: 'validation', text: error } });
          return;
        }
        send(current, intent, current.entry.base);
      }
    }
  }

  return { edit, displayValue, rootRef, inputRef, pencilRef, open, change, compare, settle };
}
