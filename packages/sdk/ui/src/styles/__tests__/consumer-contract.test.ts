import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { expect, it } from 'vitest';
import { POPPER_CONTENT_MOTION, TOOLTIP_CONTENT_MOTION } from '../../utils/motion.js';

/**
 * Consumer contract for the package's four design-system stylesheets (ADR-0058, moved from FeedbackOps by ADR-0046;
 * the original recipe imported them as @ap/feature-ui/styles/*.css, here they are the package's own files).
 *
 * analytics-platform imports only these five lines — never the app stylesheet.
 * These tests compile EXACTLY the documented recipe with Tailwind's Node API
 * and assert the parity-critical CSS the package components rely on is present
 * in that package-only output (FIX1 for W-743 final review R1/R2/R3).
 */
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** The documented consumer imports — the only stylesheet input allowed here. */
const DOCUMENTED_IMPORTS = [
  "@import 'tailwindcss';",
  "@import './src/styles/tokens.css' layer(base);",
  "@import './src/styles/semantic.css' layer(base);",
  "@import './src/styles/theme.css';",
  "@import './src/styles/compat.css';",
].join('\n');

async function compileConsumerCss(candidates: string[]): Promise<string> {
  const compiler = await compile(DOCUMENTED_IMPORTS, {
    base: packageRoot,
    onDependency: () => {},
  });
  // Whitespace-insensitive: assert structure, not the printer's indentation.
  return compiler.build(candidates).replace(/\s+/g, ' ');
}

const COMPILE_TIMEOUT = 30_000;

