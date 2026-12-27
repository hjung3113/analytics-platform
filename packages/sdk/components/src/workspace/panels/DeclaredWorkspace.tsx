import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChartNoAxesCombined, TriangleAlert } from 'lucide-react';
import { pageConditionKeys, readChartPanel, type ChartPermissionCheck, type MenuMeta, type PanelInstance, type Text } from '@ap/contracts';
import { AnalysisSelectionInstances, HeldAnalysisSelections, holdsSelection, RETURN_CONTEXT_LABELS, useDrill, useI18n, useMessages, usePlatform, usePlatformSelector, useQueryContext, useSavedViewOpened, type RegisteredPanel } from '@ap/kernel';
import { useAnalysisSelectionLabels, useScreenIdentity } from '@ap/kernel/host';
import { Button } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../../messages';
import { panelRecipe, type PanelRecipeHost } from '../../panel-recipe/panelRecipe';
import { PanelRecipeBack, PanelRecipeFrame } from '../../panel-recipe/PanelRecipeBack';
import { StateMessage } from '../../StateView';
import { PageKeyWarning, usePageKeyRules } from '../../table/tableUrlWarning';
import { compileWorkspace, type CheckedWorkspaceRoles, type WorkspaceRoles, type WorkspaceSettings } from '../declaration/compile';
import type { OptionsRender, WorkspaceAddedRole, WorkspaceRole, WorkspaceRoleEntry } from '../declaration/schema';
import { PanelAddMenu, type AnalysisPanelAddition, type PanelAddItem, type PanelAddMenuProps } from '../PanelAdd';
import { PanelOptions, usePanelOptions, type PanelOption, type PanelOptionValues } from '../PanelOptions';
import { PanelWorkspace } from '../PanelWorkspace';
import { DeclaredPanelSettings } from './DeclaredPanelSettings';
import { PanelReason, type MadeChartPanel } from './MadeChartFrame';
import type { PanelRules, PanelSlotRules } from './model';
import { readsPage, type OpenPanel } from './projection';
import { useWorkspacePanels, type WorkspacePanels, type WorkspacePanelsStepOptions } from './useWorkspacePanels';

/** One owner per ability: the workspace keeps the state, or the menu gives both `value` and `onChange` and the workspace keeps nothing. */
type Owned<D, V> = (D & { readonly value?: never; readonly onChange?: never }) | (D & { readonly value: V; readonly onChange: (next: V) => void });

type Abilities = {
  /** Display options in the workspace row, folded («보기»). Their values reach every role's `render`. Declared, each lives in its own page key. */
  readonly options?: Owned<{ readonly items: readonly PanelOption[] }, PanelOptionValues>;
  /**
   * «이 패널 만든 방법» on every panel the Registry knows, built from its declaration. The state is the open slot id, or the declared key of a panel its depth draws; never in the address.
   * `except` names declared panels that are drawn without one. `back` draws another reverse side for a declared panel id without taking the state. `at` is where it is open, with the open panel unless it is a fixed role.
   */
  readonly explain?: true | Owned<{ readonly except?: readonly string[]; readonly back?: (panel: string, close: () => void, at: { readonly slot: string; readonly panel?: OpenPanel }) => ReactNode }, string | null>;
  /** `explain` replaces the `recipe` of `workspace()`. */
  readonly recipe?: never;
};

/**
 * How a declared panel is drawn while it is open. The workspace opens, pins and closes it. In Stack, a `height` on a panel that joins
 * as a tab is the first height of the whole row it joins; give one only to a panel that opens in a row of its own. Fit does not use it.
 */
type PanelBody = Omit<WorkspaceRole, 'render' | 'pin' | 'keep' | 'onRemove' | 'onRemoveRequest' | 'onOpenSettings'> & {
  readonly render: (options: PanelOptionValues, panel: OpenPanel) => ReactNode;
};
/** A body that depends on the open panel, such as one named after what it holds. It also names a panel with a problem. */
type PanelBodyOf = PanelBody | ((panel: OpenPanel) => PanelBody);
/** Every declared panel that is not always a fixed role. */
type AddedKeys<P> = { [K in keyof P]: P[K] extends { readonly role: true } ? never : K }[keyof P] & string;
/**
 * The panels that open and close (`panelSlots`). The workspace keeps which are open, and saves them with the menu's views. A menu that needs
 * them above the workspace calls `useWorkspacePanels` itself and gives its result: the selection provider, the notice and `depth` are then the menu's.
 * `depth`: the step of the screen for `keep.depth`; the depth of the menu's drill when omitted.
 */
