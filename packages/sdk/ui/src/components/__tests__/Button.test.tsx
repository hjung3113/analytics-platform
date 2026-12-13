import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Button, buttonVariants } from '../Button';

afterEach(cleanup);

it('rejects asChild with loading in the Vite development environment', () => {
  expect(() => render(<Button asChild loading><span>Save</span></Button>)).toThrow(/incompatible/);
});

// #1942: jsdom cannot compute :hover, so the class string is what is pinned — the hover background must differ from the rest background.
it.each([
  ['secondary', 'bg-surface-raised'],
  ['outline', 'bg-transparent'],
  ['ghost', null],
] as const)('%s hover background differs from its rest background', (variant, rest) => {
  const { getByRole } = render(<Button variant={variant}>x</Button>);
  const classes = getByRole('button').className.split(/\s+/);
  const hover = classes.find(c => c.startsWith('hover:bg-'));
  expect(hover).toBe('hover:bg-surface-row-hover');
  if (rest) expect(hover!.replace('hover:', '')).not.toBe(rest);
});

// Whole-page canvas shells must not turn controls on cards or floating content transparent.
it('limits secondary transparency to canvas bands rather than whole-page shells', () => {
  const { getByRole } = render(<Button variant="secondary">Save</Button>);
  expect(getByRole('button')).toHaveClass('bg-surface-raised', 'on-canvas-band:bg-transparent');
  expect(getByRole('button')).not.toHaveClass('in-[.bg-surface-canvas]:bg-transparent');
});

// #2482 (v0.41 review-quality Q7): a band is what its owner marks `data-canvas-band`; a canvas-coloured inset that is not a
// band (a well inside a card, a sticky footer, the rich editor wrapper, the page shell) keeps its controls' fill.
it('treats only marked bands as canvas bands', () => {
  const { getByRole } = render(<Button variant="secondary">Bold</Button>);
  expect(getByRole('button')).toHaveClass('on-canvas-band:bg-transparent');
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../styles/compat.css'), 'utf8');
  const band = css.match(/@custom-variant on-canvas-band \(&:where\((.+) \*\)\);/)?.[1] ?? 'missing-on-canvas-band';
  const nearestBand = (html: string) => {
    const host = document.createElement('div');
    host.innerHTML = html;
    return host.querySelector('button')!.closest(band);
  };
  expect(nearestBand('<div class="rich-editor bg-surface-canvas"><div class="bg-surface-popover"><button>B</button></div></div>')).toBeNull();
  expect(nearestBand('<div class="rich-editor bg-surface-canvas"><div data-canvas-band class="bg-surface-canvas"><button>B</button></div></div>')).not.toBeNull();
  expect(nearestBand('<div data-shell class="bg-surface-canvas"><section class="bg-surface-card"><button>B</button></section></div>')).toBeNull();
  expect(nearestBand('<div data-shell class="bg-surface-canvas"><header data-canvas-band class="bg-surface-canvas"><button>B</button></header></div>')).not.toBeNull();
  // The inset wells the old «canvas ancestor minus exclusions» rule caught.
  expect(nearestBand('<section class="bg-surface-card"><div class="rounded-md bg-surface-canvas p-3"><button>B</button></div></section>')).toBeNull();
  expect(nearestBand('<div class="sticky bottom-0 bg-surface-canvas border-t"><button>B</button></div>')).toBeNull();
});

it('does not add the canvas-band override to primary buttons', () => {
  const { getByRole } = render(<Button>Save</Button>);
  expect(getByRole('button')).not.toHaveClass('on-canvas-band:bg-transparent');
});

it('keeps the accessible name, aria-busy, and unwrapped label in the DOM while overlaying the spinner when loading', () => {
  const { getByRole, getByText } = render(<Button loading>Save</Button>);
  const button = getByRole('button', { name: 'Save' });
  expect(button).toHaveAttribute('aria-busy', 'true');
  expect(button).toBeDisabled();

  const labelHost = getByText('Save');
  expect(labelHost).toBe(button);
  expect(button).toHaveClass('relative', '[-webkit-text-fill-color:transparent]');
  expect(button).not.toHaveClass('invisible');
  expect(button).not.toHaveClass('hidden');

  const spinner = button.querySelector('svg.animate-spin');
  expect(spinner).not.toBeNull();
  expect(spinner?.parentElement).toBe(button);
  expect(spinner).toHaveAttribute('aria-hidden', 'true');
  expect(spinner).toHaveAttribute('data-button-spinner');
});

it('preserves child element identity and direct parent across idle and loading transitions', () => {
  const childRef = React.createRef<HTMLSpanElement>();
  const { getByRole, rerender } = render(
    <Button loading={false}>
      <span ref={childRef}>Save</span>
    </Button>,
  );
  const button = getByRole('button', { name: 'Save' });
  const idleChild = childRef.current;
  expect(idleChild).not.toBeNull();
  expect(idleChild?.parentElement).toBe(button);

  rerender(
    <Button loading>
      <span ref={childRef}>Save</span>
    </Button>,
  );
  expect(childRef.current).toBe(idleChild);
  expect(childRef.current?.parentElement).toBe(button);
  expect(childRef.current).not.toHaveClass('invisible');
  expect(childRef.current).not.toHaveClass('hidden');

  rerender(
    <Button loading={false}>
      <span ref={childRef}>Save</span>
    </Button>,
  );
  expect(childRef.current).toBe(idleChild);
  expect(childRef.current?.parentElement).toBe(button);
});

it('adds relative only while loading and lets consumer position utilities win', () => {
  expect(buttonVariants().split(/\s+/)).not.toContain('relative');

  const { getByRole, rerender } = render(<Button>Save</Button>);
  expect(getByRole('button')).not.toHaveClass('relative');

  rerender(<Button loading>Save</Button>);
  expect(getByRole('button')).toHaveClass('relative');
});

it.each(['absolute', 'fixed', 'sticky'] as const)(
  'lets consumer %s win over the loading relative class',
  positionClass => {
    const { getByRole } = render(
      <Button loading className={positionClass}>Save</Button>,
    );
    const button = getByRole('button');
    expect(button).toHaveClass(positionClass);
    expect(button).not.toHaveClass('relative');
  },
);

it('keeps disabledReason visible and outside the loading button', () => {
  const { getByRole, getByText } = render(
    <Button loading disabledReason="Saving in progress">Save</Button>,
  );
  const button = getByRole('button', { name: 'Save' });
  const reason = getByText('Saving in progress');
  expect(reason).toBeVisible();
  expect(button.contains(reason)).toBe(false);
  expect(button.getAttribute('aria-describedby')).toBe(reason.id);
});