it(
  'documented imports align popup search with results and show focus in both color modes',
  async () => {
    const css = await compileConsumerCss(['popup-search-field', 'popup-search-inset', 'popup-search-option', 'popup-search-option-active', 'forced-active-outline', 'forced-focus-outline']);

    const insetRule = css.match(/\.popup-search-inset \{([^}]+)/)?.[1];
    expect(insetRule).toContain('--popup-search-padding: 15px;');
    const focusRule = css.match(/\.popup-search-field \{.*?&:focus \{([^}]+)/)?.[1];
    expect(focusRule).toContain('--tw-ring-inset: inset;');
    expect(focusRule).toContain('--tw-ring-color: rgb(var(--focus-ring));');
    expect(focusRule).toContain('0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color, currentcolor)');
    expect(focusRule).toContain('box-shadow: var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow);');
    expect(focusRule).toContain('@media (forced-colors: active) { outline: 2px solid Highlight; outline-offset: -2px;');
    expect(css).toContain('.popup-search-option-active { background-color: rgb(var(--accent-primary-soft)); }');
    const outline = '@media (forced-colors: active) { outline: 2px solid Highlight; outline-offset: -2px; }';
    expect(css).toContain(`.popup-search-option { outline: none; &:hover, &:focus { background-color: rgb(var(--accent-primary-soft)); ${outline} }`);
    expect(css).toContain(`.forced-focus-outline:focus-visible { outline: none; ${outline} }`);
    expect(css).toContain('@media (forced-colors: active) { .forced-active-outline { outline: 2px solid Highlight; outline-offset: -2px; } }');
  },
  COMPILE_TIMEOUT,
);

it(
  'documented imports emit the rich-content descendant link color',
  async () => {
    const css = await compileConsumerCss(['[&_a]:text-text-link']);

    expect(css).toContain('--text-link: var(--accent-primary);');
    expect(css).toContain(String.raw`.\[\&_a\]\:text-text-link a { color: rgb(var(--text-link)); }`);
  },
  COMPILE_TIMEOUT,
);

it(
  'documented imports ship the parity rules package components rely on',
  async () => {
    const css = await compileConsumerCss([
      // Button.tsx, dialog.tsx, UserChip.tsx, ObjectRow.tsx.
      'bg-accent-primary',
      'space-y-1.5',
      'rounded-(--radius-pill)',
      'leading-tight',
      'text-xs',
      'text-text-success-label',
      'text-text-info-label',
      'text-text-warning-label',
      'text-text-danger-label',
    ]);

    // v3 Preflight pins (compat.css base layer).
    expect(css).toContain(
      'button:not(:disabled), [role="button"]:not(:disabled) { cursor: pointer; }',
    );
    expect(css).toContain('input::placeholder, textarea::placeholder { color: rgb(var(--text-placeholder)); }');
    expect(css).toContain('border-color: rgb(var(--border-default-fallback));');

    // v3 `space-y` selector, not the v4 `> :not(:last-child)` shape.
    expect(css).toContain('.space-y-1\\.5 > :not([hidden]) ~ :not([hidden])');
    // v4's built-in rule also adds the gap to the preceding sibling; the compat
    // utility must cancel it so the gap is applied once.
    expect(css).toMatch(/\.space-y-1\\\.5 > :not\(:last-child\) \{\s*margin-block-end: 0;/);
    expect(css).toContain(
      'margin-top: calc(calc(var(--spacing) * 1.5) * calc(1 - var(--tw-space-y-reverse)));',
    );

    // Token color utility inlines the theme value.
    expect(css).toContain('.bg-accent-primary { background-color: rgb(var(--accent-primary)); }');
    expect(css).toContain('.text-text-success-label { color: rgb(var(--text-success-label)); }');
    expect(css).toContain('.text-text-info-label { color: rgb(var(--text-info-label)); }');
    expect(css).toContain('.text-text-warning-label { color: rgb(var(--text-warning-label)); }');
    expect(css).toContain('.text-text-danger-label { color: rgb(var(--text-danger-label)); }');

    // The token-backed pill radius compiles to the token variable.
    expect(css).toContain('.rounded-\\(--radius-pill\\) { border-radius: var(--radius-pill); }');

    // The legacy leading pin survives with the v3 value (not the token var).
    expect(css).toContain('.leading-tight { --tw-leading: 1.25; line-height: 1.25; }');

    // v3 text-xs/sm/lg/xl utilities had no line-height companion. Keep the
    // representative text utility size-only so it inherits the body leading.
    const textXsRule = css.match(/\.text-xs \{[^}]+\}/)?.[0];
    expect(textXsRule).toBeDefined();
    expect(textXsRule).not.toContain('line-height:');

    // The documented Tailwind layer order leaves the real base token after
    // theme-layer self references, so rounded-pill keeps its 9999px value.
    const layerOrder = css.indexOf('@layer theme, base, components, utilities;');
    const themeRadius = css.indexOf('--radius-pill: var(--radius-pill);');
    const tokenRadius = css.indexOf('--radius-pill: 9999px;');
    expect(layerOrder).toBeGreaterThan(-1);
    expect(themeRadius).toBeGreaterThan(layerOrder);
    expect(tokenRadius).toBeGreaterThan(themeRadius);

    // R3: the removed doubled-class override must not come back.
    expect(css).not.toContain('.rounded-full.rounded-full');
  },
  COMPILE_TIMEOUT,
);

it(
  'space-y variants compose and hidden children stay out of the chain',
  async () => {
    const css = await compileConsumerCss(['space-y-2', 'sm:space-y-4']);

    // Base rule keeps the v3 selector and value (--spacing * 2 = 0.5rem).
    const baseRule = css.indexOf('.space-y-2 > :not([hidden]) ~ :not([hidden])');
    expect(baseRule).toBeGreaterThan(-1);
    expect(css.slice(baseRule)).toContain(
      'margin-top: calc(calc(var(--spacing) * 2) * calc(1 - var(--tw-space-y-reverse)));',
    );

    // Responsive override composes: the sm rule carries the v3 selector and
    // the 4-unit value inside the 40rem media query (the deleted bare shim
    // pinned these to 8px at every width).
    const mediaStart = css.indexOf('@media (width >= 40rem)');
    const smRule = css.indexOf('.sm\\:space-y-4 > :not([hidden]) ~ :not([hidden])');
    expect(mediaStart).toBeGreaterThan(-1);
    expect(smRule).toBeGreaterThan(mediaStart);
    expect(css.slice(smRule)).toContain(
      'margin-top: calc(calc(var(--spacing) * 4) * calc(1 - var(--tw-space-y-reverse)));',
    );

    // `:not([hidden]) ~ :not([hidden])` on both sides is what keeps a hidden
    // first child from granting the first visible child a top margin.
    expect(css).toContain('.space-y-2 > :not([hidden]) ~ :not([hidden])');
  },
  COMPILE_TIMEOUT,
);

it(
  'directional and responsive radius overrides are not outranked',
  async () => {
    const css = await compileConsumerCss([
      'rounded-(--radius-pill)',
      'rounded-l-none',
      'md:rounded-md',
    ]);

    const pillRule = css.indexOf('.rounded-\\(--radius-pill\\)');
    const leftRule = css.indexOf('.rounded-l-none');
    expect(pillRule).toBeGreaterThan(-1);
    // Later same-specificity longhand beats the shorthand: directional
    // overrides win without the deleted `.rounded-full.rounded-full` hack.
    expect(leftRule).toBeGreaterThan(pillRule);
    expect(css.slice(leftRule)).toContain(
      '.rounded-l-none { border-top-left-radius: 0; border-bottom-left-radius: 0; }',
    );

    const mediaStart = css.indexOf('@media (width >= 48rem)');
    const mdRule = css.indexOf('.md\\:rounded-md');
    expect(mediaStart).toBeGreaterThan(-1);
    expect(mdRule).toBeGreaterThan(mediaStart);
    expect(css.slice(mdRule)).toContain('border-radius: var(--radius-md);');
  },
  COMPILE_TIMEOUT,
);

it(
  'documented imports ship the RichEditor placeholder rule (#1167)',
  async () => {
    const css = await compileConsumerCss([]);

    const rule = css.match(/\.rich-editor \.is-editor-empty:first-child::before \{[^}]+\}/)?.[0];
    expect(rule).toBeDefined();
    // The extension only sets the attribute; this rule draws it, out of the click path and
    // without giving the empty first line extra height.
    expect(rule).toContain('content: attr(data-placeholder);');
    expect(rule).toContain('float: left;');
    expect(rule).toContain('height: 0;');
    expect(rule).toContain('pointer-events: none;');
    // The muted text token, not a raw hex outside the token files.
    expect(rule).toContain('color: rgb(var(--text-muted));');
  },
  COMPILE_TIMEOUT,
);