type PanelsOf<P extends PanelRules> = ({ readonly panels: PanelSlotRules<P> } & WorkspacePanelsStepOptions) | { readonly panels: WorkspacePanels<unknown, P>; readonly depth?: never; readonly depthOf?: never };
type PanelAbilities<P extends PanelRules> = PanelsOf<P> & {
  readonly bodies: { readonly [K in AddedKeys<NoInfer<P>>]: PanelBodyOf };
  /** «패널 추가» in the workspace row. With `items`, the menu's own list, which «새 패널» of a chart offers too. `shown`: items a fixed role draws now. `chartDisabledReason` replaces the workspace's own at the panel limit; `undefined` leaves the kinds open and the add is refused. */
  readonly add?: true | { readonly items: readonly PanelAddItem[] } & Pick<PanelAddMenuProps, 'preview' | 'reasonAction' | 'shown' | 'chartDisabledReason'>;
  /** «종류로 만들기» from the menu's `chartFields`, and the settings of each made chart. `body` reads the data and draws `MadeChartFrame`. `height` is as in `bodies`. */
  readonly charts?: { readonly body: (chart: MadeChartPanel, options: PanelOptionValues) => ReactNode; readonly height?: number };
  /**
   * Settings for every open panel and every role in the layout, from the Registry; a role that names `onOpenSettings` itself, also as
   * `undefined`, keeps its own. Absent: only for made charts. `subject` is what else the screen is about, such as its drill and sort: the
   * settings close when it changes, as they do with the query.
   */
  readonly settings?: true | { readonly subject: string };
  /** Draws a panel that cannot be drawn (`problem`) in the menu's words, given the SDK's sentence. `undefined` keeps the SDK's. */
  readonly reason?: (panel: OpenPanel, sentence: string) => ReactNode | undefined;
  // The panels own these.
  readonly added?: never;
  readonly reveal?: never;
  readonly addition?: never;
  readonly removed?: never;
};
type NoPanels = { readonly panels?: never; readonly bodies?: never; readonly add?: never; readonly charts?: never; readonly settings?: never; readonly reason?: never; readonly depth?: never; readonly depthOf?: never };

type Base = Omit<WorkspaceSettings<OptionsRender>, 'key'> & CheckedWorkspaceRoles<OptionsRender> & Abilities & {
  /** The declaration's `key`; React takes a prop of that name for itself. */
  readonly persistKey: string;
};
export type DeclaredWorkspaceProps = Base & (PanelAbilities<PanelRules> | NoPanels);

const NO_OPTIONS: readonly PanelOption[] = [];

/** Package-internal seam for held-equipment confirmation actions until stage 2 adds them to `WorkspacePanels` (#4746). */
export interface HeldConfirmationActions {
  readonly retryConfirm?: () => void;
  readonly keepConfirmed?: (slot: string) => void;
}
const HeldConfirmationActionsContext = createContext<HeldConfirmationActions | null>(null);
export const HeldConfirmationActionsProvider = HeldConfirmationActionsContext.Provider;

/** Checks a declaration's role names where it is written, as `workspace()` does, and returns the props of `DeclaredWorkspace`. */
export function declaredWorkspace<const R extends Record<string, WorkspaceRoleEntry<OptionsRender>>, const P extends PanelRules = PanelRules>(
  { key, ...declaration }: WorkspaceSettings<OptionsRender> & WorkspaceRoles<R> & Abilities & (PanelAbilities<P> | NoPanels),
): DeclaredWorkspaceProps {
  return { ...declaration, persistKey: key };
}

/** Whether the menu owns the ability's state. Half a pair and a change of owner while mounted are declaration errors. */
function useControlled(name: string, ability: { readonly value?: unknown; readonly onChange?: unknown } | undefined): boolean {
  const controlled = ability && ability.value !== undefined;
  const [owner, setOwner] = useState(controlled);
  if (ability && controlled !== (ability.onChange !== undefined)) throw new Error(`[DeclaredWorkspace] "${name}" needs both value and onChange, or neither`);
  if (controlled !== undefined && controlled !== owner) {
    if (owner !== undefined) throw new Error(`[DeclaredWorkspace] "${name}" changed its owner while mounted`);
    setOwner(controlled);
  }
  return controlled === true;
}

