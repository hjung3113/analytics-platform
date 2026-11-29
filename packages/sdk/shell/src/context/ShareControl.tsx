import { ChevronDown, Link2 } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { SHARE_SNAPSHOT_ID_PATTERN, type ShareSnapshotIssued } from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { useHoldsPanels, useHostPlatform } from '@ap/kernel/host';
import { useCopyLink } from '@ap/components';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Input, Popover, PopoverAnchor, PopoverContent, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@ap/ui';
import { buildShareLink, type ShareLinkKind } from './shareLink';

const TEXT = {
  ko: {
    group: '링크 복사', conditions: '현재 조건 공유', menu: '메뉴 주소 복사', choose: '링크 복사 방식 선택',
    conditionsHelp: '적용된 조건의 링크를 복사합니다. 편집 중인 변경은 제외합니다.', menuHelp: '조건 없이 메뉴 주소만 복사합니다.',
    conditionsDone: '현재 적용된 조건의 링크를 복사했습니다. 편집 중인 변경은 제외됩니다.', held: '붙잡은 패널은 저장해야 전달됩니다.', menuDone: '조건 없는 메뉴 주소를 복사했습니다.',
    conditionsFailed: '현재 조건 링크를 복사하지 못했습니다.', menuFailed: '메뉴 주소를 복사하지 못했습니다.',
    tooLong: '조건 링크가 너무 길어 복사하지 못했습니다. 조건을 줄인 뒤 다시 시도하세요.',
    shortDone: '조건이 길어 짧은 링크로 복사했습니다. 공유한 시점의 조건이 고정되고, 30일 뒤 만료됩니다.',
    shortFailed: '짧은 링크를 만들지 못했습니다. 조건 링크도 너무 길어 복사하지 않았습니다. 잠시 뒤 다시 시도하세요.',
    serialize: '조건 링크를 만들지 못했습니다. 적용된 조건을 확인한 뒤 다시 시도하세요.',
    menuUnavailable: '메뉴 주소를 만들지 못했습니다. 화면 주소의 필수 값을 확인한 뒤 다시 시도하세요.',
    field: '복사할 링크', retry: '다시 시도', close: '닫기',
  },
  en: {
    group: 'Copy link', conditions: 'Share current conditions', menu: 'Copy menu address', choose: 'Choose link to copy',
    conditionsHelp: 'Copies a link to the applied conditions. Changes being edited are excluded.', menuHelp: 'Copies the menu address only, without conditions.',
    conditionsDone: 'Copied a link to the currently applied conditions. Changes being edited are excluded.', held: 'Held panels travel only in a saved view.', menuDone: 'Copied the menu address without conditions.',
    conditionsFailed: 'Could not copy the current conditions link.', menuFailed: 'Could not copy the menu address.',
    tooLong: 'The conditions link is too long to copy. Reduce the conditions and try again.',
    shortDone: 'The conditions were long, so a short link was copied. It keeps the conditions as shared and expires in 30 days.',
    shortFailed: 'Could not create a short link. The conditions link was too long to copy. Try again shortly.',
    serialize: 'Could not build the conditions link. Check the applied conditions and try again.',
    menuUnavailable: 'Could not build the menu address. Check the required values of this screen and try again.',
    field: 'Link to copy', retry: 'Retry', close: 'Close',
  },
} as const;

type CopyTarget =
  | { kind: ShareLinkKind; link: string }
  | { kind: 'short'; link: string; source: string };
type IssuedLinks = Map<string, ShareSnapshotIssued>;
type ShareOperation = { phase: 'idle' | 'busy'; issued: IssuedLinks } | { phase: 'released' };
const ShareSession = createContext<{
  issued: IssuedLinks;
  busy: boolean;
  active: () => boolean;
  run: (copy: () => Promise<void>) => Promise<void>;
} | null>(null);

