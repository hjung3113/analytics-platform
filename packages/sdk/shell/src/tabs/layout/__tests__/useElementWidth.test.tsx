import { render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useElementWidth } from '../geometry';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('reads the width inside padding and border before the observer answers, the same box the observer reports', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 1000 } as DOMRect);
  function Area() {
    const area = useRef<HTMLDivElement>(null);
    return <div ref={area} style={{ padding: '0 8px', border: '1px solid' }}>{useElementWidth(area)}</div>;
  }
  render(<Area />);
  expect(screen.getByText('982')).toBeInTheDocument();
});