/** The names a menu declares for its own page keys, outside its panels, a later one winning: required keys, drill levels with their basis keys, and page conditions. */
const menuKeyLabels = ({ query, drill, pageConditions }: Pick<MenuMeta, 'query' | 'drill' | 'pageConditions'>): [string, Text][] => [
  ...((query?.mode === 'apply' && query.required?.page) || []).map(({ key, label }): [string, Text] => [key, label]),
  ...(drill?.levels ?? []).flatMap(({ key, basisKey, label }): [string, Text][] => [[key, label], ...(basisKey ? [[basisKey, label] as [string, Text]] : [])]),
  ...(pageConditions?.categories ?? []).flatMap(category => pageConditionKeys(category).map((key): [string, Text] =>
    [key, (category.kind.type === 'groupedChecks' ? category.kind.lists.find(list => list.key === key)?.label : undefined) ?? category.label])),
];

/** The reverse side built from what the panel, the menu and the options declare. */
function DeclaredRecipe({ panel, host, options, onClose }: { panel: RegisteredPanel; host: Pick<PanelRecipeHost, 'pin' | 'hide'>; options: readonly PanelOption[]; onClose: () => void }) {
  const platform = usePlatform();
  const { route, page } = platform;
  const context = useQueryContext();
  const outputLabel = useAnalysisSelectionLabels(platform);
  if (!route) return null;
  const keys: Record<string, Text> = {
    scopeId: RETURN_CONTEXT_LABELS.scope, ...Object.fromEntries([...menuKeyLabels(route.menu), ...options.map(({ pageKey, label }) => [pageKey, label] as const)]),
  };
  // An output key has one name in the whole menu (the Registry checks it), so this covers the panel's own outputs too.
  for (const key of route.menu.pageKeys) {
    const label = outputLabel(key);
    if (label) keys[key] = label;
  }
  for (const { key, label } of [...panel.queryInputs.page ?? [], ...panel.displayInputs.page ?? []]) if (label) keys[key] = label;
  return <PanelRecipeBack onClose={onClose} recipe={panelRecipe({
    panel, menu: route.menu, labels: { keys },
    context: { ...context, ...Object.fromEntries(page), time: context.from && context.to },
    host: { ...host, add: false, layout: true, maximize: true, range: panel.outputs.some(({ selection }) => selection?.shape === 'range') },
  })} />;
}

/**
 * `PanelWorkspace` for a menu that only declares (#4493): `options`, `explain`, `panels`, `add` and `charts` work without a callback, a state
 * or a store hook in the menu. A menu that declares none gets the workspace of `workspace()`. Needs a menu screen of the platform around it.
 */
export function DeclaredWorkspace(props: DeclaredWorkspaceProps) {
  if (!props.panels) return <AbilityWorkspace {...props} />;
  const { panels, ...declaration } = props;
  if ('rules' in panels && (declaration.depth !== undefined || declaration.depthOf !== undefined)) throw new Error('[DeclaredWorkspace] "depth" belongs to the useWorkspacePanels call that gave "panels"');
  return 'rules' in panels ? <PanelledWorkspace {...declaration} panels={panels} /> : <OwnPanels {...declaration} rules={panels} />;
}

/** The types refuse most of this earlier; a spread, a widened type or an inline object can hide it from them. */
function checkBodies({ panels }: PanelSlotRules, bodies: Readonly<Record<string, PanelBodyOf | undefined>>) {
  const added = panels.filter(({ role }) => role !== true).map(({ key }) => key);
  const missing = added.find(key => !Object.hasOwn(bodies, key) || !bodies[key]);
  if (missing !== undefined) throw new Error(`[DeclaredWorkspace] panel "${missing}" has no body`);
  const extra = Object.keys(bodies).find(key => !added.includes(key));
  if (extra !== undefined) throw new Error(`[DeclaredWorkspace] bodies names "${extra}", which is not a declared panel or is always a fixed role`);
}

const asText = (name: string): Text => ({ ko: name, en: name });

type Panelled = Omit<Base & PanelAbilities<PanelRules>, 'panels'>;

