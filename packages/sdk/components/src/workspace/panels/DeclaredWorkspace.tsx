import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChartNoAxesCombined, TriangleAlert } from 'lucide-react';
import { pageConditionKeys, readChartPanel, type ChartPermissionCheck, type MenuMeta, type PanelInstance, type Text } from '@ap/contracts';
import { AnalysisSelectionInstances, HeldAnalysisSelections, RETURN_CONTEXT_LABELS, useDrill, useI18n, useMessages, usePlatform, usePlatformSelector, useQueryContext, useSavedViewOpened, type RegisteredPanel } from '@ap/kernel';
import { useAnalysisSelectionLabels, useScreenIdentity } from '@ap/kernel/host';
import { COMPONENTS_MESSAGES } from '../../messages';
import { panelRecipe, type PanelRecipeHost } from '../../panel-recipe/panelRecipe';
import { PanelRecipeBack, PanelRecipeFrame } from '../../panel-recipe/PanelRecipeBack';
import { StateMessage } from '../../StateView';
import { PageKeyWarning, usePageKeyRules } from '../../table/tableUrlWarning';
import { compileWorkspace, type CheckedWorkspaceRoles, type WorkspaceRoles, type WorkspaceSettings } from '../declaration/compile';
import type { OptionsRender, WorkspaceAddedRole, WorkspaceRole, WorkspaceRoleEntry } from '../declaration/schema';
import { PanelAddMenu } from '../PanelAdd';
import { PanelOptions, usePanelOptions, type PanelOption, type PanelOptionValues } from '../PanelOptions';
import { PanelSettingsDrawer } from '../PanelSettingsDrawer';
import { PanelWorkspace } from '../PanelWorkspace';
import { PanelReason, type MadeChartPanel } from './MadeChartFrame';
import type { PanelRules, PanelSlotRules } from './model';
import type { OpenPanel } from './projection';
import { useWorkspacePanels } from './useWorkspacePanels';

/** One owner per ability: the workspace keeps the state, or the menu gives both `value` and `onChange` and the workspace keeps nothing. */
type Owned<D, V> = (D & { readonly value?: never; readonly onChange?: never }) | (D & { readonly value: V; readonly onChange: (next: V) => void });

type Abilities = {
  /** Display options in the workspace row, folded («보기»). Their values reach every role's `render`. Declared, each lives in its own page key. */
  readonly options?: Owned<{ readonly items: readonly PanelOption[] }, PanelOptionValues>;
  /**
   * «이 패널 만든 방법» on every panel the Registry knows, built from its declaration. The state is the open slot id, never in the address.
   * `back` draws another reverse side for a declared panel id without taking the state.
   */
  readonly explain?: true | Owned<{ readonly back?: (panel: string, close: () => void) => ReactNode }, string | null>;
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
/** Every declared panel that is not always a fixed role. */
type AddedKeys<P> = { [K in keyof P]: P[K] extends { readonly role: true } ? never : K }[keyof P] & string;
type PanelAbilities<P extends PanelRules> = {
  /** The panels that open and close (`panelSlots`). The workspace keeps which are open, and saves them with the menu's views. */
  readonly panels: PanelSlotRules<P>;
  readonly bodies: { readonly [K in AddedKeys<NoInfer<P>>]: PanelBody };
  /** «패널 추가» in the workspace row. */
  readonly add?: true;
  /** «종류로 만들기» from the menu's `chartFields`, and the settings of each made chart. `body` reads the data and draws `MadeChartFrame`. */
  readonly charts?: { readonly body: (chart: MadeChartPanel, options: PanelOptionValues) => ReactNode };
  /** The step of the screen for `keep.depth`; the depth of the menu's drill when omitted. */
  readonly depth?: number;
  // The panels own these.
  readonly added?: never;
  readonly reveal?: never;
  readonly addition?: never;
  readonly removed?: never;
};
type NoPanels = { readonly panels?: never; readonly bodies?: never; readonly add?: never; readonly charts?: never; readonly depth?: never };

type Base = Omit<WorkspaceSettings<OptionsRender>, 'key'> & CheckedWorkspaceRoles<OptionsRender> & Abilities & {
  /** The declaration's `key`; React takes a prop of that name for itself. */
  readonly persistKey: string;
};
export type DeclaredWorkspaceProps = Base & (PanelAbilities<PanelRules> | NoPanels);

const NO_OPTIONS: readonly PanelOption[] = [];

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
  return props.panels ? <PanelledWorkspace {...props} /> : <AbilityWorkspace {...props} />;
}

/** The types refuse most of this earlier; a spread, a widened type or an inline object can hide it from them. */
function checkBodies({ panels }: PanelSlotRules, bodies: Readonly<Record<string, PanelBody | undefined>>) {
  const added = panels.filter(({ role }) => role !== true).map(({ key }) => key);
  const missing = added.find(key => !Object.hasOwn(bodies, key) || !bodies[key]);
  if (missing !== undefined) throw new Error(`[DeclaredWorkspace] panel "${missing}" has no body`);
  const extra = Object.keys(bodies).find(key => !added.includes(key));
  if (extra !== undefined) throw new Error(`[DeclaredWorkspace] bodies names "${extra}", which is not a declared panel or is always a fixed role`);
}