/** Owns issuance across the controls of one bar, including the folded menu and the live actions popover. */
export function ShareControlSession({ children }: { children: ReactNode }) {
  const { global: { scopeId }, route, isCurrentGeneration, shareSnapshotStore } = useHostPlatform();
  const menuId = route?.menu.id;
  const [owner, setOwner] = useState(() => ({ isCurrentGeneration, shareSnapshotStore, scopeId, menuId, issued: new Map<string, ShareSnapshotIssued>() }));
  if (owner.isCurrentGeneration !== isCurrentGeneration || owner.shareSnapshotStore !== shareSnapshotStore
    || owner.scopeId !== scopeId || owner.menuId !== menuId) {
    setOwner({ isCurrentGeneration, shareSnapshotStore, scopeId, menuId, issued: new Map() });
  }
  const { issued } = owner;
  const operation = useRef<ShareOperation>({ phase: 'released' });
  const [busyFor, setBusyFor] = useState<IssuedLinks | null>(null);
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
  return <ShareSession.Provider value={{ issued, busy: busyFor === issued, active, run }}>{children}</ShareSession.Provider>;
}

/**
 * Share split button (kernel.md §11): the main button always copies the link to the APPLIED conditions, the menu adds the
 * menu-only address. Long conditions can be issued as a short link by the injected snapshot store.
 * `compact` only drops the icon — the conditions label stays visible (the live bar measures this width), and `align` anchors the menu to the group.
 */