/** Calls the hook for a menu that only declares, with the selection provider and the notice a menu that calls it draws itself. */
function OwnPanels({ rules, depth, depthOf, ...declaration }: Panelled & { readonly rules: PanelSlotRules }) {
  const { tx } = useI18n();
  const { route } = usePlatform();
  const drill = useDrill();
  const drillLevels = route?.menu.drill?.levels;
  const panels = useWorkspacePanels(rules, depthOf !== undefined
    ? { depth, depthOf }
    : depth !== undefined
      ? { depth }
      : {
        depth: drill.depth,
        depthOf: pageParam => {
          let count = 0;
          for (const level of drillLevels ?? []) {
            if (!pageParam(level.key)) break;
            count += 1;
          }
          return count;
        },
      });
  // Only the charts: their outputs are not in the Registry. The key keeps the list stable between renders.
  const chartKey = JSON.stringify(panels.open.filter(({ panel }) => panel === null).map(({ instance }) => instance));
  const chartInstances = useMemo(() => JSON.parse(chartKey) as PanelInstance[], [chartKey]);
  return <AnalysisSelectionInstances instances={chartInstances.length ? chartInstances : undefined}>
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {panels.notice && <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />} title={tx(panels.notice)} />}
      <PanelledWorkspace {...declaration} panels={{ ...panels, open: readsPage(panels.open) }} />
    </div>
  </AnalysisSelectionInstances>;
}

/** What settings and an explanation belong to: another one closes them, and coming back does not reopen them. */
const useSubject = (subject?: string) => useScreenIdentity() + JSON.stringify([useQueryContext(), subject]);

