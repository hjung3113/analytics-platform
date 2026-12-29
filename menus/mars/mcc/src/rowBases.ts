import { TIMELINE_NO_ROW, type TimelineRowBasis, type TimelineRows } from '@ap/components';

export type MccModule = { id: string; name: string; type: string };
export type MccKind = { moduleId: string; motion: string; route?: { fromId: string; toId: string } };
export type MccWafer = { id: string; name: string };
export type MccRowBasisId = 'module-motion' | 'type-motion' | 'module' | 'wafer';

type ModuleEntry = { mod: MccModule; order: number };

type KindRowDraft = {
  id: string;
  label: string;
  group?: { id: string; label: string };
  majorOrder: number;
  motion: string;
  hasRoute: 0 | 1;
  fromOrder: number;
  toOrder: number;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareMotion(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true }) || compareCodeUnits(a, b);
}

function compareKindRow(a: KindRowDraft, b: KindRowDraft): number {
  return (
    a.majorOrder - b.majorOrder ||
    compareMotion(a.motion, b.motion) ||
    a.hasRoute - b.hasRoute ||
    a.fromOrder - b.fromOrder ||
    a.toOrder - b.toOrder
  );
}

function requireModule(moduleById: ReadonlyMap<string, ModuleEntry>, moduleId: string): ModuleEntry {
  const entry = moduleById.get(moduleId);
  if (!entry) {
    throw new Error(`Unknown module id: ${moduleId}`);
  }
  return entry;
}

function buildWaferBasis(wafers: readonly MccWafer[]): { rows: TimelineRows['rows']; basis: TimelineRowBasis } {
  const rows: { id: string; label: string }[] = [];
  const rowIndexById = new Map<string, number>();
  const rowOf = new Uint32Array(wafers.length);

  for (let i = 0; i < wafers.length; i++) {
    const wafer = wafers[i];
    if (!wafer) continue;
    let rowIndex = rowIndexById.get(wafer.id);
    if (rowIndex === undefined) {
      rowIndex = rows.length;
      rowIndexById.set(wafer.id, rowIndex);
      rows.push({ id: wafer.id, label: wafer.name });
    }
    rowOf[i] = rowIndex;
  }

  return {
    rows,
    basis: { by: 'member', rowOf, rowCount: rows.length },
  };
}

