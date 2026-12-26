import { FileLink } from '@ap/components';
import { assertSubject, evaluateSubject, sharedText, useSubject, WriteError, type SubjectHandle, type WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { RoundWorkspace } from '@ap/contracts';
import { formatFileSize, useI18n, useMenuAction, usePlatform } from '@ap/kernel';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, FormSurfaceSubmit, Textarea, useDetachFocusFallback, useFormSurface } from '@ap/ui';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { actionNamed, PROJECT_MATERIALS_PER_ATTACH, PROJECT_MATERIAL_UPLOAD_PROFILE, ROUND_MANAGE } from '../endpoints';
import { WorkspaceUpload } from './WorkspaceUpload';
import { workspaceFilesText as text } from './workspace-files.messages';

const attachAction = actionNamed('projectMaterialAttach');
const deleteAction = actionNamed('projectMaterialDelete');
export const WORKSPACE_MATERIAL_EXTENSIONS = ['.doc', '.xls', '.ppt', '.json', '.xlsx', '.pptx', '.docx', '.pdf', '.txt', '.png', '.jpg', '.jpeg', '.gif', '.webp'] as const;
type Material = RoundWorkspace['materials']['rows'][number];
const missingReceipt: WriteResult = { outcome: 'unknown', data: null, fieldErrors: [], version: null };

type PendingMaterialBatch = { token: symbol; projectId: string; attachmentIds: string[] };
type MaterialDiscardReason = 'permission' | 'access';
type AttachSession = { generation: number; pendingBatch: PendingMaterialBatch | null; attachResult: WriteResult | null };

function useProjectMaterialAttach() {
  return useMenuAction(attachAction);
}
type AttachAction = ReturnType<typeof useProjectMaterialAttach>;

function isAbortError(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && 'name' in cause && cause.name === 'AbortError';
}

function MaterialAttachSlot({ onAction }: { onAction(action: AttachAction): void }) {
  const attach = useProjectMaterialAttach();
  const latestRun = useRef(attach.run);
  useLayoutEffect(() => { latestRun.current = attach.run; }, [attach.run]);
  const run = useCallback<AttachAction['run']>((...args) => latestRun.current(...args), []);
  useLayoutEffect(() => {
    onAction({ ready: attach.ready, pending: attach.pending, run });
  }, [onAction, attach.ready, attach.pending, run]);
  return null;
}

