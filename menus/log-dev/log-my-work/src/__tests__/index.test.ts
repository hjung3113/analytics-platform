import { expect, it } from 'vitest';
import { manifests } from '../index';

it('names the personal queue apart from the validation request queue in English (#3553)', () => {
  const queue = manifests.find(menu => menu.id === 'log-my-queue');
  expect(queue?.label).toEqual({ ko: '내 검증 대기', en: 'My VF review queue' });
});