/** The declared panels and made charts, as added roles. The open settings drawer is screen state beside them, never saved. */
function PanelledWorkspace({ panels, bodies, add, charts, settings: declaredSettings, reason, toolbar, roles, away = [], ...declaration }: Panelled & { readonly panels: WorkspacePanels<unknown> }) {
  const { rules } = panels;
  const { tx } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const platform = usePlatform();
  const { can, route, registry } = platform;
  const selectionLabel = useAnalysisSelectionLabels(platform);
  const confirmActions = useContext(HeldConfirmationActionsContext);
  const menu = route?.menu, fields = menu?.chartFields;
  if (charts && !fields) throw new Error('[DeclaredWorkspace] "charts" needs chartFields in the menu manifest');
  checkBodies(rules, bodies);
  const granted: ChartPermissionCheck = permission => can(permission);
  const subject = useSubject(typeof declaredSettings === 'object' ? declaredSettings.subject : undefined);
  const [settings, setSettings] = useState<{ slot: string; trigger: HTMLButtonElement; subject: string } | null>(null);
  // `PanelWorkspace` ignores a removal that is there when it mounts, and a menu's hook can outlive the workspace.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const registered = (id: string) => menu && registry.panels(menu.id).find(panel => panel.id === id);
  const openSettings = (slot: string) => (trigger: HTMLButtonElement) => setSettings({ slot, trigger, subject });
  const bodyOf = (panel: OpenPanel): PanelBody | undefined => {
    const body = panel.panel !== null && Object.hasOwn(bodies, panel.panel) ? bodies[panel.panel] : undefined;
    return typeof body === 'function' ? body(panel) : body;
  };
  /** Why the SDK does not draw a declared panel, named `title` on screen. */
  const problemSentence = ({ panel, problem, followable, instance: { inputs } }: OpenPanel, title: string) => {
    if (problem === 'checking') return m('workspacePanelHeldChecking');
    if (problem === 'unconfirmed') return m('workspacePanelHeldUnconfirmed');
    if (problem === 'checkFailed') return m('workspacePanelHeldCheckFailed');
    if (problem === 'overflow') return m('workspacePanelPairFull', { max: rules.panels.find(({ key }) => key === panel)?.room ?? 1 });
    if (problem !== 'unreadable') return m('svReasonStalePageKey', { key: title });
    // One panel that cannot be read has no mode to change; the stand-in of a graph nobody could read does.
    if (followable) return m('workspacePanelsUnreadable');
    const label = inputs.length === 1 && inputs[0] ? selectionLabel(inputs[0].key) : undefined;
    return m('svReasonInvalidSelection', { key: label ? tx(label) : title });
  };
  const problemAction = ({ slot, confirmAction }: OpenPanel): ReactNode => {
    if (confirmAction === 'retry') {
      return <Button type="button" variant="secondary" size="sm" onClick={() => confirmActions?.retryConfirm?.()}>{m('workspacePanelRetryConfirm')}</Button>;
    }
    if (confirmAction === 'keepConfirmed') {
      return <Button type="button" variant="secondary" size="sm" onClick={() => confirmActions?.keepConfirmed?.(slot)}>{m('workspacePanelKeepConfirmed')}</Button>;
    }
    return undefined;
  };
  const roleOf = (panel: OpenPanel): WorkspaceAddedRole<OptionsRender> => {
    const { slot, instance, pin, problem } = panel;
    const { source } = instance;
    const body = bodyOf(panel);
    // A body that reads the open panel also says how one with a problem looks.
    const look = !problem || typeof bodies[panel.panel ?? ''] === 'function' ? body : undefined;
    // Past the pair's limit a panel is not drawn in either mode.
    const follow = panel.followable && problem !== 'overflow' ? [{ id: 'sdk:follow', label: COMPONENTS_MESSAGES.workspacePanelFollow, onSelect: () => panels.follow(slot) }] : [];
    const shared = {
      id: slot, menuItems: () => [...follow, ...look?.menuItems?.() ?? []],
      // The model gives a reason only to a panel that can be neither closed nor hidden; `keep` shows it on both items.
      keep: panel.reason ? { reason: COMPONENTS_MESSAGES.workspacePanelHeldSource } : undefined,
      onRemoveRequest: panel.closable || panel.reason ? (purge: (onRemoved: () => void) => void) => panels.close(slot, purge) : undefined,
      pin: pin ? { pinned: pin.pinned, onToggle: () => panels.pin(slot, !pin.pinned) } : undefined,
      onOpenSettings: declaredSettings && problem !== 'overflow' ? openSettings(slot) : undefined,
    };
    const unable = (sentence: string, action?: ReactNode) => { const own = reason?.(panel, sentence); return own === undefined ? <PanelReason title={sentence} action={action} /> : own; };
    if (source.kind === 'chart') {
      const read = readChartPanel(charts && fields, instance, granted);
      const chartTitle = read.status === 'ok' ? read.title : asText(panel.panel ?? instance.id);
      return {
        ...shared, title: chartTitle, icon: ChartNoAxesCombined, minWidth: 200, height: charts?.height, onOpenSettings: charts && openSettings(slot),
        render: options => problem
          ? <HeldAnalysisSelections held={panel.held}>{unable(problemSentence(panel, tx(chartTitle)), problemAction(panel))}</HeldAnalysisSelections>
          : read.status === 'ok' && charts && fields ? charts.body({ ...read, instance, config: source.config, fields }, options)
            : unable(read.status === 'problem' ? tx(read.problem.reason) : instance.id),
      };
    }
    const title = body?.title ?? asText(panel.panel ?? instance.id);
    // It is kept as it was saved until the user deletes it.
    if (!body || problem) return { ...(look ?? { float: false, collapse: false }), ...shared, title, render: () => <HeldAnalysisSelections held={panel.held}>{unable(problemSentence(panel, tx(title)), problemAction(panel))}</HeldAnalysisSelections> };
    return { ...body, declarationId: body.declarationId ?? source.panel, ...shared, render: options => <HeldAnalysisSelections held={panel.held}>{body.render(options, panel)}</HeldAnalysisSelections> };
  };
  // A panel its depth draws takes the place of the closed role that names its slot, as any added role does.
  const added = panels.open.filter(({ slot }) => !away.includes(slot)).map(roleOf);
  const fixed = Object.fromEntries(Object.entries(roles).map(([id, role]): [string, WorkspaceRoleEntry<OptionsRender>] =>
    [id, declaredSettings ? { onOpenSettings: openSettings(id), ...role } : role]));
  const onScreen = [...Object.entries(fixed).flatMap(([id, role]) => 'enabled' in role && !role.enabled ? [] : [{ ...role, id }]), ...added];

  // Settings belong to the conditions and the panel they were opened on; coming back to either does not reopen them.
  const edited = settings?.subject === subject ? onScreen.find(({ id }) => id === settings.slot) : undefined;
  if (settings && !edited) setSettings(null);
  useSavedViewOpened(() => setSettings(null));

  const items: readonly PanelAddItem[] = !add ? [] : add !== true ? add.items.map(item => ({ ...item, disabledReason: item.disabledReason ?? panels.refused.panels[item.id] }))
    : rules.panels.flatMap(({ key, role }) => {
      const body = Object.hasOwn(bodies, key) ? bodies[key] : undefined;
      // What its depth draws is there already, unless it is away.
      if (!body || role === true || (role !== undefined && role.depth === panels.depth && !panels.workspace.away?.includes(role.slot ?? key))) return [];
      return [{ id: key, title: typeof body === 'function' ? registered(key)?.title ?? asText(key) : body.title, disabledReason: panels.refused.panels[key] }];
    });

  /** Where an item that is there is drawn: an open panel, the following one of several, or the fixed role of that name. One past the pair limit only without another. */
  const shownAt = (id: string) => {
    const drawn = panels.open.filter(({ slot, panel }) => panel === id && !away.includes(slot)), within = withinLimit(drawn, id);
    return (within.find(({ instance }) => !holdsSelection(instance)) ?? within[0] ?? drawn[0])?.slot ?? onScreen.find(role => role.id === id)?.id;
  };

  const drawer = settings && edited && <DeclaredPanelSettings key={settings.slot} slot={settings.slot} panels={panels} drawn={onScreen} labelOf={selectionLabel} mapping={charts && fields && { fields, granted }}
    trigger={settings.trigger} onClose={() => setSettings(null)} />;

  return <AbilityWorkspace {...declaration} {...panels.workspace} {...(!mounted && { removed: null })} {...(add && add !== true && { addition: nextPanels(panels, add.items) })}
    roles={fixed} added={added} away={[...away, ...panels.workspace.away ?? []]} open={panels.open} onReplaced={() => setSettings(null)}
    drawer={drawer} toolbar={add || charts ? <>
      <PanelAddMenu items={items} shown={[...(add !== true && add?.shown) || [], ...items.flatMap(({ id }) => panels.open.some(({ panel }) => panel === id) ? [id] : [])]}
        showAction={id => { const slot = shownAt(id); return slot === undefined ? undefined : () => panels.show(slot, { focus: true, restoreHidden: true, exitMaximize: true }); }} {...(add !== true && { preview: add?.preview, reasonAction: add?.reasonAction })}
        chartFields={charts && fields} existingIds={[...panels.graph?.instances ?? [], ...panels.open.map(({ instance }) => instance)].map(({ id }) => id)} chartDisabledReason={add !== true && add && 'chartDisabledReason' in add ? add.chartDisabledReason : panels.refused.chart}
        pinnable={rules.declaration.pins !== undefined}
        onAdd={(id, pin, chart) => { if (chart) panels.addChart(chart, { pin }); else panels.add(id, undefined, { pin }); }} />{toolbar}
    </> : toolbar} />;
}

