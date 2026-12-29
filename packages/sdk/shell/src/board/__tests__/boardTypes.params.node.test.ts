import { describe, expect, it } from 'vitest';
import { parsePane } from '../boardTypes';

// #3510: a stored route param named after an Object.prototype member is kept as an own key.
describe('parsePane (#3510)', () => {
  it.each(['__proto__', 'constructor'])('keeps an own %s param from stored JSON', key => {
    const pane = parsePane(JSON.parse(`{"menuId":"m","params":{"${key}":"abc"},"query":""}`));
    expect(pane).toEqual({ menuId: 'm', params: { [key]: 'abc' }, query: '' });
    expect(Object.hasOwn(pane!.params, key)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(pane!.params, key)?.value).toBe('abc');
    expect(Object.getPrototypeOf(pane!.params)).toBe(Object.prototype);
  });

  it('still refuses a non-string param', () => {
    expect(parsePane(JSON.parse('{"menuId":"m","params":{"__proto__":1},"query":""}'))).toBeUndefined();
  });
});
