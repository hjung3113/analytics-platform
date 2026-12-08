import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { latestBinding, layoutRevision } from '@eqv/core';
import { createBoardState, defaultEffectiveFrom, derivePublishPlan, dryRun, evaluateDrift, isBoardDirty, type BoardState, type DryRun, type SaveScope } from '@eqv/editor';
import { useI18n, useMenuQuery, useMessages, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { PlatformPage, QueryView } from '@ap/components';
import { Button, Callout, EmptyState, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, TooltipProvider } from '@ap/ui';
import { EQV_ONBOARDING_MENU_ID, LAYOUT_PUBLISH_PERMISSION, MAPPING_PUBLISH_PERMISSION, layoutRevisionsEndpoint, type FleetStatusCode } from '../../endpoints';
import {
  DEFAULT_STEP, FLEET_STATUS_LABEL, FLEET_STATUS_TONE, MARK_WORD, SAME_AS_LATEST, STEPS, isStep, publishBlockReason, publishHeaderReason, publishRightReason, stepMarks,
  windowHex, windowLabel, type StepKey,
} from '../../model/onboarding';
import { rowsOf, settled } from '../../model/query';
import { STUDIO_MESSAGES } from '../../messages';
import { useEquipment, type EquipmentData, type ReadNotice } from './useEquipment';
import { DataTab } from './DataTab';
import { InventoryTab } from './InventoryTab';
import { TemplateTab } from './TemplateTab';
import { MappingTab } from './MappingTab';
import { ValidateTab, PublishReview } from './ValidateTab';
import { DriftTab } from './DriftTab';

/** The dirty-guard line next to the shell's fixed consequence sentence (kernel §6.4). */
const GUARD_MESSAGE = '저장하지 않은 Mapping 변경이 있습니다.';
const NOTICE_STEPS: Partial<Record<ReadNotice[0], readonly StepKey[]>> = {
  onboardingBundledTemplates: ['template', 'mapping'],
  onboardingMappingVersion: ['mapping', 'validate', 'drift'],
  onboardingBaselineInventory: ['drift'],
  onboardingPinnedRevision: ['drift'],
};

function ReadNotices({ notices }: { notices: readonly ReadNotice[] }) {
  const m = useMessages(STUDIO_MESSAGES);
  if (notices.length === 0) return null;
  return <div className="max-h-40 shrink-0 space-y-2 overflow-auto px-4 py-2">
    {notices.map(([label, query, scope]) => (
      <QueryView key={scope ? `${label}-${scope}` : label} query={query} widgetName={m(label)} compact>{() => null}</QueryView>
    ))}
  </div>;
}

/** One equipment: crumbs and status in the header, the Sample Window selector, then one tab row of steps (advisor 3; ONBOARDING §1). */
export function EquipmentWorkspace({ equipmentId }: { equipmentId: string }) {
  const { pageParam, setPage, linkTo } = usePlatform();
  const { t } = useI18n();
  const rawStep = pageParam('step');
  const step: StepKey = rawStep !== null && isStep(rawStep) ? rawStep : DEFAULT_STEP;
  const windowKey = pageParam('window');
  const load = useEquipment(equipmentId, windowKey);
  const crumbs = [{ label: '설비 온보딩', href: linkTo(EQV_ONBOARDING_MENU_ID) }];
  const title = (status: FleetStatusCode | null, label: string | null = null) => <span className="flex min-w-0 items-center gap-2"><span className="truncate font-mono text-sm" title={equipmentId}>{equipmentId}</span>
    {label && <span className="truncate text-sm text-text-secondary" title={label}>{label}</span>}
    {status && <StatusBadge tone={FLEET_STATUS_TONE[status]}>{FLEET_STATUS_LABEL[status]}</StatusBadge>}</span>;
  if (load.kind === 'query-failure') {
    return <PlatformPage crumbs={crumbs} title={title(null)}><ReadNotices notices={load.readNotices} /></PlatformPage>;
  }
  if (load.kind !== 'ok') {
    return <PlatformPage crumbs={crumbs} title={title(null)}><div className="break-keep">
      {load.kind === 'loading' ? <p role="status" className="p-4 text-xs text-text-secondary">{t('loading')}</p>
        : load.kind === 'not-found' ? <EmptyState title="설비를 찾을 수 없습니다" action={<Button size="toolbar" variant="secondary" onClick={() => setPage({ equipment: null, step: null, window: null })}>Fleet으로 이동</Button>} />
          : load.kind === 'unknown-window' ? <EmptyState title="Sample Window를 찾을 수 없습니다" body="이 설비의 Sample Window를 선택하세요." action={<Button size="toolbar" variant="secondary" onClick={() => setPage({ window: null })}>가장 늦은 window 열기</Button>} />
            : <Callout tone="red" title={load.message} action={<Button size="toolbar" variant="secondary" onClick={load.retry}>다시 시도</Button>}>{null}</Callout>}
    </div></PlatformPage>;
  }
  // Everything below belongs to one Sample Window: a window change (a guarded push) starts over.
  return <Loaded key={load.data.window?.hash ?? 'none'} data={load.data} step={step} crumbs={crumbs} title={title} />;
}

type RuleVersions = EquipmentData['ruleVersions'];
const sameVersions = (a: RuleVersions, b: RuleVersions) => a.model === b.model && a.equipment === b.equipment;

type Computed = { input: object; run: DryRun; revision: string } | { input: object; error: string };

function Loaded({ data, step, crumbs, title }: { data: EquipmentData; step: StepKey; crumbs: { label: string; href: string }[]; title(status: FleetStatusCode | null, label?: string | null): ReactNode }) {
  const { setPage, can } = usePlatform();
  const m = useMessages(STUDIO_MESSAGES);
  const canPublish = can(MAPPING_PUBLISH_PERMISSION);
  const canLayoutPublish = can(LAYOUT_PUBLISH_PERMISSION);
  const { equipment, names, inventory, dictionaries, ruleFiles, templates, bindings, previous } = data;
  const layout = data.draft?.layout ?? null;
  const readFailed = (label: ReadNotice[0]) => data.readNotices.some(([name, query]) => name === label && !settled(query));
  const mappingUnavailable = readFailed('onboardingMappingVersion');

  // ---- Mapping Board state lives above the tabs, so a step tab keeps unsaved edits; changing `equipment` or `window` (or leaving) asks first
  // (kernel §6.4, ADR-0115, #1745) ----
  const boardInput = useMemo(() => (layout && inventory ? { equipment, inventory, dictionaries, layout, ruleFiles, templates } : null), [equipment, inventory, dictionaries, layout, ruleFiles, templates]);
  const [board, setBoard] = useState<BoardState | null>(null);
  const [saveScope, setSaveScope] = useState<SaveScope>('model');
  // The rule-file versions the Board was built from: a save sends only these and raises a scope only from its own `ok` (#2035). `seenVersions`
  // is the last `data.ruleVersions` looked at, so a refetch that lands while the Board is dirty is never applied later.
  const [boardVersions, setBoardVersions] = useState<RuleVersions>(data.ruleVersions);
  const [seenVersions, setSeenVersions] = useState<RuleVersions>(data.ruleVersions);
  // A `conflict` locks saving until the Board is reloaded.
  const [saveConflict, setSaveConflict] = useState(false);
  // A Mapping save in flight settles on the Board it captured, so nothing rebuilds the Board until it ends (a clean Board with automatic
  // drafts saves too).
  const [saving, setSaving] = useState(false);
  // Scopes one's own save raised since the last consumed read: only these wait for their refetch (review M1).
  const [raised, setRaised] = useState<readonly SaveScope[]>([]);
  // The Board and its versions always come from one `data` object.
  const rebuildBoard = () => {
    setBoard(createBoardState({ equipment, ruleFiles }));
    setBoardVersions(data.ruleVersions);
    setSeenVersions(data.ruleVersions);
    setSaveConflict(false);
    setRaised([]);
  };
  const dirty = board !== null && isBoardDirty(board);
  // A scope one's own save raised whose read still holds the pre-save version: that `data` is stale, not a new arrival; wait for its refetch.
  const staleRead = raised.some((scope) => data.ruleVersions[scope] === seenVersions[scope]);
  if (board === null && boardInput !== null) rebuildBoard();
  else if (board !== null && !saving && !staleRead && !sameVersions(seenVersions, data.ruleVersions)) {
    // Another person's save reached the screen: a clean Board takes it; a dirty one (or a locked conflict) waits for 다시 불러오기.
    setSeenVersions(data.ruleVersions);
    setRaised([]);
    if (!dirty && !saveConflict && !sameVersions(boardVersions, data.ruleVersions)) rebuildBoard();
  }
  useUnsavedGuard(dirty, { leaves: { pageKeys: ['equipment', 'window'] }, message: GUARD_MESSAGE, onDiscard: () => setBoard((b) => (b ? { ...b, present: b.baseline, past: [], future: [] } : b)) });

  // ---- D8 dry-run of the saved rules and the draft, in the browser; the server judges again on publish ----
  const runInput = useMemo(() => (layout && inventory ? { equipment, inventory, dictionaries, layout, ruleFiles } : null), [equipment, inventory, dictionaries, layout, ruleFiles]);
  const [computed, setComputed] = useState<Computed | null>(null);
  useEffect(() => {
    if (runInput === null) return undefined;
    let live = true;
    Promise.all([dryRun(runInput), layoutRevision(runInput.layout)]).then(
      ([run, revision]) => { if (live) setComputed({ input: runInput, run, revision }); },
      (error: unknown) => { if (live) setComputed({ input: runInput, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { live = false; };
  }, [runInput]);
  const current = computed !== null && computed.input === runInput ? computed : null;
  const run = current && 'run' in current ? current : null;
  const [effectiveFrom, setEffectiveFrom] = useState(() => (inventory ? defaultEffectiveFrom(inventory, bindings) : ''));
  // A publish moves the latest Binding: take the D7 default again from the new Bindings (render-phase adjustment).
  const [fromFor, setFromFor] = useState(data.bindingsVersion);
  if (fromFor !== data.bindingsVersion) {
    setFromFor(data.bindingsVersion);
    setEffectiveFrom(inventory ? defaultEffectiveFrom(inventory, bindings) : '');
  }
  const plan = useMemo(() => (runInput && run && !mappingUnavailable ? derivePublishPlan({ ...runInput, bindings, previous, effectiveFrom }, { run: run.run, revision: run.revision }) : null), [runInput, run, bindings, previous, effectiveFrom, mappingUnavailable]);
  const [reviewing, setReviewing] = useState(false);
  const revisionsQ = useMenuQuery(layoutRevisionsEndpoint, { layoutId: data.layoutId }, canPublish && layout !== null);
  const revisions = rowsOf(revisionsQ);
  const revisionsOutcome = revisionsQ.response?.outcome;
  const templatesUnavailable = readFailed('onboardingBundledTemplates');
  const inActiveStep = ([label, query]: ReadNotice) => !settled(query) && NOTICE_STEPS[label]?.includes(step);
  const workspaceNotices = data.readNotices.filter((notice) => !inActiveStep(notice));
  if (revisionsOutcome && revisionsOutcome !== 'ok') workspaceNotices.push(['onboardingLayoutRevisions', revisionsQ]);
  const stepNotices = <ReadNotices notices={data.readNotices.filter(inActiveStep)} />;
  const rightReason = plan === null ? null : publishRightReason({ canLayoutPublish, needsRevision: revisions === null ? null : !revisions.some((r) => r.revision === plan.layoutRevision) });
  const mappingReason = mappingUnavailable ? m('onboardingMappingVersionUnavailable') : null;
  const blockReason = layout === null ? 'Layout 초안이 없습니다. Template 탭에서 시작하세요.' : current && 'error' in current ? current.error : mappingReason ?? publishBlockReason({ dirty, plan, windowState: data.window?.state }) ?? rightReason;
  const publishReason = blockReason === null ? null : publishHeaderReason(blockReason);

  // ---- status and step marks ----
  const latest = bindings ? latestBinding(bindings.bindings) ?? null : null;
  const drift = latest === null || previous === null || inventory === null ? null : evaluateDrift({ baseline: data.baseline, layout: data.driftLayout, driftProblem: data.driftProblem }, inventory, previous);
  // Match the reason's input. evaluateDrift checks parse problems first, then Baseline before Layout.
  const missingDriftRead = inventory === null ? 'onboardingObservedInventory' : 'onboardingMappingVersion';
  const comparisonRead = data.baseline === null ? 'onboardingBaselineInventory' : 'onboardingPinnedRevision';
  const driftReasonCovered = drift === null
    ? data.readNotices.some(([label]) => label === missingDriftRead)
    : data.driftProblem === null && readFailed(comparisonRead);
  const status: FleetStatusCode = data.windows.length === 0 ? 'no-observations'
    : latest === null ? (Object.keys(ruleFiles).length > 0 ? 'draft' : 'unstarted')
      : drift === null || drift.unknown !== null ? 'drift-unknown' : drift.drifted ? 'drift' : 'published';
  const marks = stepMarks({
    windows: data.windows.filter((w) => w.state === 'active').length,
    aliases: inventory?.aliases.length ?? null,
    hasDraft: layout !== null,
    unmapped: run?.run.coverage ? run.run.coverage.unmapped.length : null,
    conflicts: run ? run.run.conflicts.length : null,
    upToDate: plan ? plan.problems.includes(SAME_AS_LATEST) : null,
    drift: latest === null ? 'unpublished' : drift === null || drift.unknown !== null ? 'unknown' : drift.drifted ? 'drifted' : 'none',
  });

  const selectable = data.windows.filter((w) => w.state !== 'retired');
  const go = (next: string) => setPage({ step: next === DEFAULT_STEP ? null : next });
  const actions = step === 'validate' && canPublish && <span className="flex items-center gap-2">
    {publishReason && <span id="publish-reason" className="text-xs text-text-muted">{publishReason}</span>}
    <Button size="toolbar" variant="primary" disabled={publishReason !== null} aria-describedby={publishReason ? 'publish-reason' : undefined} onClick={() => setReviewing(true)}>게시 검토</Button>
  </span>;

  return <TooltipProvider><PlatformPage layout="fill" bodyInset="none" crumbs={crumbs} title={title(status, names.label)} primaryAction={actions || undefined}>
    <div className="relative min-h-0 flex-1"><div className="absolute inset-0 flex min-h-0 flex-col break-keep">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border-subtle px-4 py-2 text-xs text-text-secondary">
        <span title={`${equipment.maker} / ${equipment.model}`}>{names.maker} / {names.model}</span>
        {selectable.length > 0 && <span className="flex items-center gap-2">
          <Label htmlFor="onboarding-window">Sample Window</Label>
          <Select value={data.window ? windowHex(data.window.hash) : ''} onValueChange={(hex) => setPage({ window: hex })}>
            <SelectTrigger id="onboarding-window" density="compact" className="w-80" title={data.window ? `${data.window.dataGeneration} · ${data.window.from} – ${data.window.to}` : undefined}><SelectValue placeholder="window를 고르세요" /></SelectTrigger>
            <SelectContent>{selectable.map((w) => <SelectItem key={w.hash} value={windowHex(w.hash)} title={`${w.from} – ${w.to}`}>{windowLabel(w)}</SelectItem>)}</SelectContent>
          </Select>
        </span>}
        {data.window && <span>Inventory · Template 제안 · 검증 · Drift가 이 window에서 나옵니다.</span>}
      </div>
      <ReadNotices notices={workspaceNotices} />
      <Tabs value={step} onValueChange={go} className="flex min-h-0 flex-1 flex-col">
        {/* TabsList is `w-full` and owns its spacing: inset it with a wrapper, never a margin (a margin overflows `main`). */}
        <div className="shrink-0 px-2"><TabsList aria-label="온보딩 단계" className="h-11">
          {STEPS.map(({ key, label }) => {
            const mark = marks[key];
            return <TabsTrigger key={key} value={key}><span className="flex items-center gap-1.5">
              {mark === 'done' && <CircleCheck className="size-3.5 text-text-success" aria-hidden />}
              {mark === 'attention' && <CircleAlert className="size-3.5 text-text-warning" aria-hidden />}
              {label}{key === 'mapping' && dirty && <span className="text-text-secondary"> · 저장 안 됨</span>}{mark && <span className="sr-only"> · {MARK_WORD[mark]}</span>}
            </span></TabsTrigger>;
          })}
        </TabsList></div>
        <TabsContent value="data" className="m-0 flex min-h-0 flex-1 flex-col"><DataTab data={data} /></TabsContent>
        <TabsContent value="inventory" className="m-0 flex min-h-0 flex-1 flex-col"><InventoryTab data={data} /></TabsContent>
        <TabsContent value="template" className="m-0 flex min-h-0 flex-1 flex-col">
          {step === 'template' && stepNotices}
          <TemplateTab data={data} templatesUnavailable={templatesUnavailable} />
        </TabsContent>
        <TabsContent value="mapping" className="m-0 flex min-h-0 flex-1 flex-col">
          {step === 'mapping' && stepNotices}
          {boardInput && board ? <MappingTab input={boardInput} board={board} setBoard={setBoard} saveScope={saveScope} setSaveScope={setSaveScope} data={data}
            boardVersions={boardVersions} onSaved={(scope, version) => { setBoardVersions((v) => ({ ...v, [scope]: version })); setRaised((r) => (r.includes(scope) ? r : [...r, scope])); }}
            conflict={saveConflict} onConflict={() => setSaveConflict(true)} onReload={rebuildBoard} onSaving={setSaving} />
            : <NoBoard hasInventory={inventory !== null} onTemplate={() => go('template')} />}
        </TabsContent>
        <TabsContent value="validate" className="m-0 flex min-h-0 flex-1 flex-col">
          {step === 'validate' && stepNotices}
          {layout && inventory ? <ValidateTab data={data} layout={layout} run={run?.run ?? null} plan={plan} error={current && 'error' in current ? current.error : null} effectiveFrom={effectiveFrom} onEffectiveFrom={setEffectiveFrom} />
            : <NoBoard hasInventory={inventory !== null} onTemplate={() => go('template')} />}
        </TabsContent>
        <TabsContent value="drift" className="m-0 flex min-h-0 flex-1 flex-col">
          {step === 'drift' && stepNotices}
          <DriftTab data={data} drift={drift} reasonCoveredByNotice={driftReasonCovered} onMapping={() => go('mapping')} />
        </TabsContent>
      </Tabs>
    </div></div>
    {reviewing && plan && layout && inventory && <PublishReview data={data} layout={layout} plan={plan} effectiveFrom={effectiveFrom} revisions={revisions} onClose={() => setReviewing(false)} />}
  </PlatformPage></TooltipProvider>;
}

function NoBoard({ hasInventory, onTemplate }: { hasInventory: boolean; onTemplate(): void }) {
  return <div className="p-4"><EmptyState title={hasInventory ? 'Layout 초안이 없습니다' : '관측된 Sample Window가 없습니다'}
    body={hasInventory ? 'Template 탭에서 EV Template이나 Generic Layout으로 초안을 만드세요.' : 'Mapping과 검증은 Sample Window의 Inventory로 합니다.'}
    action={hasInventory ? <Button size="toolbar" variant="secondary" onClick={onTemplate}>Template 탭 열기</Button> : undefined} /></div>;
}
