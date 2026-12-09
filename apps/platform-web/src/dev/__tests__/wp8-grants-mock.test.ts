import { expect, it } from 'vitest';
import { createWp8GrantsMock } from '../wp8-grants-mock';

it('gives a grant one refusal, keeps it visible, then accepts the retry', () => {
  const reply = createWp8GrantsMock();
  const grants = () => (reply('GET', '/permissions/grants').body as { items: { id: string }[] }).items;
  const [first, second, third] = grants();
  expect(grants()).toHaveLength(4);
  if (!first || !second || !third) throw new Error('Three grants are required for this test.');
  const revoke = (id: string) => reply('POST', `/permissions/grants/${id}/revoke`).status;
  expect([revoke(first.id), revoke(second.id), revoke(third.id)]).toEqual([200, 503, 200]);
  expect(grants().map(row => row.id)).toContain(second.id);
  expect(revoke(second.id)).toBe(200);
  expect(grants()).toHaveLength(1);
});
