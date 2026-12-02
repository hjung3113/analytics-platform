import type { ConfigurationLending, LendingParams, LinkedMotion } from '../endpoints';

const motionByItem = new Map<string, LinkedMotion>([
  ['cfg-000000', { moduleType: 'LK', module: 'LK1', motion: 'Pump' }],
  ['cfg-000001', { moduleType: 'LK', module: 'LK2', motion: 'Pump' }],
]);

export const linkedMotionForItem = (itemId: string): LinkedMotion | null => motionByItem.get(itemId) ?? null;

export function configurationLending({ itemId }: LendingParams): ConfigurationLending {
  return { linkedMotion: linkedMotionForItem(itemId) };
}