it(
  'documented imports ship overlay motion, timing tokens and global reduced motion',
  async () => {
    const css = await compileConsumerCss(POPPER_CONTENT_MOTION.split(' '));

    expect(css).toContain('@keyframes enter');
    expect(css).toContain('animation: enter');
    expect(css).not.toContain('animation: exit');
    expect(css).not.toContain('[data-state="closed"]');
    expect(css).not.toContain('zoom-in-95');
    expect(css).toContain('--tw-enter-opacity: 0;');
    expect(css).not.toContain('slide-in-from-top-2');
    expect(css).toContain('--tw-animation-duration: var(--motion-duration-base);');
    expect(css).toContain('--tw-ease: var(--motion-ease-enter);');
    expect(css).toContain('[data-state="delayed-open"]');
    expect(css).toContain('[data-state="instant-open"]');
    expect(css).toContain('--motion-duration-fast: 110ms;');
    expect(css).toContain('--motion-duration-base: 150ms;');
    expect(css).toContain('--motion-duration-slow: 200ms;');
    expect(css).toContain('--motion-ease-standard: cubic-bezier(0.2, 0.7, 0.25, 1);');
    expect(css).toContain('--motion-ease-enter: cubic-bezier(0.15, 0.65, 0.25, 1);');
    expect(css).toContain('--motion-ease-exit: cubic-bezier(0.35, 0, 0.65, 1);');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain(":root:not([data-motion='on'])");
    expect(css).toContain('animation-duration: 0.01ms !important;');
    expect(css).toContain('animation-iteration-count: 1 !important;');
    expect(css).toContain('transition-duration: 0ms !important;');
    expect(css).toContain('scroll-behavior: auto !important;');
  },
  COMPILE_TIMEOUT,
);

it(
  'documented imports compile the delayed tooltip entrance with shared timing',
  async () => {
    const css = await compileConsumerCss(TOOLTIP_CONTENT_MOTION.split(' '));
    const delayed = String.raw`.data-\[state\=delayed-open\]\:`;
    const state = '[data-state="delayed-open"]';
    const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    const ruleBody = (utility: string) =>
      css.match(new RegExp(`${escapeRegExp(`${delayed}${utility}${state}`)} \\{([^}]+)\\}`))?.[1];

    // Match declarations rather than spacing: tw-animate-css 1.5 adds spaces between var() args and around `/`.
    expect(ruleBody('animate-in')).toMatch(/animation:\s*enter\s+var\(--tw-animation-duration,\s*var\(--tw-duration,\s*\.15s\)\)\s*var\(--tw-ease,\s*ease\)/);
    expect(ruleBody('fade-in-0')).toContain('--tw-enter-opacity: 0;');
    expect(ruleBody('animation-duration-base')).toContain('--tw-animation-duration: var(--motion-duration-base);');
    expect(ruleBody('ease-enter')).toContain('--tw-ease: var(--motion-ease-enter);');
    expect(css).not.toContain('[data-state="instant-open"]');
  },
  COMPILE_TIMEOUT,
);

it('resolves accent and focus utilities through the public semantic tokens (#2028 SHE-28)', async () => {
  const css = await compileConsumerCss(['bg-accent-primary', 'ring-focus-ring']);
  expect(css).toContain('.bg-accent-primary { background-color: rgb(var(--accent-primary)); }');
  expect(css).toContain('--tw-ring-color: rgb(var(--focus-ring));');
  expect(css).toContain('--accent-primary: var(--color-neon-lime);');
});

it(
  'documented imports give the control border a value without the platform tokens (#3265)',
  async () => {
    // Checkbox, RadioGroupItem, Input and Select draw their identifying border with `border-border-control`.
    const css = await compileConsumerCss(['border-border-control']);

    expect(css).toContain('--color-storm-cloud: 102 112 131;');
    expect(css).toContain('.border-border-control { border-color: rgb(var(--border-control, var(--color-storm-cloud))); }');
  },
  COMPILE_TIMEOUT,
);

// rq17 Q67 (#3764): StatusBadge's neutral dot and StatusBadgeFrame's muted dot share `bg-accent-neutral` (one tone table),
// so the documented recipe must map it, not only the full `index.css` entry.
it(
  'documented imports emit the shared neutral status dot colour',
  async () => {
    const css = await compileConsumerCss(['bg-accent-neutral']);

    expect(css).toContain('.bg-accent-neutral { background-color: rgb(var(--accent-neutral)); }');
  },
  COMPILE_TIMEOUT,
);
