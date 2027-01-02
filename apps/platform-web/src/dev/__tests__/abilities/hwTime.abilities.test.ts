import { vi } from 'vitest';
import { runAbilities } from './runAbilities';
import { hwTime } from './subjects';

const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

runAbilities(hwTime, {
  'stack-parts': 'off',
}, canvas);