const asText = (name: string): Text => ({ ko: name, en: name });

/** The declared panels and made charts, as added roles. The open settings drawer is screen state beside them, never saved. */
function PanelledWorkspace({ panels: rules, bodies, add, charts, depth, toolbar, ...declaration }: Base & PanelAbilities<PanelRules>) {
  const { tx } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const { can, route } = usePlatform();
  const drill = useDrill();
  const fields = route?.menu.chartFields;
  if (charts && !fields) throw new Error('[DeclaredWorkspace] "charts" needs chartFields in the menu manifest');
  checkBodies(rules, bodies);
  const granted: ChartPermissionCheck = permission => can(permission);
  const subject = useScreenIdentity() + JSON.stringify(useQueryContext());
  const [settings, setSettings] = useState<{ slot: string; trigger: HTMLButtonElement; subject: string } | null>(null);
  const [draftReason, setDraftReason] = useState<Text>();
  const panels = useWorkspacePanels(rules, { depth: depth ?? drill.depth, saveBlocked: draftReason });

  // Settings belong to the conditions and the chart they were opened on; coming back to either does not reopen them.
  const edited = settings?.subject === subject ? panels.open.find(({ slot }) => slot === settings.slot) : undefined;
  if (settings && !edited) setSettings(null);
  useSavedViewOpened(() => setSettings(null));

  const bodyOf = (key: string | null): PanelBody | undefined => key !== null && Object.hasOwn(bodies, key) ? bodies[key] : undefined;
  const readOf = ({ instance }: OpenPanel) => readChartPanel(charts && fields, instance, granted);
  const titleOf = (panel: OpenPanel): Text => {
    const read = panel.panel === null ? readOf(panel) : undefined;
    return read?.status === 'ok' ? read.title : bodyOf(panel.panel)?.title ?? asText(panel.panel ?? panel.instance.id);
  };
  const roleOf = (panel: OpenPanel): WorkspaceAddedRole<OptionsRender> => {
    const { slot, instance, pin } = panel;
    const { source } = instance;
    const follow = panel.followable ? [{ id: 'sdk:follow', label: COMPONENTS_MESSAGES.workspacePanelFollow, onSelect: () => panels.follow(slot) }] : [];
    const shared = {
      id: slot, title: titleOf(panel), menuItems: () => follow,
      // The model gives a reason only to a panel that can be neither closed nor hidden; `keep` shows it on both items.
      keep: panel.reason ? { reason: COMPONENTS_MESSAGES.workspacePanelHeldSource } : undefined,
      onRemoveRequest: panel.closable || panel.reason ? (purge: (onRemoved: () => void) => void) => panels.close(slot, purge) : undefined,
      pin: pin ? { pinned: pin.pinned, onToggle: () => panels.pin(slot, !pin.pinned) } : undefined,
    };
    if (source.kind === 'chart') {
      const read = readOf(panel);
      return {
        ...shared, icon: ChartNoAxesCombined, minWidth: 200,
        onOpenSettings: charts && (trigger => setSettings({ slot, trigger, subject })),
        render: options => read.status === 'ok' && charts && fields ? charts.body({ ...read, instance, config: source.config, fields }, options)
          : <PanelReason title={read.status === 'problem' ? tx(read.problem.reason) : instance.id} />,
      };
    }
    const body = bodyOf(panel.panel);
    // It is kept as it was saved until the user deletes it.
    if (!body || panel.problem) return { ...shared, float: false, collapse: false, render: () => <PanelReason title={m('svReasonStalePageKey', { key: tx(shared.title) })} /> };
    return { ...body, declarationId: body.declarationId ?? source.panel, ...shared, menuItems: () => [...follow, ...body.menuItems?.() ?? []],
      render: options => <HeldAnalysisSelections held={panel.held}>{body.render(options, panel)}</HeldAnalysisSelections> };
  };

  // Only the charts: their outputs are not in the Registry. The key keeps the list stable between renders.
  const chartKey = JSON.stringify(panels.open.filter(({ panel }) => panel === null).map(({ instance }) => instance));
  const chartInstances = useMemo(() => JSON.parse(chartKey) as PanelInstance[], [chartKey]);
  const offered = add ? rules.panels.flatMap(({ key, role }) => {
    const body = bodyOf(key);
    return body && (role === undefined || (role !== true && role.depth !== (depth ?? drill.depth))) ? [{ id: key, title: body.title, disabledReason: panels.refused.panels[key] }] : [];
  }) : [];

  const drawer = settings && edited && fields && panels.graph && <PanelSettingsDrawer key={settings.slot} title={titleOf(edited)} panel={edited.instance}
    value={panels.graph} trigger={settings.trigger} mapping={{ fields, granted }} onValidationChange={setDraftReason} selectionOf={() => null} onClose={() => setSettings(null)}
    onChange={({ instances }) => { const next = instances.find(({ id }) => id === edited.instance.id); if (next) panels.edit(next); }} />;

  return <AnalysisSelectionInstances instances={chartInstances.length ? chartInstances : undefined}>
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {panels.notice && <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />} title={tx(panels.notice)} />}
      <AbilityWorkspace {...declaration} {...panels.workspace} added={panels.open.map(roleOf)} madeCharts={panels.open.filter(({ panel }) => panel === null).map(({ slot }) => slot)} onReplaced={() => setSettings(null)}
        drawer={drawer} toolbar={add || charts ? <>
        <PanelAddMenu items={offered} shown={offered.flatMap(({ id }) => panels.open.some(({ panel }) => panel === id) ? [id] : [])}
          chartFields={charts && fields} existingIds={panels.open.map(({ instance }) => instance.id)} chartDisabledReason={panels.refused.chart}
          pinnable={rules.declaration.pins !== undefined}
          onAdd={(id, pin, chart) => { if (chart) panels.addChart(chart, { pin }); else panels.add(id, undefined, { pin }); }} />{toolbar}
      </> : toolbar} />
    </div>
  </AnalysisSelectionInstances>;
}

