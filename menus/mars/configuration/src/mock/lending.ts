import { EQUIPMENT as INVENTORY, type Equipment } from '@ap/mock-server';
import { EQUIPMENT, type ConfigurationLending, type HistoryParams, type LinkedMotion } from '../endpoints';

const motionByItem = new Map<string, LinkedMotion>([
  ['cfg-000000', { moduleType: 'LK', module: 'LK1', motion: 'Pump' }],
  ['cfg-000001', { moduleType: 'LK', module: 'LK2', motion: 'Pump' }],
]);

// Synthetic inventory IDs in equipment-column order. A missing entry leaves the column unlinked.
const declaredByScope = new Map<string, readonly string[]>([
  ['MEM', [
    'PHOTO0103', 'PHOTO0105', 'PHOTO0108', 'PHOTO0111', 'PHOTO0112',
    'PHOTO0115', 'PHOTO0116', 'PHOTO0117', 'PHOTO0119', 'PHOTO0122',
    'ETCH0125', 'ETCH0128', 'ETCH0129', 'ETCH0131', 'ETCH0136',
    'ETCH0138', 'ETCH0139', 'ETCH0141', 'CVD0144', 'CVD0146',
  ]],
  ['FDRY', [
    'PHOTO0200', 'PHOTO0202', 'PHOTO0203', 'PHOTO0204', 'PHOTO0206',
    'PHOTO0208', 'PHOTO0211', 'PHOTO0214', 'PHOTO0217', 'PHOTO0218',
    'PHOTO0221', 'PHOTO0224', 'PHOTO0230',
  ]],
  ['XIA', [
    'PHOTO0285', 'PHOTO0287', 'PHOTO0290', 'PHOTO0291', 'PHOTO0293',
    'PHOTO0295', 'PHOTO0297', 'PHOTO0298', 'PHOTO0299', 'PHOTO0312',
    'ETCH0313', 'ETCH0314', 'ETCH0315', 'ETCH0316', 'ETCH0319',
    'ETCH0321', 'ETCH0323', 'ETCH0324', 'ETCH0326', 'ETCH0329',
  ]],
]);

// Keep each declared ID that the mock inventory generates; replace the rest with the next unused inventory ID
// of the same site and room, so every column names real equipment and the room split stays as declared.
const equipmentByScope = new Map<string, readonly string[]>([...declaredByScope].map(([site, declared]) => {
  const known = new Set(INVENTORY.map(row => row.equipmentId));
  const used = new Set(declared.filter(id => known.has(id)));
  return [site, declared.map(id => {
    if (known.has(id)) return id;
    const room = /^[A-Z]+/.exec(id)![0]; // the mock ID is `<room><number>` (PHOTO0103, #3448)
    const next = INVENTORY.find(row => row.site === site && row.room === room && !used.has(row.equipmentId));
    if (!next) return id;
    used.add(next.equipmentId);
    return next.equipmentId;
  })];
}));

export const linkedMotionForItem = (itemId: string): LinkedMotion | null => motionByItem.get(itemId) ?? null;

export function configurationLending({ itemId, equipment }: HistoryParams, scopeId: string | null, authorizedEquipment: readonly Equipment[]): ConfigurationLending {
  const inventory = equipmentByScope.get(scopeId ?? '');
  const authorizedIds = new Set(authorizedEquipment.map(row => row.equipmentId));
  return {
    linkedMotion: linkedMotionForItem(itemId),
    equipmentColumns: equipment.map(id => {
      const mappedId = inventory?.[EQUIPMENT.indexOf(id)];
      const equipmentId = mappedId !== undefined && authorizedIds.has(mappedId) ? mappedId : null;
      return { id, label: id, equipmentId };
    }),
  };
}