/** The open panels of `id` the pair limit counts: a third one is open only to say why it is not drawn. */
const withinLimit = (open: readonly OpenPanel[], id: string) => open.filter(({ panel, problem }) => panel === id && problem !== 'overflow');

/** «새 패널» with the menu's items. For a panel that can stand beside itself, the model says which modes it offers (`panels.offers`). */
function nextPanels(panels: WorkspacePanels<unknown>, items: readonly PanelAddItem[]): AnalysisPanelAddition {
  return {
    hold: true, returnsOpened: true,
    items: items.flatMap((own): PanelAddItem[] => {
      const rule = panels.rules.panels.find(({ key }) => key === own.id), offer = panels.offers[own.id];
      // The model refuses a held value the panel's rule has no input for.
      const item = rule ? { ...own, holds: Object.keys(rule.inputs) } : own;
      if (rule?.beside === undefined || !offer) return [item];
      const shown = withinLimit(panels.open, item.id);
      if (!offer.hold && !offer.follow && (rule.again === false || !shown.length)) return [];
      if (!shown.length) return [item];
      // The one difference from the model, for a menu's own list: a mode an open one already stores is not offered again, and a pair
      // that cannot be read still offers the mode neither stores.
      const unreadable = shown.every(({ problem }) => problem !== null);
      const again = (['follow', 'hold'] as const).find(mode => (offer[mode] || unreadable) && !shown.some(({ instance }) => holdsSelection(instance) === (mode === 'hold')));
      return [{ ...item, slots: shown.map(({ slot }) => slot), ...(again && { again }) }];
    }),
    onAdd: ({ source, inputs, mode }) => {
      const id = source.slice(source.indexOf('/') + 1);
      return mode === 'hold' ? panels.add(id, inputs) : panels.add(id, undefined, { mode: 'follow' });
    },
  };
}

