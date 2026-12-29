import type { PanelInstance, Text } from '@ap/contracts';
import { useI18n, usePlatform } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../../messages';
import { changesConnectedOutput, PanelSettingsView, type PanelSettingsMapping } from '../PanelSettingsDrawer';
import { refusalReason, type WorkspacePanels } from './useWorkspacePanels';

/**
 * The settings of the panel in `slot` (#4493): names the rows `settingsOf` finished and hands an edit back. `drawn` are the roles on screen,
 * `labelOf` the Registry's name of a selection. A panel the model does not keep has nothing to connect, so it only says what it publishes.
 */
export function DeclaredPanelSettings({ slot, panels, drawn, labelOf, mapping, trigger, onClose }: {
  slot: string; panels: WorkspacePanels<unknown>; drawn: readonly { readonly id: string; readonly title: Text; readonly declarationId?: string }[];
  labelOf: (key: string) => Text | undefined; mapping: PanelSettingsMapping | undefined; trigger: HTMLButtonElement; onClose: () => void;
}) {
  const { route, registry } = usePlatform();
  const { tx } = useI18n();
  const role = drawn.find(({ id }) => id === slot);
  if (!role) return null;
  const kept = panels.settings(slot);
  const panel: PanelInstance = kept?.panel ?? { id: slot, source: { kind: 'declared', panel: role.declarationId ?? slot }, inputs: [], outputs: [] };
  const { source } = panel, chart = source.kind === 'chart' ? mapping : undefined;
  const outputs = source.kind === 'chart' ? panel.outputs : (route && registry.panels(route.menu.id).find(({ id }) => id === source.panel)?.outputs)?.flatMap(({ key, selection }) => selection ? [{ key, ...selection }] : []) ?? [];
  const nameOf = (key: string, dimension?: string) => {
    const label = labelOf(key) ?? mapping?.fields.breakdowns.find(field => field.dimension === dimension)?.label;
    return label ? tx(label) : dimension ?? key;
  };
  return <PanelSettingsView title={role.title} panel={panel} mapping={chart} trigger={trigger} onClose={onClose} onValidationChange={panels.blockSave}
    rows={(kept?.connections ?? []).map(row => ({ ...row, label: nameOf(row.key, row.output?.dimension), title: drawn.find(({ id }) => id === row.publisher)?.title }))}
    publishes={outputs.map(({ key, dimension }) => nameOf(key, dimension))}
    onEdit={(next, section, mapped) => {
      if (mapped && changesConnectedOutput(panel, { version: 1, instances: [...(panels.graph?.instances ?? []).filter(({ id }) => id !== next.id), next] })) return COMPONENTS_MESSAGES.panelMappingDisconnectReaders;
      const connections = section === 'connections', refused = panels.refused.edit(next, { connections });
      if (refused) return mapped && refused === 'invalid' ? COMPONENTS_MESSAGES.panelMappingInvalid : refusalReason(refused);
      panels.edit(next, { connections });
      return undefined;
    }} />;
}