/**
 * `drawer` is drawn where the workspace is. `onReplaced` says that a warning stands in the place of both. `madeCharts` are the slots of the made
 * charts: the Registry does not know them, so they have no explanation, also when a registered panel has the name of the slot.
 */
function AbilityWorkspace({ persistKey, options, explain, roles, added, toolbar, drawer, madeCharts, onReplaced, ...declaration }: Base & {
  readonly drawer?: ReactNode; readonly madeCharts?: readonly string[]; readonly onReplaced?: () => void;
}) {
  const registry = usePlatformSelector(platform => platform.registry);
  const menu = usePlatformSelector(platform => platform.route?.menu);
  const subject = useScreenIdentity() + JSON.stringify(useQueryContext());

  const optionItems = options?.items ?? NO_OPTIONS;
  const undeclared = optionItems.find(({ pageKey }) => !menu?.pageKeys.includes(pageKey));
  if (undeclared) throw new Error(`[DeclaredWorkspace] option "${undeclared.id}" uses page key "${undeclared.pageKey}", which the menu does not declare`);
  const own = usePanelOptions(useControlled('options', options) ? NO_OPTIONS : optionItems);
  const keys = usePageKeyRules(own.rules);
  const values = options?.value ?? own.values;
  const setValues = options?.onChange ?? own.setValues;

  const explanation = explain === true ? {} : explain;
  const explainControlled = useControlled('explain', explanation);
  const [ownSlot, setOwnSlot] = useState<string | null>(null);
  const openSlot = explainControlled ? explanation?.value ?? null : ownSlot;
  const setOpenSlot = explanation?.onChange ?? setOwnSlot;
  const close = () => { if (openSlot !== null) setOpenSlot(null); };

  const registered = (panel: string, slot: string) => menu && !madeCharts?.includes(slot) && registry.panels(menu.id).find(({ id }) => id === panel);
  const withAbilities = <T extends WorkspaceRole<OptionsRender>>(id: string, role: T) => ({
    ...role,
    render: () => {
      const front = role.render(values);
      const panel = explanation && registered(role.declarationId ?? id, id);
      if (!panel) return front;
      return <PanelRecipeFrame open={openSlot === id} onClose={close} back={turn => explanation.back ? explanation.back(panel.id, turn)
        : <DeclaredRecipe panel={panel} host={{ pin: role.pin !== undefined, hide: id !== declaration.primary }} options={optionItems} onClose={turn} />}>{front}</PanelRecipeFrame>;
    },
  });
  const workspace = compileWorkspace({
    ...declaration,
    key: persistKey,
    roles: Object.fromEntries(Object.entries(roles).map(([id, role]) => [id, withAbilities(id, role)])),
    added: added?.map(role => withAbilities(role.id, role)),
    toolbar: options ? <><PanelOptions collapsed options={optionItems} values={values} onChange={(id, value) => { if (value !== values[id]) setValues({ ...values, [id]: value }); }} />{toolbar}</> : toolbar,
    recipe: explanation && ((panel, slot) => registered(panel, slot) ? () => setOpenSlot(slot) : undefined),
  });

  // An explanation belongs to the conditions and the panel it was opened on; coming back to either does not reopen it.
  useSavedViewOpened(close);
  const openedOn = useRef(subject);
  const panelClosed = keys.invalid || !explanation || !workspace.panels.some(({ id }) => id === openSlot);
  useLayoutEffect(() => {
    const moved = openedOn.current !== subject;
    openedOn.current = subject;
    if (moved || panelClosed) close();
    if (keys.invalid) onReplaced?.();
  });

  if (keys.invalid) return <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} />;
  return <>{drawer}<PanelWorkspace {...workspace} /></>;
}
