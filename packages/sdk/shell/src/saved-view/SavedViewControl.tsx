import { PICK_FAILURE_KEYS, useSavedViewPickWarning, type PickFailure } from './useSavedViewPickWarning';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { personFallbackLabel, randomUuidV4, readChartPanel, type ApprovalRequestInfo, type GroupMember, type PanelInstance, type SavedViewSupport, type Result, type SavedView, type SavedViewEntry, type SavedViewListItem, type SavedViewStore, type ViewGroupEntry, type ViewVisibility } from '@ap/contracts';
import { CONTEXT_LABELS, diagnoseSavedView, useActorLabels, useEquipmentAxes, useI18n, useMessages, type SavedViewDiagnosis } from '@ap/kernel';
import { captureApplied, prepareSavedViewPreview, useAnalysisSelectionLabels, useHostPlatform, useHostPlatformSelector, useMyMenus, useSavedViews, useFirstScreenKey, useTabNote, type SavedViews } from '@ap/kernel/host';
import { DirtyConfirmation } from '@ap/ui';
import { failureText, useWriteAttempts, SaveViewDialog, ShareTargetPicker, ViewManagement, ViewSelector, type SaveViewDialogProps, type ShareGroupsState, type ShareTargetDraft, type ViewFilter, type ViewSelectorState } from '@ap/components';
import { SHELL_MESSAGES } from '../messages';
import { SAVED_VIEW_MESSAGES } from './text';
import { QueryBarTools } from '../context/queryBarTools';
import { OpenApprovalReview, type ReviewHandle } from './approvalReview';
import { REVIEW_PARTS } from './reviewParts';
import { savedViewDeleteResponse } from './saved-view-delete-response';
import { isSaveShareAttempt, reduceSaveShare, type SaveShareAttempt, type SaveShareState } from './save-share-flow';

const SHARE_HANDOFF_DELAY_MS = 0;

/**
 * The Saved View selector of the query tool row (06 §21): current view, `수정됨`, the save menu and the requested `뷰 관리` surface.
 * Not the feature-bridge `savedViewsSlot` (a feature sidebar slot). Drawn only with an injected store, a `features.savedView` menu and its
 * registered support, and never inside a board pane. Every store write goes through `useSavedViews`; the shell reads groups, approval requests and people from the host store only.
 * The surface lives for one generation: when the store, session, revision, Scope, menu or support changes it is replaced, and anything a replaced or unmounted surface
 * still awaits cannot update it. Delete success and Undo belong to the session toast stack and can outlive the selector.
 */
export function SavedViewControl() {
  const { screenMode, savedViewStore, session, revision, scope, user, route } = useHostPlatformSelector(({ screenMode, savedViewStore, session, revision, scope, user, route }) => ({ screenMode, savedViewStore, session, revision, scope, user, route }), 'shallow');
  const tabKey = useFirstScreenKey();
  const views = useSavedViews();
  const reportViewAvailable = useContext(QueryBarTools)?.reportViewAvailable;
  const available = screenMode !== 'pane' && views.status !== 'disabled' && !!savedViewStore && !!views.support;
  useLayoutEffect(() => {
    reportViewAvailable?.(available);
    return () => reportViewAvailable?.(false);
  }, [available, reportViewAvailable]);
  useTabNote('viewControl', available);
  useTabNote('viewOpen', available && views.selected !== null);
  // The inputs that start a new `useSavedViews` generation, except `scope.status`: validating → valid keeps the same user, menu and Scope, so an open surface stays.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the inputs are triggers only
  const generation = useMemo(() => ({}), [savedViewStore, session, revision, scope.scopeId, user.id, route?.menu.id, views.support, tabKey]);
  if (screenMode === 'pane' || views.status === 'disabled' || !savedViewStore || !views.support) return null;
  return <Ready key={generationKey(generation)} views={views} store={savedViewStore} support={views.support} />;
}

const generationKeys = new WeakMap<object, number>();
let lastKey = 0;
const generationKey = (generation: object): number => {
  let key = generationKeys.get(generation);
  if (key === undefined) { key = ++lastKey; generationKeys.set(generation, key); }
  return key;
};

const entriesOf = (items: readonly SavedViewListItem[]) => items.flatMap(item => item.denied ? [] : [item]);
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
/** Only the owner sees the view, and no official request is on its way to anyone (#4799). */
const onlyMine = (view: SavedView) => view.visibility.kind === 'private' && view.approval !== 'pending' && view.approval !== 'approved';
/** A published view, also while a change to it waits for approval: the store refuses its owner any other visibility. */
const isPublished = (view: SavedView) => view.visibility.kind === 'official' || view.approval === 'approved';
/** Whether the stored view already holds what the share step asks for: the same people or groups, or an official request on its way or granted. */
function shareApplied(view: SavedView, official: boolean, wanted: ViewVisibility): boolean {
  if (official) return view.approval === 'pending' || view.approval === 'approved';
  const now = view.visibility;
  if (now.kind === 'people' && wanted.kind === 'people') return sameIds(now.userIds, wanted.userIds);
  if (now.kind === 'groups' && wanted.kind === 'groups') return sameIds(now.groupIds, wanted.groupIds);
  return false;
}

/** The copy the share step goes to: its panels tell whether a switch after the share would lose any (#4755). */
const storedCopy = (view: SavedView) => ({ id: view.id, version: view.version, panels: view.kind === 'menu-view' ? view.panels : undefined });

/** A write that threw: whether the store applied it is not known. */
const NO_ANSWER = { ok: false, reason: 'unavailable' } as const;

type SaveStart = ReturnType<SavedViews['startSave']>;
type Overwrite = ReturnType<SaveStart['overwrite']>;
type OverwriteLoss = NonNullable<Overwrite['loss']>;
/** What the save dialog lets the user store. */
type SaveChoices = { units: SaveViewDialogProps['units']; update: boolean };
const ANY_SAVE: SaveChoices = { units: ['menu-view', 'condition-set'], update: true };
/**
 * What a save that the switch question started may store (#4733): the other view replaces what is on screen right after it. Only a new menu view holds panels at
 * stake, and a view the screen has yet to take again refuses the update.
 */
const switchChoices = (views: SavedViews): SaveChoices => views.unsavedPanels !== null ? { units: ['menu-view'], update: false } : { ...ANY_SAVE, update: !views.awaitsReopening() };
/** Whether `start` cannot store any of the offered units (refused outright, or only a menu view is offered and `menuViewBlocked` is set). */
const startBlocked = (start: SaveStart, offered: SaveChoices): boolean =>
  start.refused !== null || (start.menuViewBlocked !== undefined && offered.units.every(unit => unit === 'menu-view'));
type SaveRefusal = Extract<Awaited<ReturnType<SavedViews['saveToSelected']>>, { code: string }>['code'];

