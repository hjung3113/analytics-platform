import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { usePointMenu } from '../usePointMenu';

afterEach(() => { document.body.replaceChildren(); });

it('moves focus to the step of the page the chart is in when an action drilled, not to one earlier in the document', () => {
  const page = (step: string) => `<div data-platform-page><button aria-current="step">${step}</button><button>chart ${step}</button></div>`;
  document.body.innerHTML = `<main>${page('main')}</main><section data-side-screen>${page('side')}</section>`;
  const [, , step, chart] = document.querySelectorAll('button');
  const { result, rerender } = renderHook(({ url }) => usePointMenu(url, 'owner'), { initialProps: { url: '/a' } });
  act(() => { result.current.openMenu('p', chart!); });
  rerender({ url: '/a?type=PM' });
  act(() => { result.current.onCloseAutoFocus(new Event('close', { cancelable: true })); });
  expect(document.activeElement).toBe(step);
});
