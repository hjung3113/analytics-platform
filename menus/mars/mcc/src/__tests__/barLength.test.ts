import { expect, it } from 'vitest';
import { barSeconds } from '../barLength';

it.each([[315, '0.315'], [4_600, '4.6'], [59_600, '59.6'], [59_960, '60'], [119_600, '119.6'], [3_600_000, '3,600']] as const)(
  'writes %i ms as seconds without a minute to round into', (ms, text) => { expect(barSeconds(ms, 'ko')).toBe(text); });
