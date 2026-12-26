import { describe, expect, it } from 'vitest';
import { surveyTarget } from '../survey-links';
import { UUID_PATTERN, isUuid } from '../uuid';

describe('isUuid', () => {
  const ID = 'abcdef01-2345-4789-abcd-ef0123456789';
  const accepted = [
    ID,
    ID.toUpperCase(),
    'ABCDEF01-2345-6789-abcd-ef0123456789',
    '00000000-0000-0000-0000-000000000000',
    ...Array.from('0123456789abcdef', version => `33333333-3333-${version}333-8333-333333333333`),
  ];
  const refused = [
    '', 'not-a-uuid', ID.replaceAll('-', ''), ID.replace('-', ''), ID.slice(0, -1), `${ID}3`, `3${ID}`,
    ID.replace('a', 'g'), ` ${ID}`, `${ID} `, `${ID}\n`, `\n${ID}`, `{${ID}}`, `${ID},${ID}`,
  ];

  // The predicate comes from the SDK and the pattern is the bridge's own, so both are compared on every value.
  it.each([
    ...accepted.map(value => [value, true] as const),
    ...refused.map(value => [value, false] as const),
  ])('and UUID_PATTERN judge %j the same (%s)', (value, expected) => {
    expect({ predicate: isUuid(value), pattern: UUID_PATTERN.test(value) }).toEqual({ predicate: expected, pattern: expected });
  });

  it('keeps the survey respond path to one uuid', () => {
    expect(surveyTarget('/surveys/33333333-3333-4333-8333-333333333333/respond')?.params).toEqual({ surveyId: '33333333-3333-4333-8333-333333333333' });
    expect(surveyTarget('/surveys/x/respond')).toBeNull();
  });
});
