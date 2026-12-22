import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { pageConditionKeys, type MenuMeta, type Text } from '@ap/contracts';
import { RETURN_CONTEXT_LABELS, usePlatform, usePlatformSelector, useQueryContext, useSavedViewOpened, type RegisteredPanel } from '@ap/kernel';
import { useAnalysisSelectionLabels, useScreenIdentity } from '@ap/kernel/host';
import { panelRecipe, type PanelRecipeHost } from '../../panel-recipe/panelRecipe';
import { PanelRecipeBack, PanelRecipeFrame } from '../../panel-recipe/PanelRecipeBack';
import { PageKeyWarning, usePageKeyRules } from '../../table/tableUrlWarning';
import { compileWorkspace, type CheckedWorkspaceRoles, type WorkspaceRoles, type WorkspaceSettings } from '../declaration/compile';
import type { OptionsRender, WorkspaceRole, WorkspaceRoleEntry } from '../declaration/schema';
import { PanelOptions, usePanelOptions, type PanelOption, type PanelOptionValues } from '../PanelOptions';
import { PanelWorkspace } from '../PanelWorkspace';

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

export type DeclaredWorkspaceProps = Omit<WorkspaceSettings<OptionsRender>, 'key'> & CheckedWorkspaceRoles<OptionsRender> & Abilities & {
  /** The declaration's `key`; React takes a prop of that name for itself. */
  readonly persistKey: string;
};

const NO_OPTIONS: readonly PanelOption[] = [];

/** Checks a declaration's role names where it is written, as `workspace()` does, and returns the props of `DeclaredWorkspace`. */
export function declaredWorkspace<const R extends Record<string, WorkspaceRoleEntry<OptionsRender>>>(
  { key, ...declaration }: WorkspaceSettings<OptionsRender> & WorkspaceRoles<R> & Abilities,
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
 * `PanelWorkspace` for a menu that only declares (#4493): `options` and `explain` work without a callback, a state or a store hook in the menu.
 * A menu that declares neither gets the workspace of `workspace()`. Needs a menu screen of the platform around it.
 */
export function DeclaredWorkspace({ persistKey, options, explain, roles, added, toolbar, ...declaration }: DeclaredWorkspaceProps) {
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

  const registered = (panel: string) => menu && registry.panels(menu.id).find(({ id }) => id === panel);
  const withAbilities = <T extends WorkspaceRole<OptionsRender>>(id: string, role: T) => ({
    ...role,
    render: () => {
      const front = role.render(values);
      const panel = explanation && registered(role.declarationId ?? id);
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
    recipe: explanation && ((panel, slot) => registered(panel) ? () => setOpenSlot(slot) : undefined),
  });

  // An explanation belongs to the conditions and the panel it was opened on; coming back to either does not reopen it.
  useSavedViewOpened(close);
  const openedOn = useRef(subject);
  const panelClosed = keys.invalid || !explanation || !workspace.panels.some(({ id }) => id === openSlot);
  useLayoutEffect(() => {
    const moved = openedOn.current !== subject;
    openedOn.current = subject;
    if (moved || panelClosed) close();
  });

  if (keys.invalid) return <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} />;
  return <PanelWorkspace {...workspace} />;
}
