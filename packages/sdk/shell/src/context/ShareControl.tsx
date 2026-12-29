import { ChevronDown, Link2, Loader2 } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { SHARE_SNAPSHOT_ID_PATTERN, type ShareSnapshotIssued } from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { useHoldsPanels, useHostPlatformSelector, useScreenPlace } from '@ap/kernel/host';
import { useCopyLink } from '@ap/components';
import { Button, copyText, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Input, isFocusUnclaimed, Popover, PopoverAnchor, PopoverContent, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@ap/ui';
import { useLatestRef } from '../latestRef';
import { MeasuringContext } from './ContextBarLayout';
import { buildShareLink, type ShareLinkKind } from './shareLink';

const TEXT = {
  ko: {
    group: '링크 복사', conditions: '현재 조건 공유', menu: '메뉴 주소 복사', choose: '링크 복사 방식 선택',
    conditionsHelp: '적용된 조건의 링크를 복사합니다. 편집 중인 변경은 제외합니다.', menuHelp: '조건 없이 메뉴 주소만 복사합니다.',
    paneConditionsHelp: '선택한 칸의 화면과 적용된 조건을 담은 링크를 복사합니다. 보드 배치와 편집 중인 변경은 빠집니다.',
    paneConditionsDone: '선택한 칸의 화면과 적용된 조건을 담은 링크를 복사했습니다. 보드 배치와 편집 중인 변경은 빠집니다.',
    paneShortDone: '선택한 칸의 화면 링크입니다.',
    conditionsDone: '현재 적용된 조건의 링크를 복사했습니다. 편집 중인 변경은 제외됩니다.', held: '선택 유지 중인 패널은 저장해야 전달됩니다.', menuDone: '조건 없는 메뉴 주소를 복사했습니다.',
    conditionsFailed: '현재 조건 링크를 복사하지 못했습니다.', menuFailed: '메뉴 주소를 복사하지 못했습니다.',
    address: '주소 복사', addressHelp: '현재 화면의 적용 주소를 복사합니다.', addressDone: '주소를 복사했습니다.',
    addressFailed: '주소를 복사하지 못했습니다.', addressPending: '주소를 저장하는 중입니다…',
    tooLong: '조건 링크가 너무 길어 복사하지 못했습니다. 조건을 줄인 뒤 다시 시도하세요.',
    shortDone: (days: number) => `조건이 길어 짧은 링크로 복사했습니다. 공유한 시점의 조건이 고정되고, ${days}일 뒤 만료됩니다.`,
    shortExpired: '짧은 링크가 만료되었습니다. 현재 조건 공유를 다시 선택해 새 링크를 복사하세요.',
    shortExpiredFailed: '짧은 링크를 복사하지 못했고, 그사이 링크가 만료되었습니다. 다시 시도를 누르면 새 링크를 복사합니다.',
    shortFailed: '짧은 링크를 만들지 못했습니다. 조건 링크도 너무 길어 복사하지 않았습니다. 잠시 뒤 다시 시도하세요.',
    serialize: '조건 링크를 만들지 못했습니다. 적용된 조건을 확인한 뒤 다시 시도하세요.',
    menuUnavailable: '메뉴 주소를 만들지 못했습니다. 화면 주소의 필수 값을 확인한 뒤 다시 시도하세요.',
    issuing: '짧은 링크를 만드는 중입니다…',
    field: '복사할 링크', retry: '다시 시도', close: '닫기',
  },
  en: {
    group: 'Copy link', conditions: 'Share current conditions', menu: 'Copy menu address', choose: 'Choose link to copy',
    conditionsHelp: 'Copies a link to the applied conditions. Changes being edited are excluded.', menuHelp: 'Copies the menu address only, without conditions.',
    paneConditionsHelp: 'Copies a link to the selected pane’s screen and applied conditions. Board layout and draft changes are excluded.',
    paneConditionsDone: 'Copied a link to the selected pane’s screen and applied conditions. Board layout and draft changes are excluded.',
    paneShortDone: 'This link opens the selected pane’s screen.',
    conditionsDone: 'Copied a link to the currently applied conditions. Changes being edited are excluded.', held: 'Held panels travel only in a saved view.', menuDone: 'Copied the menu address without conditions.',
    conditionsFailed: 'Could not copy the current conditions link.', menuFailed: 'Could not copy the menu address.',
    address: 'Copy address', addressHelp: 'Copies the address with the applied conditions.', addressDone: 'Copied the address.',
    addressFailed: 'Could not copy the address.', addressPending: 'Saving the address…',
    tooLong: 'The conditions link is too long to copy. Reduce the conditions and try again.',
    shortDone: (days: number) => `The conditions were long, so a short link was copied. It keeps the conditions as shared and expires in ${days} ${days === 1 ? 'day' : 'days'}.`,
    shortExpired: 'The short link has expired. Choose Share current conditions again to copy a new link.',
    shortExpiredFailed: 'Could not copy the short link, and it has expired since. Choose Retry to copy a new link.',
    shortFailed: 'Could not create a short link. The conditions link was too long to copy. Try again shortly.',
    serialize: 'Could not build the conditions link. Check the applied conditions and try again.',
    menuUnavailable: 'Could not build the menu address. Check the required values of this screen and try again.',
    issuing: 'Creating a short link…',
    field: 'Link to copy', retry: 'Retry', close: 'Close',
  },
} as const;

const DAY_MS = 24 * 60 * 60 * 1_000;
type ShortCopyTarget = { kind: 'short'; link: string; source: string; expiresAt: number };
type AddressCopy = { source: string; ensureStored: () => Promise<string> };
type AddressCopyTarget = { kind: 'address'; address: AddressCopy; link?: string };
type CopyTarget =
  | { kind: ShareLinkKind; link: string }
  | ShortCopyTarget
  | AddressCopyTarget;
type CopyKind = ShareLinkKind | 'address';
type IssuedLinks = Map<string, ShareSnapshotIssued>;
type ShareOperation = { phase: 'idle' | 'busy'; issued: IssuedLinks } | { phase: 'released' };
const ShareSession = createContext<{
  busy: boolean;
  /** The trigger that started the request may already be gone. */
  issuing: boolean;
  canCopyAddress: boolean;
  conditionsHelp: string;
  fallback: CopyTarget | null;
  share: (kind: CopyKind) => Promise<void>;
  close: () => void;
  retry: () => Promise<void>;
} | null>(null);

function useShareControlSession() {
  const session = useContext(ShareSession);
  if (!session) throw new Error('ShareControl requires ShareControlSession');
  return session;
}

function matchesCopyTarget(target: CopyTarget, inputs: Omit<Parameters<typeof buildShareLink>[0], 'kind'> & { address: AddressCopy | null }) {
  if (target.kind === 'address') return target.address.source === inputs.address?.source && target.address.ensureStored === inputs.address.ensureStored;
  const current = buildShareLink({ ...inputs, kind: target.kind === 'menu' ? 'menu' : 'conditions' });
  return target.kind === 'short'
    ? !current.ok && current.reason === 'too-long' && current.appHref === target.source
    : current.ok && current.href === target.link;
}

/** Owns issuance across the controls of one bar, including the folded menu and the live actions popover. */
export function ShareControlSession({ children }: { children: ReactNode }) {
  const { global, route, page, url, screenMode, addressStateMode, ensureAddressStored, absoluteUrl, toast, isCurrentGeneration, shareSnapshotStore } = useHostPlatformSelector(({ global, route, page, url, screenMode, addressStateMode, ensureAddressStored, absoluteUrl, toast, isCurrentGeneration, shareSnapshotStore }) => ({ global, route, page, url, screenMode, addressStateMode, ensureAddressStored, absoluteUrl, toast, isCurrentGeneration, shareSnapshotStore }), 'shallow');
  const { scopeId } = global;
  const menuId = route?.menu.id;
  const [owner, setOwner] = useState(() => ({ isCurrentGeneration, shareSnapshotStore, scopeId, menuId, issued: new Map<string, ShareSnapshotIssued>() }));
  if (owner.isCurrentGeneration !== isCurrentGeneration || owner.shareSnapshotStore !== shareSnapshotStore
    || owner.scopeId !== scopeId || owner.menuId !== menuId) {
    setOwner({ isCurrentGeneration, shareSnapshotStore, scopeId, menuId, issued: new Map() });
  }
  const { issued } = owner;
  const operation = useRef<ShareOperation>({ phase: 'released' });
  const [busyFor, setBusyFor] = useState<IssuedLinks | null>(null);
  const [issuingFor, setIssuingFor] = useState<{ issued: IssuedLinks; kind: 'short' | 'address' } | null>(null);
  const finishIssuing = () => setIssuingFor(current => current?.issued === issued ? null : current);
  useLayoutEffect(() => {
    operation.current = { phase: 'idle', issued };
    return () => { operation.current = { phase: 'released' }; issued.clear(); };
  }, [issued]);
  const active = () => operation.current.phase !== 'released' && operation.current.issued === issued && isCurrentGeneration();
  const run = async (copy: () => Promise<void>) => {
    const ready = operation.current;
    if (ready.phase !== 'idle' || !active()) return;
    const pending = { phase: 'busy' as const, issued };
    operation.current = pending;
    setBusyFor(issued);
    try { await copy(); }
    finally {
      if (operation.current === pending) {
        operation.current = ready;
        setBusyFor(null);
      }
    }
  };
  const { lang } = useI18n();
  const text = TEXT[lang];
  const place = useScreenPlace();
  // A board pane shares «the selected pane»; the screen beside the first one is a screen of its own and says what any screen says.
  const inPane = place === 'pane';
  const conditionsHelp = inPane ? text.paneConditionsHelp : text.conditionsHelp;
  const conditionsDone = inPane ? text.paneConditionsDone : text.conditionsDone;
  const address = screenMode === 'main' && addressStateMode && route && ensureAddressStored && url.includes('?') ? { source: url, ensureStored: ensureAddressStored } : null;
  const inputs = { route, global, page, absoluteUrl, address };
  const latest = useLatestRef(inputs);
  const [field, setField] = useState<{ target: CopyTarget; issued: IssuedLinks } | null>(null);
  // Retry copies the displayed link while valid. An owner or applied address change retires the retained link.
  const fallback = field?.issued === issued && matchesCopyTarget(field.target, inputs) ? field.target : null;
  const stale = field !== null && fallback === null;
  useEffect(() => { if (stale) setField(null); }, [stale]);
  const conditionsOptions = { absolute: true, failureText: text.conditionsFailed };
  const copyConditions = useCopyLink(conditionsDone, conditionsOptions);
  // Held panel values never reach the address (ADR-0176), so the conditions link says how to pass them on (#2862).
  const copyConditionsHeld = useCopyLink(`${conditionsDone} ${text.held}`, conditionsOptions);
  const holdsPanels = useHoldsPanels();
  const copyMenu = useCopyLink(text.menuDone, { absolute: true, failureText: text.menuFailed });
  const copyStoredAddress = useCopyLink(text.addressDone, { absolute: true, failureText: text.addressFailed });

  const shortTarget = async (menuId: string, source: string): Promise<ShortCopyTarget | null> => {
    if (!shareSnapshotStore) return null;
    const targetFor = ({ id, expiresAt }: ShareSnapshotIssued): ShortCopyTarget =>
      ({ kind: 'short', link: absoluteUrl(`/share/${id}`), source, expiresAt });
    const cached = issued.get(source);
    if (cached && cached.expiresAt > Date.now()) return targetFor(cached);

    issued.delete(source);
    setIssuingFor({ issued, kind: 'short' });
    try {
      const result = await shareSnapshotStore.issue({ menuId, href: source });
      if (!active() || !result.ok) return null;
      const { id, expiresAt } = result.value;
      if (typeof id !== 'string' || !SHARE_SNAPSHOT_ID_PATTERN.test(id) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null;
      const target = targetFor({ id, expiresAt });
      issued.set(source, { id, expiresAt });
      return target;
    } catch {
      // A host port can reject; the caller surfaces the same issuance warning as a returned failure.
      return null;
    } finally {
      finishIssuing();
    }
  };

  const retainForRetry = (target: CopyTarget) => {
    if (active() && matchesCopyTarget(target, latest.current)) setField({ target, issued });
  };
  const copyTarget = async (target: CopyTarget) => {
    if (target.kind === 'address') {
      setIssuingFor({ issued, kind: 'address' });
      let link: string;
      try {
        link = await target.address.ensureStored();
      } catch {
        // An unacknowledged link cannot be offered in the fallback field.
        retainForRetry({ kind: 'address', address: target.address });
        return;
      } finally {
        finishIssuing();
      }
      if (active() && matchesCopyTarget(target, latest.current) && !await copyStoredAddress(link)) {
        retainForRetry({ ...target, link });
      }
      return;
    }
    if (target.kind === 'short') {
      const held = holdsPanels();
      const copied = await copyText(target.link);
      if (!active()) return;
      const remainingMs = target.expiresAt - Date.now();
      if (!copied) {
        // A refused write keeps the field and its Retry (kernel.md §11); Retry renews a link that expired meanwhile.
        toast(remainingMs <= 0 ? text.shortExpiredFailed : text.conditionsFailed, { tone: 'warning' });
        retainForRetry(target);
      } else if (remainingMs <= 0) {
        toast(text.shortExpired, { tone: 'warning' });
      } else {
        const done = text.shortDone(Math.max(1, Math.round(remainingMs / DAY_MS)));
        const notice = inPane ? `${done} ${text.paneShortDone}` : done;
        toast(held ? `${notice} ${text.held}` : notice);
      }
      return;
    }
    const held = target.kind === 'conditions' && holdsPanels();
    const copyConditionsLink = held ? copyConditionsHeld : copyConditions;
    const copy = target.kind === 'menu' ? copyMenu : copyConditionsLink;
    if (!await copy(target.link)) retainForRetry(target);
  };
  const shareShort = async (menuId: string, source: string) => {
    const target = await shortTarget(menuId, source);
    if (!active()) return;
    if (target) await copyTarget(target);
    else toast(text.shortFailed, { tone: 'warning' });
  };

  const share = (kind: CopyKind) => run(async () => {
    setField(null);
    if (kind === 'address') {
      if (address) await copyTarget({ kind, address });
      return;
    }
    const built = buildShareLink({ ...inputs, kind });
    if (built.ok) {
      await copyTarget({ kind, link: built.href });
    } else if (built.reason === 'too-long') {
      if (!route || !shareSnapshotStore || kind !== 'conditions') {
        toast(text.tooLong, { tone: 'warning' });
        return;
      }
      await shareShort(route.menu.id, built.appHref);
    } else {
      toast(kind === 'conditions' ? text.serialize : text.menuUnavailable, { tone: 'warning' });
    }
  });
  const retry = () => run(async () => {
    if (!fallback) return;
    setField(null);
    if (fallback.kind === 'short' && fallback.expiresAt <= Date.now()) {
      if (route) await shareShort(route.menu.id, fallback.source);
      return;
    }
    await copyTarget(fallback);
  });
  const pending = issuingFor?.issued === issued ? issuingFor.kind : null;
  const issuing = pending !== null;
  return <ShareSession.Provider value={{ busy: busyFor === issued, issuing, canCopyAddress: address !== null, conditionsHelp, fallback, share, close: () => setField(null), retry }}>
    {children}
    {/* Stays mounted outside the folded menu and the actions popover, which close on the click that starts issuing.
        Portalled to the body like the QueryBar status region, so a modal's hideOthers never mutes it or reshapes what it hides. */}
    {typeof document !== 'undefined' && createPortal(<span aria-live="polite" data-share-issuing-status className="sr-only">{pending === 'address' ? text.addressPending : pending === 'short' && text.issuing}</span>, document.body)}
  </ShareSession.Provider>;
}

/** Whether this bar's share session is waiting for a link; false outside a session. */
export function useShareIssuing() {
  return useContext(ShareSession)?.issuing ?? false;
}

/** Swaps a share trigger's icon for a spinner of the same size while a short link is issued. */
export function ShareIssuingIcon({ className = 'size-4', children }: { className?: string; children: ReactElement }) {
  return useShareIssuing()
    ? <Loader2 className={`${className} animate-spin`} aria-hidden />
    : children;
}

/** The main button copies applied conditions (kernel.md §11). The menu adds the menu-only address. */
export function ShareControl({ compact = false, align = 'end', overflowRef, renderOverflow, fallbackAtActions = false }: {
  compact?: boolean;
  align?: 'start' | 'end';
  overflowRef?: RefObject<HTMLButtonElement | null>;
  renderOverflow?: (share: { label: string; description: string; busy: boolean; issuing: boolean; copy(): void; addressItem: ReactElement | null }) => ReactElement;
  fallbackAtActions?: boolean;
}) {
  const { lang } = useI18n();
  const text = TEXT[lang];
  const id = useId();
  const { busy, issuing, canCopyAddress, conditionsHelp, share } = useShareControlSession();
  const measuring = useContext(MeasuringContext);
  const origin = useRef<'main' | 'chevron'>('main');
  const mainRef = useRef<HTMLButtonElement>(null);
  const chevronRef = useRef<HTMLButtonElement>(null);
  const copyFrom = (kind: CopyKind, from: 'main' | 'chevron') => {
    if (busy || measuring) return;
    origin.current = from;
    void share(kind);
  };
  const conditionsHelpId = `${id}-conditions-help`;
  const menuHelpId = `${id}-menu-help`;
  const addressItem = canCopyAddress ? <DropdownMenuItem disabled={busy} aria-description={text.addressHelp} onSelect={() => copyFrom('address', 'chevron')}>
    {text.address}
  </DropdownMenuItem> : null;
  const control = renderOverflow && overflowRef
    ? renderOverflow({ label: text.conditions, description: conditionsHelp, busy, issuing, copy: () => copyFrom('conditions', 'main'), addressItem })
    : <span role="group" aria-label={text.group} className="flex items-center">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button ref={mainRef} type="button" variant="secondary" size="toolbar" className={compact ? 'relative' : undefined} aria-describedby={conditionsHelpId}
            aria-disabled={busy || undefined} aria-busy={issuing || undefined} onClick={() => copyFrom('conditions', 'main')}>
            {/* The label keeps its width while issuing: the full button swaps the link icon, the compact one overlays the spinner. */}
            {!compact && <ShareIssuingIcon className="size-3.5"><Link2 className="size-3.5" aria-hidden /></ShareIssuingIcon>}
            <span className={compact && issuing ? 'opacity-0' : undefined}>{text.conditions}</span>
            {compact && issuing && <span aria-hidden className="absolute inset-0 grid place-items-center">
              <Loader2 className="size-3.5 animate-spin" />
            </span>}
          </Button>
        </TooltipTrigger>
        <TooltipContent size="sm">{conditionsHelp}</TooltipContent>
      </Tooltip>
      <span id={conditionsHelpId} className="sr-only">{conditionsHelp}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={chevronRef} type="button" variant="secondary" size="toolbar" aria-label={text.choose} aria-disabled={busy || undefined}><ChevronDown className="size-3.5" aria-hidden /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} collisionPadding={8}>
          <DropdownMenuItem aria-describedby={conditionsHelpId} onSelect={() => copyFrom('conditions', 'chevron')}>
            <span className="grid gap-0.5"><span>{text.conditions}</span><span aria-hidden className="text-xs text-text-secondary">{conditionsHelp}</span></span>
          </DropdownMenuItem>
          {addressItem}
          <DropdownMenuItem aria-describedby={menuHelpId} onSelect={() => copyFrom('menu', 'chevron')}>
            <span className="grid gap-0.5"><span>{text.menu}</span><span id={menuHelpId} aria-hidden className="text-xs text-text-secondary">{text.menuHelp}</span></span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>;
  return <TooltipProvider>{measuring || fallbackAtActions ? control : <ShareFallback align={align} anchorRef={overflowRef}
    restoreFocus={() => (origin.current === 'main' ? mainRef : chevronRef).current?.focus()}>{control}</ShareFallback>}</TooltipProvider>;
}

/** The sole visible field for the bar. Its anchor can remain mounted outside the live actions popover. */
export function ShareFallback({ align = 'end', anchorRef, restoreFocus, children }: {
  align?: 'start' | 'end';
  anchorRef?: RefObject<HTMLButtonElement | null>;
  restoreFocus?: () => void;
  children: ReactElement;
}) {
  const { lang } = useI18n();
  const text = TEXT[lang];
  const { fallback, close, retry } = useShareControlSession();
  const failures = { address: text.addressFailed, menu: text.menuFailed, conditions: text.conditionsFailed, short: text.conditionsFailed };
  const failureText = failures[fallback?.kind ?? 'conditions'];
  return <Popover open={fallback !== null} onOpenChange={open => { if (!open) close(); }}>
    {anchorRef ? <><PopoverAnchor virtualRef={anchorRef} />{children}</> : <PopoverAnchor asChild>{children}</PopoverAnchor>}
    {/* The menu returns focus to the chevron as it closes; that must not dismiss the fallback it just opened. */}
    <PopoverContent align={align} collisionPadding={8} className="w-80" onFocusOutside={event => event.preventDefault()}
      onCloseAutoFocus={event => {
        event.preventDefault();
        if (!isFocusUnclaimed()) return;
        if (anchorRef) anchorRef.current?.focus();
        else restoreFocus?.();
      }} role="dialog" aria-label={failureText}>
      <div className="grid gap-2">
        <p className="text-sm">{failureText}</p>
        {fallback?.link && <Input readOnly aria-label={text.field} value={fallback.link} onFocus={event => event.currentTarget.select()} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" size="toolbar" onClick={close}>{text.close}</Button>
          <Button type="button" size="toolbar" onClick={() => void retry()}>{text.retry}</Button>
        </div>
      </div>
    </PopoverContent>
  </Popover>;
}