export function WorkspaceMaterialUpload({ projectId, subject }: { projectId: string; subject: SubjectHandle<RoundWorkspace['project']> }) {
  assertSubject(subject);
  const binding = useSubject(subject);
  const { tx } = useI18n();
  const { can } = usePlatform();
  const canManage = can(ROUND_MANAGE);
  const [grantGeneration, setGrantGeneration] = useState(0);
  const [hadManage, setHadManage] = useState(canManage);
  const [discardNotice, setDiscardNotice] = useState<MaterialDiscardReason | null>(null);
  const [session, setSession] = useState<AttachSession>({ generation: 0, pendingBatch: null, attachResult: null });
  const [attachSlot, setAttachSlot] = useState<{ generation: number; action: AttachAction } | null>(null);
  // Changing manage permission retires all attach inputs, retries and in-flight results of the old
  // generation without remounting the persistent project owner; only a read-only notice may outlive it.
  if (hadManage !== canManage) {
    const nextGeneration = grantGeneration + 1;
    if (!canManage && session.generation === grantGeneration && session.pendingBatch?.projectId === projectId) {
      setDiscardNotice('permission');
    }
    setHadManage(canManage);
    setGrantGeneration(nextGeneration);
    setSession({ generation: nextGeneration, pendingBatch: null, attachResult: null });
    setAttachSlot(null);
  }
  const currentSession = session.generation === grantGeneration
    ? session
    : { generation: grantGeneration, pendingBatch: null, attachResult: null };
  if (currentSession !== session) setSession(currentSession);
  const { pendingBatch, attachResult } = currentSession;

  const onAttachAction = useCallback((action: AttachAction) => {
    setAttachSlot({ generation: grantGeneration, action });
  }, [grantGeneration]);
  const activeAttach = canManage && attachSlot?.generation === grantGeneration ? attachSlot.action : null;

  const ownerLost = !canManage || subject.isLost || subject.gateClosed || (subject.value !== null && subject.value.id !== projectId);
  const decision = ownerLost ? 'discard' : subject.isHeld && activeAttach?.ready ? 'send' : 'wait';
  const check = () => {
    if (ownerLost || !binding.isCurrent()) return 'discard';
    if (!activeAttach?.ready) return 'wait';
    return binding.send() === 'send' && subject.value?.id === projectId ? 'send' : 'wait';
  };
  const live = useRef({ generation: grantGeneration, check, canManage, activeAttach, active: true });
  useLayoutEffect(() => {
    live.current = { generation: grantGeneration, check, canManage, activeAttach, active: true };
    return () => { live.current.active = false; };
  });

  const inFlight = useRef<{ generation: number; token: symbol } | null>(null);
  // Single dispatch point for immediate attach, automatic release and same-request retry.
  const dispatchAttach = (startedGeneration: number, start: () => Promise<WriteResult>) => {
    if (!live.current.active || live.current.generation !== startedGeneration) return false;
    if (live.current.check() !== 'send') return false;
    if (inFlight.current?.generation === startedGeneration) return false;
    const token = Symbol('materialAttachRun');
    inFlight.current = { generation: startedGeneration, token };
    const finish = () => { if (inFlight.current?.token === token) inFlight.current = null; };
    const report = (result: WriteResult) => {
      finish();
      if (!live.current.active || live.current.generation !== startedGeneration || live.current.check() === 'discard') return;
      if (result.outcome === 'ok') {
        setDiscardNotice(null);
        setSession(old => old.generation === startedGeneration ? { ...old, attachResult: null } : old);
      } else if (result.outcome === 'forbidden') {
        setDiscardNotice('permission');
        setSession(old => old.generation === startedGeneration ? { ...old, attachResult: null } : old);
      } else {
        setSession(old => old.generation === startedGeneration ? { ...old, attachResult: result } : old);
      }
    };
    void start().then(report, cause => {
      finish();
      if (!live.current.active || live.current.generation !== startedGeneration || live.current.check() === 'discard' || isAbortError(cause)) return;
      setSession(old => old.generation === startedGeneration ? { ...old, attachResult: missingReceipt } : old);
    });
    return true;
  };
  const dispatchRef = useRef(dispatchAttach);
  useLayoutEffect(() => { dispatchRef.current = dispatchAttach; });

  const dispatchedToken = useRef<symbol | null>(null);
  useEffect(() => {
    if (!pendingBatch || decision === 'wait') return;
    if (dispatchedToken.current === pendingBatch.token) return;
    dispatchedToken.current = pendingBatch.token;
    setSession(old => old.generation === grantGeneration ? { ...old, pendingBatch: null } : old);
    if (pendingBatch.projectId !== projectId) return;
    if (decision === 'send') {
      const attach = live.current.activeAttach;
      if (attach) {
        dispatchRef.current(grantGeneration, () => attach.run({ projectId: pendingBatch.projectId, attachmentIds: pendingBatch.attachmentIds }));
      }
    } else {
      setDiscardNotice(canManage ? 'access' : 'permission');
    }
  }, [decision, pendingBatch, projectId, grantGeneration, canManage]);

  const busy = activeAttach?.pending === true || pendingBatch !== null;
  const reset = () => {
    const nextGeneration = grantGeneration + 1;
    setDiscardNotice(null);
    setGrantGeneration(nextGeneration);
    setSession({ generation: nextGeneration, pendingBatch: null, attachResult: null });
    setAttachSlot(null);
  };
  const notice = attachResult ? (
    <WriteError result={attachResult} retryDisabled={busy || decision !== 'send'}
      onRetry={() => {
        const retry = attachResult.retry;
        if (retry) dispatchRef.current(grantGeneration, retry);
      }} />
  ) : discardNotice ? (
    <div className="grid gap-1">
      <p role="status" className="text-xs text-text-secondary">{tx(text.materialStored)}</p>
      <p role="alert" className="text-sm text-text-danger-label">
        {tx(discardNotice === 'permission' ? text.materialAttachSkippedPermission : text.materialAttachSkippedAccess)}
      </p>
    </div>
  ) : null;

  const attachRegionRef = useRef<HTMLDivElement>(null);
  const watchAttachRegion = useDetachFocusFallback(() => {
    attachRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });

  return <div ref={node => { attachRegionRef.current = node; watchAttachRegion(node); }} role="region" aria-label={tx(text.materialDrop)} tabIndex={-1} className="outline-none">
    {canManage && <MaterialAttachSlot key={grantGeneration} onAction={onAttachAction} />}
    <WorkspaceUpload generation={grantGeneration} profile={PROJECT_MATERIAL_UPLOAD_PROFILE} accept={WORKSPACE_MATERIAL_EXTENSIONS} limit={PROJECT_MATERIALS_PER_ATTACH} label={text.materialDrop}
      hint={text.materialHint} reason={canManage ? undefined : tx(text.noPermission)} pending={busy || decision !== 'send'}
      notice={notice}
      onReset={reset} onBatchUploaded={files => {
        if (!live.current.active || live.current.generation !== grantGeneration) return;
        const attachmentIds = files.map(file => file.id);
        const step = live.current.check();
        if (step === 'send') {
          const attach = live.current.activeAttach;
          if (attach) dispatchRef.current(grantGeneration, () => attach.run({ projectId, attachmentIds }));
        } else if (step === 'wait') {
          setSession(old => old.generation === grantGeneration
            ? { ...old, pendingBatch: { token: Symbol('materialAttach'), projectId, attachmentIds } }
            : old);
        } else {
          setDiscardNotice(live.current.canManage ? 'access' : 'permission');
        }
      }} />
  </div>;
}