export function mccRowBasis(
  id: MccRowBasisId,
  source: { modules: readonly MccModule[]; kinds: readonly (MccKind | null)[]; wafers: readonly MccWafer[] },
): { rows: TimelineRows['rows']; groups?: TimelineRows['groups']; basis: TimelineRowBasis } {
  const moduleById = new Map<string, ModuleEntry>();
  const typeOrder = new Map<string, number>();

  for (let i = 0; i < source.modules.length; i++) {
    const mod = source.modules[i];
    if (!mod) continue;
    if (!moduleById.has(mod.id)) {
      moduleById.set(mod.id, { mod, order: moduleById.size });
    }
    if (!typeOrder.has(mod.type)) {
      typeOrder.set(mod.type, typeOrder.size);
    }
  }

  if (id === 'wafer') {
    // The wafer rows do not read the kinds, but a broken answer is refused on every basis alike.
    for (const kind of source.kinds) {
      if (!kind) continue;
      requireModule(moduleById, kind.moduleId);
      if (kind.route) {
        requireModule(moduleById, kind.route.fromId);
        requireModule(moduleById, kind.route.toId);
      }
    }
    return buildWaferBasis(source.wafers);
  }

  const draftById = new Map<string, KindRowDraft>();
  const kindRowIds: (string | null)[] = new Array<string | null>(source.kinds.length).fill(null);

  for (let i = 0; i < source.kinds.length; i++) {
    const kind = source.kinds[i];
    if (!kind) continue;
    const modEntry = requireModule(moduleById, kind.moduleId);
    const fromEntry = kind.route ? requireModule(moduleById, kind.route.fromId) : undefined;
    const toEntry = kind.route ? requireModule(moduleById, kind.route.toId) : undefined;

    let draft: KindRowDraft;
    if (id === 'module-motion') {
      const rowId =
        fromEntry && toEntry
          ? JSON.stringify([id, modEntry.mod.id, kind.motion, fromEntry.mod.id, toEntry.mod.id])
          : JSON.stringify([id, modEntry.mod.id, kind.motion]);
      const label =
        fromEntry && toEntry
          ? `${modEntry.mod.name} ${kind.motion} (${fromEntry.mod.name} - ${toEntry.mod.name})`
          : `${modEntry.mod.name} ${kind.motion}`;
      draft = {
        id: rowId,
        label,
        group: { id: modEntry.mod.id, label: modEntry.mod.name },
        majorOrder: modEntry.order,
        motion: kind.motion,
        hasRoute: fromEntry && toEntry ? 1 : 0,
        fromOrder: fromEntry ? fromEntry.order : -1,
        toOrder: toEntry ? toEntry.order : -1,
      };
    } else if (id === 'type-motion') {
      const modType = modEntry.mod.type;
      const fromType = fromEntry?.mod.type;
      const toType = toEntry?.mod.type;
      const hasRoute: 0 | 1 = fromType !== undefined && toType !== undefined ? 1 : 0;
      const rowId =
        hasRoute === 1
          ? JSON.stringify([id, modType, kind.motion, fromType, toType])
          : JSON.stringify([id, modType, kind.motion]);
      const label =
        hasRoute === 1
          ? `${modType} ${kind.motion} (${fromType} - ${toType})`
          : `${modType} ${kind.motion}`;
      draft = {
        id: rowId,
        label,
        group: { id: modType, label: modType },
        majorOrder: typeOrder.get(modType) ?? 0,
        motion: kind.motion,
        hasRoute,
        fromOrder: fromType !== undefined ? (typeOrder.get(fromType) ?? 0) : -1,
        toOrder: toType !== undefined ? (typeOrder.get(toType) ?? 0) : -1,
      };
    } else {
      const rowId = JSON.stringify([id, modEntry.mod.id]);
      draft = {
        id: rowId,
        label: modEntry.mod.name,
        majorOrder: modEntry.order,
        motion: '',
        hasRoute: 0,
        fromOrder: -1,
        toOrder: -1,
      };
    }

    if (!draftById.has(draft.id)) {
      draftById.set(draft.id, draft);
    }
    kindRowIds[i] = draft.id;
  }

  if (id === 'module') {
    // A Module the answer names without bars (missing data, a route end) keeps its row: absent would look like not there.
    for (const { mod, order } of moduleById.values()) {
      const rowId = JSON.stringify([id, mod.id]);
      if (draftById.has(rowId)) continue;
      draftById.set(rowId, { id: rowId, label: mod.name, majorOrder: order, motion: '', hasRoute: 0, fromOrder: -1, toOrder: -1 });
    }
  }

  const sorted = [...draftById.values()].sort(compareKindRow);
  const rowIndexById = new Map<string, number>();
  const rows: { id: string; label: string; group?: string }[] = [];
  const groups: { id: string; label: string }[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i];
    if (!entry) continue;
    rowIndexById.set(entry.id, i);
    if (entry.group !== undefined) {
      rows.push({ id: entry.id, label: entry.label, group: entry.group.id });
      if (groups.at(-1)?.id !== entry.group.id) {
        groups.push(entry.group);
      }
    } else {
      rows.push({ id: entry.id, label: entry.label });
    }
  }

  const rowOf = new Uint32Array(source.kinds.length);
  for (let i = 0; i < kindRowIds.length; i++) {
    const rowId = kindRowIds[i];
    rowOf[i] = rowId !== null && rowId !== undefined ? (rowIndexById.get(rowId) ?? TIMELINE_NO_ROW) : TIMELINE_NO_ROW;
  }

  const basis: TimelineRowBasis = { by: 'kind', rowOf, rowCount: rows.length };
  return id === 'module' ? { rows, basis } : { rows, groups, basis };
}
