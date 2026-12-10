import { describe, expect, it } from 'vitest';
import { registry } from '../../menus';

describe('menu denial requests', () => {
  it.each([
    ['eqv:topview', 'eqv:view', 'eqv.view'],
    ['eqv:focus', 'eqv:view', 'eqv.view'],
    ['eqv-studio', 'eqv-studio:view', 'eqv.view'],
    ['eqv-onboarding', 'eqv-studio:view', 'eqv.view'],
    ['log-knowledge-catalog', 'knowledge:catalog-manage', 'knowledge.catalog.manage'],
    // L-03: open to everyone (#252); the declaration feeds its own denial card's request.
    ['log-my-queue', 'platform:view', 'lifecycle.item.decide'],
  ])('requests the capability behind %s', (id, permission, capability) => {
    const menu = registry.menuById(id);
    expect(menu).toMatchObject({
      permission,
      requiredCapability: {
        id: capability,
        requestOnMenuDenial: {
          label: { ko: expect.stringMatching(/\S/), en: expect.stringMatching(/\S/) },
          roleRequired: { ko: expect.stringMatching(/\S/), en: expect.stringMatching(/\S/) },
        },
      },
    });
    expect(menu.pageKeys).not.toContain('managedSystem');
  });
});