type MaterialSelection = { projectId: string; fileId: string };

export function WorkspaceMaterials({ projectId, rows }: { projectId: string; rows: readonly Material[] | null }) {
  const { tx } = useI18n();
  const { can } = usePlatform();
  const [deleting, setDeleting] = useState<MaterialSelection | null>(null);
  const canDelete = can(deleteAction.permission);
  const suspended = rows === null;
  const target = rows?.find(file => file.id === deleting?.fileId);
  const keepDialog = deleting && deleting.projectId === projectId && canDelete && (suspended || target);
  if (deleting && !keepDialog) setDeleting(null);

  const live = useRef<{ projectId: string; rows: readonly Material[] } | null>(null);
  const focus = useRef<{ selection: MaterialSelection; restore: boolean } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const openers = useRef(new Map<string, HTMLButtonElement>());
  useLayoutEffect(() => {
    live.current = rows && canDelete ? { projectId, rows } : null;
    return () => { live.current = null; };
  }, [projectId, rows, canDelete]);

  const restoreFocus = useCallback(() => {
    const claim = focus.current;
    if (!claim?.restore || !list.current) return;
    const doc = list.current.ownerDocument;
    if (doc.activeElement !== doc.body) {
      focus.current = null;
      return;
    }
    const opener = openers.current.get(claim.selection.fileId);
    if (!opener && !list.current.firstElementChild) return;
    focus.current = null;
    (opener ?? list.current).focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => { if (rows) restoreFocus(); }, [rows, restoreFocus]);
  const closeAutoFocus = (event: Event) => {
    event.preventDefault();
    if (focus.current && focus.current.selection === deleting) {
      focus.current.restore = true;
      restoreFocus();
    }
  };

  return <>
    <div ref={list} tabIndex={-1}>
      {rows && (rows.length ? <ul className="grid gap-1">{rows.map(file =>
        <WorkspaceFileRow key={file.id} id={file.id} name={file.name} size={file.sizeBytes}
          action={canDelete && <Button ref={button => {
            if (!button) return;
            openers.current.set(file.id, button);
            return () => { openers.current.delete(file.id); };
          }} variant="ghost" size="toolbar" onClick={() => {
            const current = live.current;
            if (current?.projectId !== projectId || !current.rows.some(row => row.id === file.id)) return;
            const selection = { projectId, fileId: file.id };
            focus.current = { selection, restore: false };
            setDeleting(selection);
          }}>{tx(text.deleteFile(file.name))}</Button>} />
      )}</ul> : <p className="text-xs text-text-secondary">{tx(text.noMaterials)}</p>)}
    </div>
    {keepDialog && <MaterialDeleteDialog key={`${projectId}:${deleting.fileId}`} projectId={projectId} attachmentId={deleting.fileId}
      material={target} onClose={() => setDeleting(current => current === deleting ? null : current)} onCloseAutoFocus={closeAutoFocus} />}
  </>;
}

export function WorkspaceFileRow({ id, name, displayName, size, action }: {
  id: string; name: string; displayName?: string | undefined; size: number | undefined; action: ReactNode;
}) {
  return <li className="flex min-w-0 items-center gap-2 text-sm">
    <FileLink id={id} name={name} displayName={displayName} />
    {size !== undefined && <span className="t-caption shrink-0 tabular-nums text-text-secondary">{formatFileSize(size)}</span>}
    {action && <div className="ml-auto shrink-0">{action}</div>}
  </li>;
}

function MaterialDeleteDialog({ projectId, attachmentId, material, onClose, onCloseAutoFocus }: {
  projectId: string; attachmentId: string; material: Material | undefined; onClose(): void; onCloseAutoFocus(event: Event): void;
}) {
  const { tx } = useI18n();
  const remove = useMenuAction(deleteAction);
  const binding = useSubject(evaluateSubject(`${projectId}:${attachmentId}`, material
    ? { kind: 'held', value: material, gateClosed: false }
    : { kind: 'proving', gateClosed: false }));
  const suspended = !binding.subject.isHeld;
  const [reason, setReason] = useState('');
  const [deleteResult, setDeleteResult] = useState<WriteResult | null>(null);
  const deleteErrorId = useId();
  const flight = useRef(false);
  async function dispatch(run: () => Promise<WriteResult>) {
    if (flight.current || !binding.canSend()) return;
    flight.current = true;
    try {
      const result = await run();
      if (!binding.isCurrent()) return;
      if (result.outcome === 'ok') {
        surface.markSaved();
        onClose();
      } else setDeleteResult(result);
    } catch (cause) {
      if (binding.isCurrent() && !isAbortError(cause)) setDeleteResult(missingReceipt);
    } finally {
      flight.current = false;
    }
  }
  const disabledReason = suspended ? tx(sharedText.loading) : (deleteResult?.retry ? { describedBy: deleteErrorId } : undefined);
  const surface = useFormSurface({
    modal: true,
    values: { reason },
    defaults: { reason: '' },
    onClose,
    disabledReason,
    onSubmitAttempt: () => {
      if (binding.canSend() && !deleteResult?.retry) setDeleteResult(null);
    },
    validate: ({ reason }) => reason.trim() ? {} : { reason: tx(text.materialDelete) },
    onSubmit: ({ reason }) => dispatch(() => remove.run({ projectId, attachmentId, reason })),
  });
  const pending = surface.pending || remove.pending;
  return <Dialog open onOpenChange={open => { if (!pending || suspended) surface.onOpenChange(open); }}>
    <DialogContent onOpenAutoFocus={surface.onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader><DialogTitle>{material ? tx(text.deleteFile(material.name)) : tx(text.remove)}</DialogTitle><DialogDescription>{tx(text.materialDelete)}</DialogDescription></DialogHeader>
      <form className="grid gap-3" {...surface.formProps} onSubmit={event => {
        if (!binding.canSend()) { event.preventDefault(); return; }
        surface.formProps.onSubmit(event);
      }}>
        <FormField label={tx(text.reason)} required error={surface.errors.reason}>
          {field => <Textarea {...field} value={reason} readOnly={pending || suspended} onChange={event => {
            setReason(event.target.value);
            surface.clearError('reason');
          }} />}
        </FormField>
        {!suspended && deleteResult && <div id={deleteErrorId}>
          <WriteError result={deleteResult} retryDisabled={pending}
            onRetry={() => { if (deleteResult.retry) void dispatch(deleteResult.retry); }} />
        </div>}
        <DialogFooter><FormSurfaceSubmit variant="destructive" {...surface.submitProps} pending={pending}>{tx(text.remove)}</FormSurfaceSubmit></DialogFooter>
      </form>
    </DialogContent>
    {surface.confirmation}
  </Dialog>;
}