export function ShareControl({ compact = false, align = 'end', overflowRef, renderOverflow }: {
  compact?: boolean;
  align?: 'start' | 'end';
  overflowRef?: RefObject<HTMLButtonElement | null>;
  renderOverflow?: (share: { label: string; description: string; busy: boolean; copy(): void }) => ReactNode;
}) {
  const { route, global, page, absoluteUrl, toast, shareSnapshotStore } = useHostPlatform();
  const { lang } = useI18n();
  const text = TEXT[lang];
  const id = useId();
  const session = useContext(ShareSession);
  if (!session) throw new Error('ShareControl requires ShareControlSession');
  const { issued, busy, active, run } = session;
  const [field, setField] = useState<{ target: CopyTarget; issued: IssuedLinks } | null>(null);
  const fallback = field?.issued === issued ? field.target : null;
  const conditionsOptions = { absolute: true, failureText: text.conditionsFailed };
  const copyConditions = useCopyLink(text.conditionsDone, conditionsOptions);
  // Held panel values never reach the address (ADR-0176), so the conditions link says how to pass them on (#2862).
  const copyConditionsHeld = useCopyLink(`${text.conditionsDone} ${text.held}`, conditionsOptions);
  const copyShort = useCopyLink(text.shortDone, conditionsOptions);
  const copyShortHeld = useCopyLink(`${text.shortDone} ${text.held}`, conditionsOptions);
  const holdsPanels = useHoldsPanels();
  const copyMenu = useCopyLink(text.menuDone, { absolute: true, failureText: text.menuFailed });

  const origin = useRef<'main' | 'chevron'>('main');
  const mainRef = useRef<HTMLButtonElement>(null);
  const chevronRef = useRef<HTMLButtonElement>(null);
  const current = fallback ? buildShareLink({ kind: fallback.kind === 'menu' ? 'menu' : 'conditions', route, global, page, absoluteUrl }) : null;
  // The field must always equal what Retry copies: once the applied state moves on, the retained link is obsolete and the fallback closes.
  const matches = fallback?.kind === 'short'
    ? current && !current.ok && current.reason === 'too-long' && current.appHref === fallback.source
    : current?.ok && current.href === fallback?.link;
  const stale = field !== null && !matches;
  useEffect(() => { if (stale) setField(null); }, [stale]);

  const shortTarget = async (menuId: string, source: string): Promise<CopyTarget | null> => {
    if (!shareSnapshotStore) return null;
    const cached = issued.get(source);
    if (cached && cached.expiresAt > Date.now()) return { kind: 'short', link: absoluteUrl(`/share/${cached.id}`), source };

    issued.delete(source);
    try {
      const result = await shareSnapshotStore.issue({ menuId, href: source });
      if (!active() || !result.ok) return null;
      const { id, expiresAt } = result.value;
      if (typeof id !== 'string' || !SHARE_SNAPSHOT_ID_PATTERN.test(id) || !Number.isSafeInteger(expiresAt)) return null;
      const link = absoluteUrl(`/share/${id}`);
      issued.set(source, { id, expiresAt });
      return { kind: 'short', link, source };
    } catch {
      // A host port can reject; the caller surfaces the same issuance warning as a returned failure.
      return null;
    }
  };

  const copyTarget = async (target: CopyTarget) => {
    let copy;
    switch (target.kind) {
      case 'menu': copy = copyMenu; break;
      case 'conditions': copy = holdsPanels() ? copyConditionsHeld : copyConditions; break;
      case 'short': copy = holdsPanels() ? copyShortHeld : copyShort; break;
    }
    if (!await copy(target.link) && active()) setField({ target, issued });
  };

  const share = (kind: ShareLinkKind, from: 'main' | 'chevron') => run(async () => {
    origin.current = from;
    setField(null);
    const built = buildShareLink({ kind, route, global, page, absoluteUrl });
    if (built.ok) {
      await copyTarget({ kind, link: built.href });
    } else if (built.reason === 'too-long') {
      if (!route || !shareSnapshotStore || kind !== 'conditions') {
        toast(text.tooLong, { tone: 'warning' });
        return;
      }
      const target = await shortTarget(route.menu.id, built.appHref);
      if (!active()) return;
      if (target) await copyTarget(target);
      else toast(text.shortFailed, { tone: 'warning' });
    } else {
      toast(kind === 'conditions' ? text.serialize : text.menuUnavailable, { tone: 'warning' });
    }
  });

  const conditionsHelpId = `${id}-conditions-help`;
  const menuHelpId = `${id}-menu-help`;
  return <TooltipProvider>
    <Popover open={fallback !== null && !stale} onOpenChange={open => { if (!open) setField(null); }}>
      {renderOverflow && overflowRef ? <>
        <PopoverAnchor virtualRef={overflowRef} />
        {renderOverflow({ label: text.conditions, description: text.conditionsHelp, busy, copy: () => void share('conditions', 'main') })}
      </> : <PopoverAnchor asChild>
        <span role="group" aria-label={text.group} className="flex items-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button ref={mainRef} type="button" variant="secondary" size="toolbar" aria-describedby={conditionsHelpId} aria-disabled={busy || undefined} onClick={() => void share('conditions', 'main')}>
                {!compact && <Link2 className="size-3.5" aria-hidden />}{text.conditions}
              </Button>
            </TooltipTrigger>
            <TooltipContent size="sm">{text.conditionsHelp}</TooltipContent>
          </Tooltip>
          <span id={conditionsHelpId} className="sr-only">{text.conditionsHelp}</span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button ref={chevronRef} type="button" variant="secondary" size="toolbar" aria-label={text.choose} aria-disabled={busy || undefined}><ChevronDown className="size-3.5" aria-hidden /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align={align} collisionPadding={8}>
              <DropdownMenuItem aria-describedby={conditionsHelpId} onSelect={() => void share('conditions', 'chevron')}>
                <span className="grid gap-0.5"><span>{text.conditions}</span><span aria-hidden className="text-xs text-text-secondary">{text.conditionsHelp}</span></span>
              </DropdownMenuItem>
              <DropdownMenuItem aria-describedby={menuHelpId} onSelect={() => void share('menu', 'chevron')}>
                <span className="grid gap-0.5"><span>{text.menu}</span><span id={menuHelpId} aria-hidden className="text-xs text-text-secondary">{text.menuHelp}</span></span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </PopoverAnchor>}
      {/* The menu returns focus to the chevron as it closes; that must not dismiss the fallback it just opened. */}
      <PopoverContent align={align} collisionPadding={8} className="w-80" onFocusOutside={event => event.preventDefault()} onCloseAutoFocus={event => { event.preventDefault(); (overflowRef ?? (origin.current === 'main' ? mainRef : chevronRef)).current?.focus(); }} role="dialog" aria-label={fallback?.kind === 'menu' ? text.menuFailed : text.conditionsFailed}>
        <div className="grid gap-2">
        <p className="text-sm">{fallback?.kind === 'menu' ? text.menuFailed : text.conditionsFailed}</p>
        <Input readOnly aria-label={text.field} value={fallback?.link ?? ''} onFocus={event => event.currentTarget.select()} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" size="toolbar" onClick={() => setField(null)}>{text.close}</Button>
          <Button type="button" size="toolbar" onClick={() => {
            if (!fallback || stale) return;
            void run(async () => { setField(null); await copyTarget(fallback); });
          }}>{text.retry}</Button>
        </div>
        </div>
      </PopoverContent>
    </Popover>
  </TooltipProvider>;
}