function Ready({ views, store, support }: { views: SavedViews; store: Pick<SavedViewStore, 'get' | 'listGroups' | 'listApprovalRequests' | 'searchPeople' | 'listMyMenus'>; support: SavedViewSupport }) {
  const host = useHostPlatform();
  const { selectionRequest } = useMyMenus();
  const { run: runDelete } = useWriteAttempts('saved-view-delete');
  const selectionLabel = useAnalysisSelectionLabels(host);
  const openReview = useContext(OpenApprovalReview);
  const reviewAttempt = useRef(0);
  const tools = useContext(QueryBarTools);
  const external = tools?.folded ? tools : null;
  const axes = useEquipmentAxes();
  const { lang, t, tx } = useI18n();
  const m = useMessages(SAVED_VIEW_MESSAGES);
  const shellMessage = useMessages(SHELL_MESSAGES);
  const userId = host.user.id;
  // False once this surface was replaced or unmounted: its pending writes may finish, but nothing of theirs reaches the screen, the toasts or the parent.
  const alive = useRef(true);
  const toast = (text: string, options?: Parameters<typeof host.toast>[1]) => { if (alive.current) host.toast(text, options); };
  const wrapper = useRef<HTMLSpanElement>(null);
  const saveTrigger = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ViewFilter>('all');
  const [saveShare, setSaveShare] = useState<SaveShareState>({ kind: 'idle' });
  // The dialog can call onOpenChange immediately after awaiting submit, before React renders the
  // result. Use the latest reducer snapshot for that close and for async share completions.
  const latestSaveShare = useRef(saveShare);
  const dispatchSaveShare = useCallback((event: Parameters<typeof reduceSaveShare>[1]) => {
    if (!alive.current) return;
    const current = latestSaveShare.current;
    const { state, settle } = reduceSaveShare(current, event);
    if (state !== current) {
      latestSaveShare.current = state;
      setSaveShare(state);
    }
    settle?.resolve(settle.ok);
  }, []);
  const pendingOverwrite = useRef<{ attempt: SaveShareAttempt | null; cancel: () => void } | null>(null);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      pendingOverwrite.current?.cancel();
      pendingOverwrite.current = null;
      // A switch that waits for an open attempt ends here: it never happens (#4755).
      const { current } = latestSaveShare;
      if (current.kind !== 'idle') dispatchSaveShare({ type: 'leave', attempt: current.attempt });
      alive.current = false;
    };
  }, [dispatchSaveShare]);
  const isCurrentAttempt = (attempt: SaveShareAttempt) => alive.current && isSaveShareAttempt(latestSaveShare.current, attempt);
  const dialogAttempt = saveShare.kind === 'idle' ? null : saveShare.attempt;
  const saveOpen = saveShare.kind === 'saving';
  const handoffAttempt = saveShare.kind === 'handing-off' ? saveShare.attempt : null;
  const closeSave = () => {
    if (dialogAttempt !== null) {
      if (pendingOverwrite.current?.attempt === dialogAttempt) pendingOverwrite.current.cancel();
      dispatchSaveShare({ type: 'close-save', attempt: dialogAttempt });
    }
  };
  const shareOpen = saveShare.kind === 'sharing' || saveShare.kind === 'shared';
  const shareError = saveShare.kind === 'sharing' ? saveShare.error : null;
  // What the save dialog and the share step after it store: the screen the dialog opened on (#4592).
  const [saving, setSaving] = useState<SaveStart | null>(null);
  const [choices, setChoices] = useState(ANY_SAVE);
  const latestViews = useRef(views);
  useLayoutEffect(() => { latestViews.current = views; }, [views]);
  const [manageOpen, setManageOpen] = useState(false);
  const [groups, setGroups] = useState<{ status: ShareGroupsState['status']; entries: ShareGroupsState['entries'] }>({ status: 'loading', entries: [] });
  const [groupTick, setGroupTick] = useState(0);
  const [requests, setRequests] = useState<Record<string, ApprovalRequestInfo>>({});
  const [draftAsk, setDraftAsk] = useState<((go: boolean) => void) | null>(null);
  const searchPeople = useCallback((q: string, signal: AbortSignal): Promise<readonly GroupMember[]> => store.searchPeople(q, signal, { personPresentation: true }), [store]);

  const reasons = views.saveBlocked.map(reason => {
    const text = typeof reason === 'string' ? reason : tx(reason);
    return text.trim() ? text : m('savedViewBlocked');
  });
  const [firstReason] = reasons;
  const saveBlock = firstReason === undefined ? undefined : {
    summary: reasons.length === 1 ? firstReason : m('savedViewBlockedMore', { reason: firstReason, count: reasons.length - 1 }),
    reasons: reasons.join('\n'),
  };
  const blockedMessage = saveBlock?.reasons ?? m('savedViewBlocked');
  const menuViewBlockText = saving?.menuViewBlocked ? tx(saving.menuViewBlocked) : undefined;
  const newMenuViewBlock = menuViewBlockText ? { summary: menuViewBlockText, reasons: menuViewBlockText } : undefined;
  const fail = (reason: Extract<Result<never>, { ok: false }>['reason']) => failureText({ ok: false, reason }, tx);
  const refusal = (code: SaveRefusal): string => {
    switch (code) {
      case 'blocked': return blockedMessage;
      case 'not-reopened': return m('savedViewNotReopened');
      case 'saving': return m('savedViewSaving');
      case 'list-unread': return m('savedViewListUnread');
      case 'save-unknown': return m('savedViewSaveUnknown');
      case 'stale-schema': return shellMessage('savedViewStaleSchema');
      case 'newer-copy': return failureText({ ok: false, reason: 'conflict' }, tx, { overwrite: true });
    }
  };
  const report = (result: Result<unknown> & { code?: SaveRefusal }, done: string, { overwrite = false } = {}): boolean => {
    if (result.ok) toast(done);
    else toast(result.code ? refusal(result.code) : failureText(result, tx, { overwrite }), { tone: 'warning' });
    return result.ok;
  };
  const pickFailed = useSavedViewPickWarning(toast);
  const pickFailureText = (reason: PickFailure) => shellMessage(PICK_FAILURE_KEYS[reason]);

  // Focus goes back to the selector after a surface that has no trigger of its own; deferred so it lands after the dialog's own cleanup.
  const [returnFocus, setReturnFocus] = useState(0);
  useEffect(() => {
    if (returnFocus === 0) return;
    const timer = setTimeout(() => (external?.anchorRef.current ?? wrapper.current?.querySelector<HTMLElement>('button'))?.focus(), 0);
    return () => clearTimeout(timer);
  }, [returnFocus, external?.anchorRef]);

  // The save dialog hands over to the share step only after it closed, so focus returns to the save menu button first and the picker remembers it.
  useEffect(() => {
    if (handoffAttempt === null) return;
    const timer = setTimeout(() => dispatchSaveShare({ type: 'open-share', attempt: handoffAttempt }), SHARE_HANDOFF_DELAY_MS);
    return () => clearTimeout(timer);
  }, [handoffAttempt, dispatchSaveShare]);

  useEffect(() => {
    let live = true;
    setGroups(previous => ({ ...previous, status: 'loading' }));
    const request = shareOpen ? store.listGroups({ personPresentation: true }) : store.listGroups();
    request.then(entries => { if (live) setGroups({ status: 'ready', entries }); }, () => { if (live) setGroups(previous => ({ ...previous, status: 'error' })); });
    return () => { live = false; };
  }, [shareOpen, store, groupTick]);
  // The names of the groups made or changed in this attempt's picker. The picker shows them over whatever list is read, so the question does too (#4799).
  const pickerGroups = useRef<{ attempt: SaveShareAttempt | null; names: Map<string, string> }>({ attempt: null, names: new Map() });
  const withGroup = (result: Result<ViewGroupEntry>) => {
    // An answer that comes after its picker was closed is not for the one open now.
    if (!result.ok || dialogAttempt === null || !isCurrentAttempt(dialogAttempt)) return result;
    if (pickerGroups.current.attempt !== dialogAttempt) pickerGroups.current = { attempt: dialogAttempt, names: new Map() };
    pickerGroups.current.names.set(result.value.group.id, result.value.group.name);
    return result;
  };

  const items = useMemo(() => [...views.menuViews, ...views.conditionSets], [views.menuViews, views.conditionSets]);
  const diagnoses = useMemo(() => {
    const result: Record<string, SavedViewDiagnosis> = {};
    const known = axes.map(axis => axis.id);
    for (const item of entriesOf(items)) result[item.view.id] = diagnoseSavedView(item.view, support, { capabilities: item.capabilities, knownAxisIds: known });
    return result;
  }, [items, support, axes]);

  // The queue supplies actionable applications and rejection receipts when 뷰 관리 opens or the list changes.
  useEffect(() => {
    if (!manageOpen) return;
    let live = true;
    Promise.all([store.listApprovalRequests({ userId, menuId: support.menuId }), store.listApprovalRequests({ userId, menuId: null })]).then(
      lists => { if (live) setRequests(Object.fromEntries(lists.flat().map(({ viewId, ...rest }) => [viewId, { viewId, ...rest }]))); },
      () => { if (live) setRequests({}); },
    );
    return () => { live = false; };
  }, [manageOpen, store, userId, support.menuId, items]);
  // People the surface actually shows (owners, people shared with, requesters of visible entries); a denied entry contributes nothing.
  // A valid loaded group member's name comes first (it covers the wait and a failed lookup), else the Kernel rule (`useActorLabels`:
  // looked-up name, else «이름 확인 불가»), so one person reads the same here as on every screen.
  const shownPeople = useMemo(() => {
    const ids = new Set<string>();
    for (const { view } of entriesOf(items)) { ids.add(view.ownerId); if (view.visibility.kind === 'people') view.visibility.userIds.forEach(id => ids.add(id)); }
    Object.values(requests).forEach(request => ids.add(request.requestedBy));
    ids.delete(userId);
    return [...ids];
  }, [items, requests, userId]);
  const actorLabel = useActorLabels(shownPeople);
  const memberNames = useMemo(() => {
    const names = new Map<string, string>();
    if (groups.status === 'error') return names;
    for (const entry of groups.entries) {
      for (const member of entry.members) {
        const label = personFallbackLabel({ id: member.userId, displayName: member.displayName, unavailableText: '' });
        if (label) names.set(member.userId, label);
      }
    }
    return names;
  }, [groups.entries, groups.status]);
  const groupNames = useMemo(() => new Map(groups.entries.map(entry => [entry.group.id, entry.group.name] as const)), [groups.entries]);

  const { modified, unsaved, unapplied } = views.state;
  const ownerName = useCallback(
    (id: string) => (id === userId
      ? personFallbackLabel({ id: userId, displayName: host.user.name, unavailableText: t('personSelf') })
      : memberNames.get(id) ?? actorLabel(id)),
    [userId, host.user.name, t, memberNames, actorLabel],
  );
  const ownerNameRef = useRef(ownerName);
  const ownerNameListeners = useRef<Set<() => void> | null>(null);
  useLayoutEffect(() => {
    ownerNameRef.current = ownerName;
    ownerNameListeners.current?.forEach(listener => listener());
  }, [ownerName]);
  const readPending = async (id: string) => {
    const item = await store.get(id);
    if (!item || item.denied || !item.capabilities.canView || item.view.id !== id || item.view.kind !== 'menu-view'
      || item.view.menuId !== support.menuId || item.view.approval !== 'pending') return null;
    return { view: item.view, capabilities: item.capabilities };
  };
  const startReview = async (id: string) => {
    if (!openReview) return;
    const attempt = ++reviewAttempt.current;
    const origin = { visit: host.visit, entry: host.appliedUrl };
    const unavailable = { ok: false, reason: 'unavailable' } as const;
    const pending = () => alive.current && reviewAttempt.current === attempt && origin.visit.isCurrent();
    try {
      const item = await readPending(id);
      if (!pending()) return;
      if (!item) { pickFailed(unavailable); return; }
      const ownRequest = item.view.ownerId === userId;
      // Owners can review from the view read alone. Any queue metadata already loaded for them is display-only.
      const metadata = ownRequest ? requests[id] : (await store.listApprovalRequests({ userId, menuId: support.menuId })).find(info => info.viewId === id);
      if (!pending()) return;
      const request = metadata?.targetVersion === item.view.version && metadata.requestedBy === item.view.ownerId ? metadata : undefined;
      if (ownRequest ? !item.capabilities.canWithdraw : !request || !item.capabilities.canApprove) { pickFailed(unavailable); return; }
      const proposal = prepareSavedViewPreview(item.view, support, host);
      const canApprove = 'href' in proposal;
      const copy = request?.approvedCopy;
      const previous = copy?.id === id && copy.approval === 'approved' ? prepareSavedViewPreview(copy, support, host) : null;
      const scope = host.session.scopes.find(option => option.id === host.scope.scopeId)?.label ?? host.scope.scopeId ?? t('scopeNone');
      const requesterId = item.view.ownerId;
      let handle: ReviewHandle | null = null;
      handle = openReview({ origin, parts: REVIEW_PARTS, proposal: canApprove
        ? { view: item.view, href: proposal.href }
        : { view: item.view, reason: pickFailureText(proposal.reason) },
        ...(copy && previous && 'href' in previous ? { approved: { view: copy, href: previous.href } } : {}),
        ...(request && { request }),
        requester: {
          get: () => ownerNameRef.current(requesterId),
          subscribe: listener => {
            const listeners = (ownerNameListeners.current ??= new Set());
            listeners.add(listener);
            return () => { listeners.delete(listener); };
          },
        },
        frame: { scope, canDecide: !ownRequest, canApprove, canWithdraw: ownRequest, onAction: async (action, reason) => {
          const isOpen = () => handle?.isOpen() === true;
          if (!isOpen()) return unavailable;
          let result: Result<unknown>;
          if (action === 'withdraw') {
            if (!ownRequest) return unavailable;
            const latest = await readPending(id).catch(() => null);
            if (!isOpen() || !latest || latest.view.ownerId !== userId || !latest.capabilities.canWithdraw) return unavailable;
            result = await views.withdraw(id, { expectedVersion: latest.view.version });
          } else {
            if (ownRequest || !request || (action === 'approve' && !canApprove)) return unavailable;
            result = await views.decide(id, action, reason, { expectedVersion: request.targetVersion });
          }
          if (result.ok && isOpen()) host.toast(m('savedViewReviewDone'));
          return result;
        } },
      });
      if (handle) setManageOpen(false);
    } catch { if (pending()) pickFailed(unavailable); }
  };
  const staleIds = useMemo(() => new Set(Object.entries(diagnoses).flatMap(([id, found]) => (found.status === 'stale' ? [id] : []))), [diagnoses]);
  const state: ViewSelectorState = modified ? 'modified' : unsaved ? 'unsaved' : unapplied ? 'unapplied' : 'clean';
  const selected = views.selected;
  // Conditions the screen was opened with (or that a cleared selection left) are not the user's edit: with no view, only a change after that point is worth a confirmation.
  const appliedNow = useMemo(() => JSON.stringify(captureApplied({ global: host.global, page: host.page }, support)), [host.global, host.page, support]);
  const selectedId = selected?.view.id ?? null;
  // An edited view that a reread no longer lists readably (deleted elsewhere, access revoked) leaves the edit the user's own: `kept` holds it dirty until the selection changes (#2046).
  // It remembers the conditions, page keys and tables only. The panels answer for themselves in `unsavedPanels`, also when their view is gone (#4638).
  // A selection cleared while the view is still listed (address arrival, a failed pick, the user's own delete) starts clean as before.
  const [baseline, setBaseline] = useState({ id: selectedId, key: appliedNow, edited: views.modifiedBesidesPanels, kept: false });
  if (baseline.id !== selectedId) {
    const lost = selectedId === null && baseline.id !== null && baseline.edited && !entriesOf(items).some(entry => entry.view.id === baseline.id);
    setBaseline({ id: selectedId, key: appliedNow, edited: views.modifiedBesidesPanels, kept: lost });
  } else if (selectedId !== null && baseline.edited !== views.modifiedBesidesPanels) setBaseline({ ...baseline, edited: views.modifiedBesidesPanels });
  const discards = modified || unapplied || views.unsavedPanels !== null || (unsaved && (baseline.kept || appliedNow !== baseline.key));
  const updatable = choices.update && saving?.view?.capabilities.canEdit ? { name: saving.view.view.name, unit: saving.view.view.kind } : undefined;

  const [overwriteAsk, setOverwriteAsk] = useState<{ open: boolean; attempt: SaveShareAttempt | null; loss: OverwriteLoss; resolve: (ok: boolean) => void } | null>(null);
  const isOverwriteLive = (owner: { attempt: SaveShareAttempt | null }) => (owner.attempt !== null ? isCurrentAttempt(owner.attempt) : alive.current);
  // Context keys read as condition names; panel input keys (#2862) and Site-bound analysis selection page keys (#4764) read as the menu's declared selection label, the key only
  // when none is declared (#3139, ADR-0034); any other key stays as declared.
  const panelText = (key: string) => { const label = selectionLabel(key); return label ? tx(label) : key; };
  const keyText = (keys: readonly string[], panelKeys: readonly string[] = []) => keys.map(key => panelKeys.includes(key) ? panelText(key) : Object.hasOwn(CONTEXT_LABELS, key) ? tx(CONTEXT_LABELS[key as keyof typeof CONTEXT_LABELS]) : panelText(key)).join(', ');
  // The store can answer while another view is open: only the saved view is then named.
  const updatedMessage = (start: SaveStart) => start.view && !start.isSelected() ? m('savedViewSavedAs', { name: start.view.view.name }) : m('savedViewUpdated');
  /** «나만» over a view that others can see (#4799). `picker` is the open share step: it takes the focus back. */
  const [privateAsk, setPrivateAsk] = useState<{ open: boolean; attempt: SaveShareAttempt; message: string; picker: HTMLElement | null; resolve: (ok: boolean) => void } | null>(null);
  const answerPrivate = (ok: boolean) => { privateAsk?.resolve(ok); setPrivateAsk(ask => ask && { ...ask, open: false }); };
  // An attempt or a surface that ends with the question open answers it «no». After an answer this does nothing.
  useEffect(() => () => privateAsk?.resolve(false), [privateAsk, dialogAttempt]);
  // The confirm button that opened the question is disabled while it waits, so the dialog itself has no opener to return to.
  useEffect(() => { if (privateAsk?.open === false) privateAsk.picker?.focus(); }, [privateAsk]);
  /** Who can see the stored view now, in words; groups by the names the picker shows. `afterShare`: the text follows a share that failed, whose sentence names the view already. */
  const sharingText = (view: SavedView, { afterShare = false } = {}): string => {
    const { name, visibility } = view;
    if (isPublished(view)) return m(afterShare ? 'savedViewOfficialNotShared' : 'savedViewNowOfficial', { name });
    if (onlyMine(view)) return m('savedViewStillPrivate', { name });
    const facts: string[] = [];
    if (visibility.kind === 'people') facts.push(m('savedViewNowPeople', { name, count: visibility.userIds.length }));
    if (visibility.kind === 'groups') {
      const { attempt, names } = pickerGroups.current;
      const known = visibility.groupIds.flatMap(id => (attempt === dialogAttempt ? names.get(id) : undefined) ?? groupNames.get(id) ?? []);
      facts.push(known.length === visibility.groupIds.length ? m('savedViewNowGroups', { name, groups: known.join(', ') }) : m('savedViewNowGroupCount', { name, count: visibility.groupIds.length }));
    }
    if (view.approval === 'pending') facts.push(afterShare && facts.length > 0 ? m('savedViewAlsoRequested') : m('savedViewNowRequested', { name }));
    return facts.join(' ');
  };
  const runOverwrite = async (start: SaveStart, { fromDialog, attempt }: { fromDialog: boolean; attempt: SaveShareAttempt | null }): Promise<Awaited<ReturnType<Overwrite['save']>> | 'cancelled'> => {
    const existing = pendingOverwrite.current;
    if (existing) {
      if (isOverwriteLive(existing)) return { ok: false, reason: 'unavailable', code: 'saving' } as const;
      existing.cancel();
    }
    let cancelAsk: (() => void) | null = null;
    const owner = { attempt, cancel: () => { cancelAsk?.(); cancelAsk = null; } };
    const stillLive = () => isOverwriteLive(owner) && pendingOverwrite.current === owner;
    const ask = (open: (finish: (ok: boolean) => void) => void, close: () => void) => new Promise<boolean>(resolve => {
      let settled = false;
      const finish = (ok: boolean) => { if (settled) return; settled = true; cancelAsk = null; close(); resolve(ok); };
      cancelAsk = () => finish(false);
      open(finish);
    });
    pendingOverwrite.current = owner;
    try {
      let over = start.overwrite();
      if (over.refused) return over.refused;
      if (!fromDialog && unapplied) {
        if (!(await ask(finish => setDraftAsk(() => finish), () => setDraftAsk(null))) || !stillLive()) return 'cancelled';
        over = start.overwrite();
        if (over.refused) return over.refused;
      }
      while (true) {
        while (over.waiting) {
          over = await over.waiting;
          if (!stillLive()) return 'cancelled';
          if (over.refused) return over.refused;
        }
        const { loss } = over;
        if (loss && (!(await ask(finish => setOverwriteAsk({ open: true, attempt, loss, resolve: finish }), () => setOverwriteAsk(a => a && { ...a, open: false }))) || !stillLive())) return 'cancelled';
        const result = await over.save(over.loss?.newerCopy ? { confirmedVersion: over.loss.newerCopy.version } : undefined);
        if (!stillLive()) return result;
        if (!result.ok && 'code' in result && result.code === 'newer-copy') {
          over = start.overwrite();
          if (over.refused) return over.refused;
          continue;
        }
        return result;
      }
    } finally {
      owner.cancel();
      if (pendingOverwrite.current === owner) pendingOverwrite.current = null;
    }
  };
  const saveCurrent = async (start = views.startSave()): Promise<boolean> => {
    const result = await runOverwrite(start, { fromDialog: false, attempt: null });
    if (result === 'cancelled' || !alive.current) return false;
    return report(result, updatedMessage(start), { overwrite: true });
  };
  const openSave = (start = views.startSave(), offered = ANY_SAVE) => {
    if (!alive.current || latestSaveShare.current.kind !== 'idle') return Promise.resolve(false);
    if (startBlocked(start, offered)) {
      if (start.refused) return Promise.resolve(report(start.refused, ''));
      if (start.menuViewBlocked) toast(tx(start.menuViewBlocked), { tone: 'warning' });
      return Promise.resolve(false);
    }
    const attempt = Symbol();
    setSaving(start);
    setChoices(offered);
    return new Promise<boolean>(resolve => dispatchSaveShare({ type: 'open-save', attempt, resolve }));
  };
  // The switch question saves the screen it opened on. Where no save could start then, its press starts one.
  const askSwitch = () => {
    const begin = (shown: SavedViews) => ({ start: views.startSave(), offered: switchChoices(shown) });
    // What the question is about was read from this render. A waiting pick asks before `latestViews` has it.
    const now = begin(views);
    const started = startBlocked(now.start, now.offered) ? undefined : now;
    // Panels made while the save was on its way are not in it: the pick that waited is given up, and they stay on screen (#4638).
    const then = (save: (start: SaveStart, offered: SaveChoices) => Promise<boolean>) => async () => {
      const { start, offered } = started ?? begin(latestViews.current);
      return await save(start, offered) && !start.overtaken();
    };
    return { onSave: then(start => saveCurrent(start)), onSaveAs: then(openSave) };
  };
  const submit = async (attempt: SaveShareAttempt | null, input: Parameters<SaveViewDialogProps['onSubmit']>[0]): ReturnType<SaveViewDialogProps['onSubmit']> => {
    // An old dialog can finish without displaying a failure. Its close still carries the old attempt.
    const done = { ok: true, value: null } as const;
    if (attempt === null || !saving || !isCurrentAttempt(attempt)) return done;
    if (saveBlock) return { ok: false, reason: 'invalid', detail: blockedMessage };
    if (input.mode === 'new' && input.unit === 'menu-view' && newMenuViewBlock) return { ok: false, reason: 'invalid', detail: newMenuViewBlock.reasons };
    let result: Awaited<ReturnType<SavedViews['saveAs']>>;
    if (input.mode === 'update') {
      const outcome = await runOverwrite(saving, { fromDialog: true, attempt });
      if (!isCurrentAttempt(attempt)) return done;
      if (outcome === 'cancelled') return { ok: false, reason: 'unavailable' };
      result = outcome;
    } else if (input.visibility === 'share') {
      dispatchSaveShare({ type: 'prepare-share', attempt, pending: { unit: input.unit, name: input.name, myMenu: input.myMenu } });
      return done;
    } else result = await saving.saveAs({ name: input.name, kind: input.unit, myMenu: input.myMenu, isCurrent: () => isCurrentAttempt(attempt) });
    if (!isCurrentAttempt(attempt)) return done;
    if (!result.ok && 'code' in result) return { ...result, detail: refusal(result.code) };
    if (!result.ok && input.mode === 'new' && result.reason === 'invalid' && result.detail === 'not-found') {
      const gone = { ...result, code: 'gone' as const, detail: m('savedViewGone', { name: input.name }) };
      return gone;
    }
    if (result.ok) {
      toast(input.mode === 'update' ? updatedMessage(saving) : m('savedViewSavedAs', { name: input.name }));
      dispatchSaveShare({ type: 'saved', attempt });
    }
    return result;
  };

  // Visibility is decided only here, after the user confirmed `공유 대상 저장`. The picker closes only when the store holds what was asked for; otherwise it keeps the name,
  // the unit and the chosen targets, and a view this step already created is shared again on retry instead of being saved twice.
  const confirmShare = async (attempt: SaveShareAttempt | null, draft: ShareTargetDraft): Promise<boolean> => {
    const sharing = latestSaveShare.current;
    if (attempt === null || !saving || !isCurrentAttempt(attempt) || sharing.kind !== 'sharing' || saveBlock) return false;
    const { pending: made } = sharing;
    let created = sharing.created;
    const picker = document.activeElement?.closest<HTMLElement>('[role="dialog"]') ?? null;
    dispatchSaveShare({ type: 'share-error', attempt, error: null });
    /** The step stays open and the picker says why. */
    const stay = (...parts: string[]) => { dispatchSaveShare({ type: 'share-error', attempt, error: parts.filter(Boolean).join(' ') }); return false; };
    const finish = (...parts: string[]) => { dispatchSaveShare({ type: 'shared', attempt }); toast(parts.filter(Boolean).join(' ')); return true; };
    /** Takes the stored copy as it is now, which another tab can have stored again, or why there is none. The list is read again with it. */
    const look = async (id: string): Promise<SavedView | 'missing' | 'forbidden' | 'unavailable'> => {
      const item = await store.get(id).catch(() => 'unavailable' as const);
      if (isCurrentAttempt(attempt)) views.refresh();
      if (item === 'unavailable') return item;
      if (!item) return 'missing';
      if (item.denied) return 'forbidden';
      dispatchSaveShare({ type: 'created', attempt, view: storedCopy(item.view) });
      return item.view;
    };
    const shareFail = (reason: Extract<Result<never>, { ok: false }>['reason']) => reason === 'unavailable' ? m('savedViewRetryLater') : fail(reason);
    const noCopy = (why: 'missing' | 'forbidden' | 'unavailable') => why === 'missing' ? m('savedViewGone', { name: made.name }) : m('savedViewSharingUnread', { name: made.name, reason: shareFail(why) });
    /**
     * Takes the answer of a write to the stored view: the copy that holds what was asked for, or `null` when the attempt is over or the step stays and the picker says why.
     * Only an `ok` is final. A write that reads as refused can have been applied, or have met another tab's (#2046, #4799, #4803), so after it the store is asked and
     * what it holds is what is said. A retry goes at the version just read. `already` is what this confirm did before the write.
     * A rejection above the version the write went at answers a request that was submitted since, so that request did not fail.
     */
    const written = async ({ id, version }: { id: string; version: number }, write: (at: { expectedVersion: number }) => Promise<Result<SavedViewEntry>>, { applied, failed, already = '' }: { applied: (view: SavedView) => boolean; failed: 'savedViewSavedShareFailed' | 'savedViewSavedRequestFailed' | 'savedViewPrivateFailed'; already?: string }): Promise<SavedView | null> => {
      const result = await write({ expectedVersion: version }).catch(() => NO_ANSWER);
      if (!isCurrentAttempt(attempt)) return null;
      if (result.ok) {
        dispatchSaveShare({ type: 'created', attempt, view: storedCopy(result.value.view) });
        return result.value.view;
      }
      const now = await look(id);
      if (!isCurrentAttempt(attempt)) return null;
      if (typeof now === 'string') stay(already, noCopy(now));
      // Exactly what the person asked for, whoever did it.
      else if (applied(now)) return now;
      else {
        const rejected = failed === 'savedViewSavedRequestFailed' && now.approval === 'rejected' && now.version > version;
        const outcome = rejected ? m('savedViewRequestRejected', { name: now.name }) : m(failed, { name: now.name, reason: shareFail(result.reason) });
        stay(already, isPublished(now) ? '' : outcome, sharingText(now, { afterShare: failed !== 'savedViewPrivateFailed' }));
      }
      return null;
    };
    /** «나만» over a view that an earlier confirm stored: that confirm can have shared it although its answer was lost (#4799). */
    const keepPrivate = async (id: string): Promise<boolean> => {
      const found = await look(id);
      if (!isCurrentAttempt(attempt)) return false;
      if (typeof found === 'string') return stay(noCopy(found));
      if (onlyMine(found)) return finish(m('savedViewSavedAs', { name: made.name }));
      const fact = sharingText(found);
      if (isPublished(found)) return stay(fact);
      const message = [fact, found.approval === 'pending' ? m('savedViewMakePrivateWithdraws') : ''].filter(Boolean).join(' ');
      const agreed = await new Promise<boolean>(resolve => { setPrivateAsk({ open: true, attempt, message, picker, resolve }); });
      if (!isCurrentAttempt(attempt)) return false;
      if (!agreed) return stay(m('savedViewPrivateUnchanged'), fact);
      if (views.readSaveBlocks().length > 0) return false;
      // Each write goes at the version of the answer before it, so the «yes» covers only the copy it was asked about. A copy read after a lost answer comes back
      // only when it is private already, and then nothing is left to write.
      let view: SavedView | null = found;
      let already = '';
      if (view.approval === 'pending') {
        view = await written(view, at => views.withdraw(id, at), { applied: onlyMine, failed: 'savedViewPrivateFailed' });
        already = m('savedViewRequestWithdrawn');
      }
      if (view && view.visibility.kind !== 'private') {
        view = await written(view, at => views.setVisibility(id, { kind: 'private' }, at), { applied: onlyMine, failed: 'savedViewPrivateFailed', already });
      }
      return view !== null && finish(m('savedViewNowPrivate', { name: view.name }));
    };
    let savedView: SavedView | null = null;
    if (!created) {
      const saved = await saving.saveAs({ name: made.name, kind: made.unit, myMenu: made.myMenu, isCurrent: () => isCurrentAttempt(attempt) }).catch(() => NO_ANSWER);
      if (!isCurrentAttempt(attempt)) return false;
      if (!saved.ok) {
        if ('code' in saved) return saved.code === 'save-unknown' ? stay(m('savedViewSaveUnknown')) : false;
        if (saved.reason === 'invalid' && saved.detail === 'not-found') return stay(m('savedViewGone', { name: made.name }));
        return stay(m('savedViewSaveFailed', { name: made.name, reason: fail(saved.reason) }));
      }
      savedView = saved.value.view;
      created = storedCopy(savedView);
      dispatchSaveShare({ type: 'created', attempt, view: created });
    }
    const { id } = created;
    if (draft.mode === 'private') return sharing.created || (savedView !== null && !onlyMine(savedView)) ? keepPrivate(id) : finish(m('savedViewSavedAs', { name: made.name }));
    if (views.readSaveBlocks().length > 0) return false;
    const official = draft.mode === 'official';
    const visibility: ViewVisibility = draft.mode === 'people' ? { kind: 'people', userIds: draft.people.map(p => p.userId) } : { kind: 'groups', groupIds: [...draft.groupIds] };
    const shared = await written(created, at => official ? views.requestOfficial(id, at) : views.setVisibility(id, visibility, at), { applied: now => shareApplied(now, official, visibility), failed: official ? 'savedViewSavedRequestFailed' : 'savedViewSavedShareFailed' });
    if (!shared) return false;
    const { name } = shared;
    return official ? finish(m('savedViewSavedOfficialRequested', { name })) : finish(m('savedViewSavedShared', { name }), shared.approval === 'pending' ? m('savedViewNowRequested', { name }) : '');
  };

  const migrate = async (id: string) => {
    const item = entriesOf(items).find(entry => entry.view.id === id);
    const diagnosis = diagnoses[id];
    if (!item || diagnosis?.status !== 'stale' || !diagnosis.migration) return;
    let next: SavedView;
    try { next = diagnosis.migration.apply(); } catch { report({ ok: false, reason: 'unavailable' }, ''); return; }
    const done = m('savedViewMigrated', { name: item.view.name });
    // The migration reads unreadable panels as `null`, so they are left as stored (#4493).
    const patch = next.kind === 'menu-view' ? { menuSchemaVersion: support.menuSchemaVersion, context: next.context, page: next.page, chartOptions: next.chartOptions, layout: next.layout, ...(item.view.kind === 'menu-view' && item.view.panelsUnreadable ? {} : { panels: next.panels }), ...(next.tables === undefined ? {} : { tables: next.tables }) } : { context: next.context };
    report(await views.update(id, patch, { expectedVersion: item.view.version }), done);
  };

  // Context keys read as Korean condition names; a menu-declared page key has no shared label and stays as declared.
  const excluded = views.unsupported.map(item => item.kind === 'context' ? keyText([item.key]) : item.key);
  const panelCount = (view: SavedView) => view.kind === 'menu-view' && !view.panelsUnreadable
    ? view.panels?.instances?.length ?? 0 : 0;
  const panels = selected ? panelCount(selected.view) : 0;
  const scoped = views.scopeExcluded;
  const contextLabel = (key: string) => Object.hasOwn(CONTEXT_LABELS, key) ? tx(CONTEXT_LABELS[key as keyof typeof CONTEXT_LABELS]) : panelText(key);
  const scopeExcludedKeys = !scoped ? '' : [...new Set(
    scoped.contextKeys || scoped.pageKeys || scoped.panelKeys
      ? [...(scoped.contextKeys ?? []).map(contextLabel), ...(scoped.pageKeys ?? []).map(panelText), ...(scoped.panelKeys ?? []).map(panelText)]
      : scoped.keys.map(key => (scoped.panelKeys ?? []).includes(key) ? panelText(key) : contextLabel(key)),
  )].join(', ');
  // The unsupported list and the other-Scope list stay apart: one is the menu's limit, the other a rule of the Scope (#2175).
  const scopeNote = scoped ? m('savedViewScopeExcluded', { keys: scopeExcludedKeys }) : '';
  // The saved Scope is named only when the viewer's own Scope list has it; a shared viewer gets no raw id of a Scope they hold no grant for (#2175).
  const scopeName = (id: string) => host.session.scopes.find(option => option.id === id)?.label ?? null;
  const savedIn = scoped ? scopeName(scoped.savedScopeId) : null;
  const scopeFull = scoped ? (savedIn === null ? m('savedViewScopeExcludedOther', { keys: scopeExcludedKeys }) : m('savedViewScopeExcludedFull', { scope: savedIn, keys: scopeExcludedKeys })) : '';
  const note = (excluded.length > 0 || panels > 0 || scoped)
    ? [panels > 0 ? m('savedViewPanelCount', { count: panels }) : '', excluded.length > 0 ? m('savedViewExcludedKeys', { keys: excluded.join(', ') }) : '', scopeNote].filter(Boolean).join(' · ')
    : '';
  const noteTitle = [note, scopeFull].filter(Boolean).join('\n');
  const noteText = note && <span role="status" className="break-words text-xs text-text-secondary" title={noteTitle}>{note}</span>;
  const deleteView = (id: string) => {
    const item = entriesOf(items).find(entry => entry.view.id === id);
    if (!item) return;
    void runDelete(id, {
      fingerprint: JSON.stringify([id, item.view.version]),
      send: async idempotencyKey => {
        const result = await views.remove(id, { idempotencyKey });
        if (!result.ok) toast(fail(result.reason), { tone: 'warning' });
        return savedViewDeleteResponse(result);
      },
      success: m('savedViewDeleted'),
      undo: ({ data: receipt }) => {
        if (receipt === null) return undefined;
        let notRestored = 0;
        return {
          done: () => notRestored > 0 ? m('savedViewPartiallyRestored', { count: notRestored }) : m('savedViewRestored'),
          run: async () => {
            const result = await views.restore(id, { expectedVersion: receipt.version, idempotencyKey: randomUuidV4() });
            if (result.ok) {
              notRestored = result.value.notRestored;
              return result;
            }
            switch (result.reason) {
              case 'unavailable': throw new Error('Saved view restore not confirmed');
              case 'conflict': return { ...result, detail: m(result.detail === 'name-collision' ? 'savedViewRestoreNameCollision' : 'savedViewRestoreChanged') };
              case 'invalid': {
                const refusal = { ok: false, reason: result.reason } as const;
                return result.detail === 'not-found' ? { ...refusal, detail: m('savedViewRestoreMissing') } : refusal;
              }
              case 'forbidden': return { ...result, detail: m('savedViewRestoreForbidden') };
            }
          },
        };
      },
    });
  };

  const panelInstanceName = (instance: PanelInstance): string | null => {
    const { source } = instance;
    if (source.kind === 'declared') {
      const own = host.registry.panels(support.menuId).find(panel => panel.id === source.panel);
      if (own) return tx(own.title);
      const lent = host.registry.lentPanels(support.menuId).find(entry => entry.binding.source === source.panel);
      if (lent) return tx(lent.source.title);
      return null;
    }
    const read = readChartPanel(host.route?.menu.chartFields, instance, permission => host.can(permission));
    return read.status === 'ok' ? tx(read.title) : null;
  };
  const formatPanelList = (instances: readonly PanelInstance[]): string => {
    if (instances.length <= 3) {
      const names = instances.map(panelInstanceName);
      if (names.every((name): name is string => name !== null && name.trim() !== '')) return names.join(', ');
    }
    return m('savedViewPanelListCount', { count: instances.length });
  };
  const newerCopy = overwriteAsk?.loss.newerCopy ?? null;
  const newerCopyMessage = !newerCopy ? '' : (() => {
    const parts: string[] = [];
    if (newerCopy.conditions) parts.push(m('savedViewNewerCopyConditions'));
    if (newerCopy.page) parts.push(m('savedViewNewerCopyPage'));
    if (newerCopy.tables) parts.push(m('savedViewNewerCopyTables'));
    if (newerCopy.changedPanels.length > 0) parts.push(m('savedViewNewerCopyPanels', { panels: formatPanelList(newerCopy.changedPanels) }));
    if (newerCopy.panelOrder) parts.push(m('savedViewNewerCopyPanelOrder'));
    return [
      m(newerCopy.changed ? 'savedViewNewerCopyLead' : 'savedViewOverwritePanelsLead', { name: newerCopy.name }),
      parts.length > 0 ? m('savedViewNewerCopyReplaced', { parts: parts.join(', ') }) : '',
      newerCopy.removedPanels.length > 0 ? m('savedViewNewerCopyRemovedPanels', { panels: formatPanelList(newerCopy.removedPanels) }) : '',
    ].filter(Boolean).join(' ');
  })();
  const cross = overwriteAsk?.loss.crossScope ?? null;
  const unreadableLoss = overwriteAsk?.loss.unreadablePanels === true;
  // Context and screen page keys take this Scope's values; held panel sets do not, they are saved as the panels' inputs now are (#2862 R2862C-2 C5, #4764).
  const crossPanels = cross?.panelKeys ?? [];
  const crossContext = cross ? (cross.contextKeys ?? (cross.pageKeys ? [] : cross.keys.filter(key => !crossPanels.includes(key)))) : [];
  const crossPage = cross?.pageKeys ?? [];
  const crossScreenLabels = [...new Set([...crossContext.map(contextLabel), ...crossPage.map(panelText)])];
  const crossPanelLabels = [...new Set(crossPanels.map(panelText))];
  const crossScope = cross ? scopeName(cross.savedScopeId) : null;
  const crossScopeMessage = !cross ? '' : crossScreenLabels.length === 0
    ? (crossScope === null ? m('savedViewCrossScopePanelsOnlyOther', { keys: crossPanelLabels.join(', ') }) : m('savedViewCrossScopePanelsOnly', { scope: crossScope, keys: crossPanelLabels.join(', ') }))
    : [
      crossScope === null ? m('savedViewCrossScopeMessageOther', { keys: crossScreenLabels.join(', ') }) : m('savedViewCrossScopeMessage', { scope: crossScope, keys: crossScreenLabels.join(', ') }),
      crossPanelLabels.length ? m('savedViewCrossScopePanels', { keys: crossPanelLabels.join(', ') }) : '',
    ].filter(Boolean).join(' ');
  const overwriteMessage = [
    newerCopyMessage,
    crossScopeMessage,
    unreadableLoss ? m('savedViewUnreadablePanelsReplaced') : '',
    unreadableLoss && !cross ? m('savedViewUnreadablePanelsKeep') : '',
  ].filter(Boolean).join(' ');
  const overwriteTitle = m(cross ? 'savedViewCrossScopeTitle' : unreadableLoss ? 'savedViewUnreadablePanelsTitle' : newerCopy?.changed === false ? 'savedViewOverwriteTitle' : 'savedViewNewerCopyTitle');
  const overwriteConfirm = m(cross ? 'savedViewCrossScopeConfirm' : unreadableLoss ? 'savedViewUnreadablePanelsConfirm' : 'savedViewNewerCopyConfirm');
  const picker = external ? { open: external.active === 'view', onOpenChange: (open: boolean) => { if (!open) external.close(); }, anchorRef: external.anchorRef, note: noteText } : undefined;

  return <span ref={wrapper} className="inline-flex flex-wrap items-center gap-1">
    <ViewSelector
      picker={picker}
      views={items} currentId={selected?.view.id ?? null} current={selected} defaultId={views.defaultId} state={state} discardsChanges={discards} discardsPanels={views.unsavedPanels !== null} awaitsReopening={views.awaitsReopening}
      selectionDisabled={host.queryPolicy.autoApplyingDefault === true}
      selectionRequest={selectionRequest && {
        ...selectionRequest,
        onSelect: id => { void views.select(id, { via: 'my-menus' }).then(pickFailed); },
      }}
      loading={views.status === 'loading'} error={views.status === 'unavailable'} onRetry={views.refresh}
      groups={groups.entries.map(entry => ({ id: entry.group.id, name: entry.group.name }))} query={query} onQuery={setQuery} filter={filter} onFilter={setFilter} userId={userId} ownerLabel={ownerName} staleIds={staleIds} panelCount={panelCount}
      onSelect={id => { void views.select(id).then(pickFailed); }}
      onSave={() => saveCurrent()} onSaveAs={() => openSave()} onAskSwitch={askSwitch} saveTriggerRef={saveTrigger}
      saveBlock={saveBlock}
      onRevert={() => { void views.revertToSaved().then(pickFailed); }}
      onToggleMyMenu={store.listMyMenus ? async id => {
        const item = entriesOf(items).find(entry => entry.view.id === id);
        if (item?.view.kind !== 'menu-view' || !item.capabilities.canEdit) return;
        const result = await views.update(id, { myMenu: !item.view.myMenu }, { expectedVersion: item.view.version });
        if (!result.ok) toast(fail(result.reason), { tone: 'warning' });
      } : undefined}
      onMakeDefault={id => { void views.setDefault(id).then(result => report(result, id === null ? m('savedViewDefaultCleared') : m('savedViewDefaultSet'))); }}
      onDelete={deleteView}
      onRename={async (id, name) => {
        const item = entriesOf(items).find(entry => entry.view.id === id);
        // The row can leave the list while the dialog is open (a failed reread, lost access): the dialog keeps the draft and says so.
        if (!item) return { ok: false, reason: 'unavailable' };
        if (!item.capabilities.canEdit) return { ok: false, reason: 'forbidden' };
        // The stored name may already be the draft (another tab, a reread after a conflict): nothing to write, nothing to announce.
        if (item.view.name === name) return { ok: true, value: item };
        const result = await views.update(id, { name }, { expectedVersion: item.view.version });
        // Editing an official view makes a proposal: others see the new name only once it is approved.
        const proposed = result.ok && result.value.view.visibility.kind === 'official' && result.value.view.approval === 'pending';
        if (result.ok) toast(m(proposed ? 'savedViewRenameRequested' : 'savedViewRenamed', { name }));
        return result;
      }}
      onManage={() => setManageOpen(true)}
    />
    {!external && note && <span role="status" className="max-w-56 truncate text-xs text-text-secondary" title={noteTitle}>{note}</span>}
    <SaveViewDialog
      open={saveOpen} onOpenChange={next => { if (!next) closeSave(); }} units={choices.units} {...(updatable ? { updatable } : {})} initialMode="new"
      context={saving?.context ?? {}} hasDraft={unapplied} returnFocusRef={external?.anchorRef ?? saveTrigger}
      visibilityOptions={[{ value: 'private', label: m('savedViewVisibilityPrivate') }, { value: 'share', label: m('savedViewVisibilityShare'), hint: m('savedViewVisibilityShareHint') }]}
      showMyMenus={store.listMyMenus !== undefined}
      onSubmit={input => submit(dialogAttempt, input)}
      saveBlock={saveBlock}
      newMenuViewBlock={newMenuViewBlock}
    />
    <ShareTargetPicker
      lang={lang}
      open={shareOpen} onOpenChange={next => { if (!next && dialogAttempt !== null) dispatchSaveShare({ type: 'close-share', attempt: dialogAttempt }); }} value={{ mode: 'groups', people: [], groupIds: [] }}
      groups={{ ...groups, retry: () => setGroupTick(n => n + 1) }} currentUserId={userId} searchPeople={searchPeople}
      onCreateGroup={async input => withGroup(await views.createGroup(input, { personPresentation: true }))}
      onUpdateGroup={async (id, patch) => withGroup(await views.updateGroup(id, patch, { personPresentation: true }))} onConfirm={draft => confirmShare(dialogAttempt, draft)} confirmError={shareError}
      saveBlock={saveBlock}
    />
    <ViewManagement
      open={manageOpen} onOpenChange={next => { setManageOpen(next); if (!next) { reviewAttempt.current += 1; setReturnFocus(n => n + 1); } }} entries={items} diagnoses={diagnoses} requests={requests} currentUserId={userId} personName={ownerName} groupName={id => groupNames.get(id) ?? id}
      onOpenReview={openReview ? id => { void startReview(id); } : undefined}
      onDecide={async (id, decision, noteText, expectedVersion) => { return views.decide(id, decision, noteText, { expectedVersion }); }}
      onRevoke={async (id, expectedVersion) => { return views.revoke(id, { expectedVersion }); }}
      onMigrate={id => { void migrate(id); }}
    />
    <DirtyConfirmation
      open={overwriteAsk?.open === true && (overwriteAsk.attempt === null || (saveOpen && overwriteAsk.attempt === dialogAttempt))} onCancel={() => overwriteAsk?.resolve(false)} onConfirm={() => overwriteAsk?.resolve(true)}
      title={overwriteTitle}
      message={overwriteMessage}
      confirmLabel={overwriteConfirm} cancelLabel={t('cancel')}
      confirmBlock={saveBlock}
    />
    <DirtyConfirmation
      open={privateAsk?.open === true && privateAsk.attempt === dialogAttempt} onCancel={() => answerPrivate(false)} onConfirm={() => answerPrivate(true)}
      title={m('savedViewMakePrivateTitle')}
      message={privateAsk?.message ?? ''}
      confirmLabel={m('savedViewMakePrivateConfirm')} cancelLabel={t('cancel')}
      confirmBlock={saveBlock}
    />
    <DirtyConfirmation
      open={draftAsk !== null} onCancel={() => draftAsk?.(false)} onConfirm={() => draftAsk?.(true)}
      title={m('savedViewDraftTitle')}
      message={m('savedViewDraftMessage')}
      confirmLabel={m('savedViewDraftConfirm')} cancelLabel={t('cancel')}
      confirmBlock={saveBlock}
    />
  </span>;
}
