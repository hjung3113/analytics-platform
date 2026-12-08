import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { vfIssueLinkState } from '../domain/vf-issue-link.js';

// #3809 e: the log-models VF mock keeps a copy of the link-state rule (menus may not import the server); pin it here.
const MOCK = '../../../../../../menus/log-dev/log-models/src/mock/vf-review/model.ts';
const cases = [[false, false], [false, true], [true, false], [true, true]] as const;

describe('VF item issue link state', () => {
  it.each([
    [false, false, 'none'], [false, true, 'none'], [true, false, 'hidden'], [true, true, 'visible'],
  ] as const)('linked=%s visible=%s → %s', (linked, visible, state) => {
    expect(vfIssueLinkState(linked, visible)).toBe(state);
  });

  it('pins the log-models mock copy to the server rule', () => {
    const source = readFileSync(fileURLToPath(new URL(MOCK, import.meta.url)), 'utf8');
    const body = /const issueLinkState = \(linked: boolean, visible: boolean\): VfIssueLink => ([^;\n]+);/.exec(source)?.[1];
    expect(body, 'issueLinkState copy not found in the mock').toBeDefined();
    // The copy's body is plain JavaScript (no type syntax), so it runs as written.
    const copy = new Function('linked', 'visible', `return ${body};`) as (linked: boolean, visible: boolean) => string;
    expect(cases.map(([linked, visible]) => copy(linked, visible))).toEqual(cases.map(([linked, visible]) => vfIssueLinkState(linked, visible)));
  });
});
