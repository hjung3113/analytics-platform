import { describe, expect, it } from 'vitest';
import { configurationLending } from './lending';

describe('Configuration lending fixture', () => {
  it('returns linkedMotion only with no synthetic equipment column table', () => {
    expect(configurationLending({ itemId: 'cfg-000000' })).toEqual({
      linkedMotion: { moduleType: 'LK', module: 'LK1', motion: 'Pump' },
    });
    expect(configurationLending({ itemId: 'cfg-000001' })).toEqual({
      linkedMotion: { moduleType: 'LK', module: 'LK2', motion: 'Pump' },
    });
    expect(configurationLending({ itemId: 'cfg-000002' })).toEqual({ linkedMotion: null });
    expect(configurationLending({ itemId: 'cfg-000000' })).not.toHaveProperty('equipmentColumns');
  });
});
