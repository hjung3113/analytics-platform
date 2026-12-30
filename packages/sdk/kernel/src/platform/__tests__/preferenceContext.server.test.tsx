import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import { usePreferenceController, usePreferenceState } from '../preferenceContext';

function Status({ keys }: { keys?: string[] }) { return <p>{usePreferenceState(usePreferenceController(), keys).status}</p>; }

it('reads as ready in a server render, where no account is given', () => {
  expect(renderToString(<Status />)).toBe('<p>ready</p>');
  expect(renderToString(<Status keys={['chartKeys']} />)).toBe('<p>ready</p>');
});