/**
 * `drawer` is drawn where the workspace is. `onReplaced` says that a warning stands in the place of both. `open` are the open panels. Of the made
 * charts among them the Registry knows nothing, so they have no explanation, also when a registered panel has the name of the slot.
 */
function AbilityWorkspace({ persistKey, options, explain, roles, added, toolbar, drawer, open, onReplaced, ...declaration }: Base & {
  readonly drawer?: ReactNode; readonly open?: readonly OpenPanel[]; readonly onReplaced?: () => void;
}) {
  const registry = usePlatformSelector(platform => platform.registry);
  const menu = usePlatformSelector(platform => platform.route?.menu);
  const subject = useSubject();

  const optionItems = options?.items ?? NO_OPTIONS;
  const undeclared = optionItems.find(({ pageKey }) => !menu?.pageKeys.includes(pageKey));
  if (undeclared) throw new Error(`[DeclaredWorkspace] option "${undeclared.id}" uses page key "${undeclared.pageKey}", which the menu does not declare`);
  const own = usePanelOptions(useControlled('options', options) ? NO_OPTIONS : optionItems);
  const keys = usePageKeyRules(own.rules);
  const values = options?.value ?? own.values;
  const setValues = options?.onChange ?? own.setValues;

  const explanation = explain === true ? {} : explain;
  const explainControlled = useControlled('explain', explanation);
  const [ownName, setOwnName] = useState<string | null>(null);
  const explained = explainControlled ? explanation?.value ?? null : ownName;
  const setExplained = explanation?.onChange ?? setOwnName;
  const close = () => { if (explained !== null) setExplained(null); };
  /** A panel its depth draws has another slot at the other steps, so it is explained under its declared key. */
  const nameOf = (slot: string) => open?.find(panel => panel.slot === slot && panel.by === 'role')?.panel ?? slot;

  const registered = (panel: string, slot: string) => menu && !explanation?.except?.includes(panel) && open?.find(other => other.slot === slot)?.panel !== null && registry.panels(menu.id).find(({ id }) => id === panel);
  const withAbilities = <T extends WorkspaceRole<OptionsRender>>(id: string, role: T) => ({
    ...role,
    render: () => {
      const front = role.render(values);
      const panel = explanation && registered(role.declarationId ?? id, id);
      if (!panel) return front;
      const at = open?.find(({ slot }) => slot === id);
      return <PanelRecipeFrame open={explained === nameOf(id)} onClose={close} back={turn => explanation.back ? explanation.back(panel.id, turn, { slot: id, ...(at && { panel: at }) })
        : <DeclaredRecipe panel={panel} host={{ pin: role.pin !== undefined, hide: id !== declaration.primary }} options={optionItems} onClose={turn} />}>{front}</PanelRecipeFrame>;
    },
  });
  const workspace = compileWorkspace({
    ...declaration,
    key: persistKey,
    roles: Object.fromEntries(Object.entries(roles).map(([id, role]) => [id, withAbilities(id, role)])),
    added: added?.map(role => withAbilities(role.id, role)),
    toolbar: options ? <><PanelOptions collapsed options={optionItems} values={values} onChange={(id, value) => { if (value !== values[id]) setValues({ ...values, [id]: value }); }} />{toolbar}</> : toolbar,
    recipe: explanation && ((panel, slot) => registered(panel, slot) ? () => setExplained(nameOf(slot)) : undefined),
  });

  // An explanation belongs to the conditions and the panel it was opened on; coming back to either does not reopen it.
  useSavedViewOpened(close);
  const openedOn = useRef(subject);
  const panelClosed = keys.invalid || !explanation || !workspace.panels.some(({ id }) => nameOf(id) === explained);
  useLayoutEffect(() => {
    const moved = openedOn.current !== subject;
    openedOn.current = subject;
    if (moved || panelClosed) close();
    if (keys.invalid) onReplaced?.();
  });

  if (keys.invalid) return <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} />;
  return <>{drawer}<PanelWorkspace {...workspace} /></>;
}
