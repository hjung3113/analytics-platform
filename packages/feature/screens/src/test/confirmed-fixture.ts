import { fromConfirmed } from '../lib/query/use-read';

export function confirmedFixture<T>(value: T) {
  const answer = fromConfirmed({ read: { confirmed: value } }, ({ read }) => read);
  if (!answer) throw new Error('Expected a confirmed fixture value');
  return answer;
}
