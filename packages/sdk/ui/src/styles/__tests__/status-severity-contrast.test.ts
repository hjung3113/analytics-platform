import fs from 'node:fs';
/**
 * #525: WCAG AA (4.5:1) contrast regression guard for status/severity label
 * text. The design review measured the *base* status/severity hues as label
 * foreground failing 4.5:1 (2.25:1-3.91:1 for 6 of 8 reporter statuses; all
 * 4 severity levels once the raw-triplet CSS syntax bug is also fixed).
 * Fix: a paired `-label` token per hue, same hue darkened only, used for
 * label text; the base token stays for the dot/tint. This test computes the
 * actual contrast ratio from tokens.css itself (not a hand-copied number),
 * so a future edit to any of these values gets caught here if it regresses
 * below AA — parsed with postcss, same technique as token-fidelity.node.test.ts.
 */
import path from 'node:path';
import { render } from '@testing-library/react';
import postcss from 'postcss';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { StatusBadgeFrame } from '../../badges/StatusBadgeFrame';
import { DetailPanelHeader, type DetailPanelKind } from '../../panel/DetailPanelHeader';
import { checkTheme } from '../../theme/checkTheme';
import { themeVariables } from '../../theme/themePreference';

const TOKENS_CSS_PATH = path.resolve(__dirname, '../tokens.css');

function parseCustomProps(cssPath: string, selector = ':root'): Map<string, string> {
  const source = fs.readFileSync(cssPath, 'utf-8');
  const root = postcss.parse(source);
  const props = new Map<string, string>();
  root.walkRules((rule) => {
    if (rule.selectors.includes(selector)) {
      rule.walkDecls(/^--/, (decl) => {
        props.set(decl.prop, decl.value.trim());
      });
    }
  });
  return props;
}

/** Resolve a token's value to an [r,g,b] triple, following `var(--x)` aliases. */
function resolveRgb(props: Map<string, string>, tokenName: string): [number, number, number] {
  const value = props.get(tokenName);
  if (value === undefined) throw new Error(`token not found: ${tokenName}`);
  const varMatch = value.match(/^var\((--[\w-]+)\)$/);
  const indirectName = varMatch?.[1];
  if (indirectName !== undefined) return resolveRgb(props, indirectName);
  const parts = value.split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    throw new Error(`${tokenName} is not an R G B triple: "${value}"`);
  }
  return parts as [number, number, number];
}

function linearize(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function blend(
  fg: [number, number, number],
  bg: [number, number, number],
  alpha: number,
): [number, number, number] {
  const [fr, fg2, fb] = fg;
  const [br, bg2, bb] = bg;
  return [
    fr * alpha + br * (1 - alpha),
    fg2 * alpha + bg2 * (1 - alpha),
    fb * alpha + bb * (1 - alpha),
  ];
}

const WCAG_AA_TEXT = 4.5;

// An imported accent can carry a deeper selected surface than any built-in theme.
const ownTheme = {
  version: 1,
  from: 'blue',
  accent: { base: '#172554', hover: '#111b40', soft: '#edf2fa', row: '#b0b0b0' },
} as const;
const defaults = parseCustomProps(TOKENS_CSS_PATH);
const badgeThemes = [
  ...['blue', 'violet', 'green'].map((name) => ({
    name,
    props: new Map([
      ...defaults,
      ...parseCustomProps(path.resolve(__dirname, '../themes.css'), `:root[data-theme="${name}"]`),
    ]),
  })),
  { name: 'own', props: new Map([...defaults, ...Object.entries(themeVariables(ownTheme))]) },
];

describe('#4765 tinted badge contrast (WCAG AA)', () => {
  it('uses an importable own accent for the deeper selected surface', () => {
    expect(checkTheme(ownTheme)).toMatchObject({ ok: true });
  });

  it.each([
    { label: 'Dashboard permission request', tint: '--accent-warn', color: '--text-warning-label', surfaces: ['card', 'row-hover'] },
    { label: 'Integration information queue', tint: '--accent-info', color: '--text-info-label', surfaces: ['card'] },
    { label: 'Task request reject action on hover', tint: '--accent-danger', color: '--text-danger-label', surfaces: ['card'] },
  ])('keeps the $label label readable on its 10% tint', ({ tint, color, surfaces }) => {
    for (const { name, props } of badgeThemes) {
      for (const surface of surfaces) {
        const painted = blend(resolveRgb(props, tint), resolveRgb(props, `--surface-${surface}`), 0.10)
          .map(Math.round) as [number, number, number];
        expect.soft(contrastRatio(resolveRgb(props, color), painted), `${name} ${surface}`)
          .toBeGreaterThanOrEqual(WCAG_AA_TEXT);
      }
    }
  });

  it.each(['success', 'warning', 'danger', 'muted', 'internal-todo', 'internal-doing', 'internal-done'] as const)(
    'keeps the %s frame readable with its painted tint',
    (tone) => {
      const { getAllByText } = render(createElement('div', null,
        createElement(StatusBadgeFrame, { appearance: 'link', tone, children: 'Example' }),
        createElement(StatusBadgeFrame, { appearance: 'compact', tone, children: 'Example', dot: true }),
      ));
      for (const badge of getAllByText('Example')) {
        const [text] = [...badge.classList].filter((part) => /^text-(text|status)-/.test(part));
        const followsRow = badge.classList.contains('row-tinted-label');
        const tint = badge.style.getPropertyValue('--status-badge-tint') || badge.className;
        const rgbTint = tint.match(/rgb\(var\((--[\w-]+)\)\s*\/\s*(0\.12)\)/);
        const utilityTint = tint.match(/\bbg-(status-[\w-]+)\/12\b/);
        const tintToken = rgbTint?.[1] ?? (utilityTint?.[1] && `--${utilityTint[1]}`);
        if (text === undefined || !tintToken) throw new Error(`Missing badge colours for ${tone}`);

        for (const { name, props } of badgeThemes) {
          for (const surface of ['card', 'canvas', 'row-hover', 'row-selected', 'detail']) {
            const color = surface === 'row-selected' && followsRow
              ? 'text-text-primary'
              : text;
            const fill = blend(resolveRgb(props, tintToken), resolveRgb(props, `--surface-${surface}`), 0.12)
              .map(Math.round) as [number, number, number];
            expect.soft(contrastRatio(resolveRgb(props, `--${color.slice(5)}`), fill), `${name} ${surface}`)
              .toBeGreaterThanOrEqual(WCAG_AA_TEXT);
          }
        }
      }
    },
  );
});

describe('#3764 muted StatusBadgeFrame contrast (WCAG AA)', () => {
  const defaults = parseCustomProps(TOKENS_CSS_PATH);
  const violet = new Map([
    ...defaults,
    ...parseCustomProps(path.resolve(__dirname, '../themes.css'), ':root[data-theme="violet"]'),
  ]);
  const green = new Map([
    ...defaults,
    ...parseCustomProps(path.resolve(__dirname, '../themes.css'), ':root[data-theme="green"]'),
  ]);
  const surfaces = [
    { name: 'canvas', token: '--surface-canvas', props: defaults },
    { name: 'card', token: '--surface-card', props: defaults },
    { name: 'hover', token: '--surface-row-hover', props: defaults },
    { name: 'default selected', token: '--surface-row-selected', props: defaults },
    { name: 'violet selected', token: '--surface-row-selected', props: violet },
    { name: 'green selected', token: '--surface-row-selected', props: green },
  ];

  it.each([
    { appearance: 'compact', dot: true },
    { appearance: 'compact', dot: false },
    { appearance: 'link', dot: false },
  ] as const)('keeps the muted $appearance label readable on every tinted surface (dot: $dot)', ({ appearance, dot }) => {
    const { getByText } = render(createElement(StatusBadgeFrame, {
      appearance,
      tone: 'muted',
      dot,
      children: 'Closed',
    }));
    const badge = getByText('Closed');
    const foreground = badge.className.match(/(?:^| )text-(text-[\w-]+)(?: |$)/)?.[1];
    const tint = badge.classList.contains('bg-(--status-badge-tint)')
      ? badge.style.getPropertyValue('--status-badge-tint')
      : badge.className;
    const tintMatch = tint.match(/rgb\(var\((--[\w-]+)\)\s*\/\s*(0\.12)\)/);
    if (!foreground || !tintMatch?.[1] || !tintMatch[2]) {
      throw new Error(`Missing foreground or 12% tint for muted badge: ${badge.outerHTML}`);
    }

    for (const surface of surfaces) {
      const label = resolveRgb(surface.props, `--${foreground}`);
      const tintColor = resolveRgb(surface.props, tintMatch[1]);
      const background = blend(tintColor, resolveRgb(surface.props, surface.token), Number(tintMatch[2]));
      expect.soft(contrastRatio(label, background), surface.name).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    }
  });
});

describe('#525 status/severity label contrast (WCAG AA)', () => {
  const props = parseCustomProps(TOKENS_CSS_PATH);
  const canvas = resolveRgb(props, '--color-pitch-black');

  // storm-cloud is a non-text boundary and dot colour now (tokens.css); text uses --text-muted and the -label pairs.
  it('--color-storm-cloud (control boundary) clears 3:1 on canvas', () => {
    const stormCloud = resolveRgb(props, '--color-storm-cloud');
    expect(contrastRatio(stormCloud, canvas)).toBeGreaterThanOrEqual(3);
  });

  const reporterStatuses = [
    'received',
    'reviewing',
    'assigned',
    'progress',
    'prep',
    'resolved',
    'reopened',
    'closed',
  ] as const;

  for (const status of reporterStatuses) {
    it(`--status-reporter-${status}-label clears 4.5:1 on the base hue's own 14% tint`, () => {
      const baseHue = resolveRgb(props, `--status-reporter-${status}`);
      const labelColor = resolveRgb(props, `--status-reporter-${status}-label`);
      const tintBackground = blend(baseHue, canvas, 0.14);
      expect(contrastRatio(labelColor, tintBackground)).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    });
  }

  const severityLevels = ['low', 'medium', 'high', 'critical'] as const;

  for (const level of severityLevels) {
    it(`--severity-${level}-label clears 4.5:1 on the base hue's own 12% tint`, () => {
      const baseHue = resolveRgb(props, `--severity-${level}`);
      const labelColor = resolveRgb(props, `--severity-${level}-label`);
      const tintBackground = blend(baseHue, canvas, 0.12);
      expect(contrastRatio(labelColor, tintBackground)).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    });
  }
});

const internalTaskStatuses = [
  'backlog',
  'todo',
  'doing',
  'review',
  'done',
  'released',
  'reopened',
] as const;

const internalTaskBadgeSurfaces = [
  '--surface-canvas',
  '--surface-card',
  '--surface-card-elevated',
  '--surface-row-hover',
  '--surface-row-selected',
  '--surface-detail',
] as const;

describe('#799 internal Task status label contrast (WCAG AA)', () => {
  const props = parseCustomProps(TOKENS_CSS_PATH);

  it.each(
    internalTaskStatuses.flatMap((status) =>
      internalTaskBadgeSurfaces.map((surfaceToken) => ({ status, surfaceToken })),
    ),
  )(
    '--status-internal-$status-label clears 4.5:1 on its 12% tint over $surfaceToken',
    ({ status, surfaceToken }) => {
      const baseHue = resolveRgb(props, `--status-internal-${status}`);
      const labelColor = resolveRgb(props, `--status-internal-${status}-label`);
      const surfaceColor = resolveRgb(props, surfaceToken);
      // Browsers paint the tint as 8-bit sRGB: measure the rounded pixel, not the
      // float blend (done-label once passed at 4.506 in float and painted 4.49).
      const tintBackground = blend(baseHue, surfaceColor, 0.12).map(Math.round) as [
        number,
        number,
        number,
      ];

      expect(contrastRatio(labelColor, tintBackground)).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    },
  );
});

const semanticTextLabelPairs = [
  ['success', '--text-success', '--text-success-label', [24, 168, 107]],
  ['info', '--text-info', '--text-info-label', [0, 169, 224]],
  ['warning', '--text-warning', '--text-warning-label', [165, 99, 0]],
  ['danger', '--text-danger', '--text-danger-label', [217, 45, 58]],
] as const;

const semanticTextSurfaces = [
  '--surface-canvas',
  '--surface-card',
  '--surface-card-elevated',
  '--surface-sidebar',
  '--surface-row-hover',
  '--surface-row-selected',
  '--surface-blocked',
  '--surface-field-filled',
] as const;

describe('#750 semantic text label contrast (WCAG AA)', () => {
  const props = parseCustomProps(TOKENS_CSS_PATH);

  it('keeps the base semantic text colors unchanged', () => {
    for (const [, baseToken, , expectedRgb] of semanticTextLabelPairs) {
      expect(resolveRgb(props, baseToken)).toEqual(expectedRgb);
    }
  });

  it.each(
    semanticTextLabelPairs.flatMap(([name, baseToken, labelToken]) =>
      semanticTextSurfaces.map((surfaceToken) => ({
        name,
        baseToken,
        labelToken,
        surfaceToken,
      })),
    ),
  )('$labelToken clears 4.5:1 on $surfaceToken', ({ labelToken, surfaceToken }) => {
    const labelColor = resolveRgb(props, labelToken);
    const surfaceColor = resolveRgb(props, surfaceToken);
    expect(contrastRatio(labelColor, surfaceColor)).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });

  it.each(semanticTextLabelPairs)(
    '--text-%s-label clears 4.5:1 on its 14% card tint',
    (_name, baseToken, labelToken) => {
      const baseHue = resolveRgb(props, baseToken);
      const labelColor = resolveRgb(props, labelToken);
      const card = resolveRgb(props, '--surface-card');
      const tintBackground = blend(baseHue, card, 0.14);
      expect(contrastRatio(labelColor, tintBackground)).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    },
  );

  const badgeSurfaces = [
    { name: 'canvas row', surfaceToken: '--surface-canvas', blocked: false },
    { name: 'card', surfaceToken: '--surface-card', blocked: false },
    { name: 'hovered row', surfaceToken: '--surface-row-hover', blocked: false },
    { name: '60% blocked row over canvas', surfaceToken: '--surface-blocked', blocked: true },
  ] as const;
  const badgePairs = semanticTextLabelPairs.filter(([name]) =>
    ['success', 'warning', 'danger'].includes(name),
  );

  it.each(
    badgePairs.flatMap(([name, baseToken, labelToken]) =>
      badgeSurfaces.map((surface) => ({ name, baseToken, labelToken, surface })),
    ),
  )(
    '$labelToken clears 4.5:1 on its 12% tint over $surface.name',
    ({ baseToken, labelToken, surface }) => {
      const baseHue = resolveRgb(props, baseToken);
      const labelColor = resolveRgb(props, labelToken);
      const rowSurface = resolveRgb(props, surface.surfaceToken);
      const canvas = resolveRgb(props, '--surface-canvas');
      const rowBackground = surface.blocked ? blend(rowSurface, canvas, 0.6) : rowSurface;
      const tintBackground = blend(baseHue, rowBackground, 0.12);
      expect(contrastRatio(labelColor, tintBackground)).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    },
  );

  it('--text-danger-label clears 4.5:1 on the blocked Milestone badge tint over a selected row', () => {
    const selectedTint = blend(
      resolveRgb(props, '--text-danger'),
      resolveRgb(props, '--surface-row-selected'),
      0.12,
    );
    expect(
      contrastRatio(resolveRgb(props, '--text-danger-label'), selectedTint),
    ).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });
});

// #5131: the entity name chip in a detail head is small text on its kind tint (DESIGN.md: a badge label clears 4.5:1 on the
// surface mixed with the tint). The colour is read from the rendered chip, so a kind that goes back to its vivid accent fails.
describe('#5131 detail head entity name contrast (WCAG AA)', () => {
  const props = parseCustomProps(TOKENS_CSS_PATH);
  const card = resolveRgb(props, '--surface-card');
  const kindLabels: Record<DetailPanelKind, string> = {
    voc: 'VOC',
    finding: 'Finding',
    task: 'Task',
    task_request: 'Task 요청',
    survey: '설문',
    cluster: '반복 VOC',
    milestone: 'Milestone',
  };

  it.each(Object.keys(kindLabels) as DetailPanelKind[])(
    'kind="%s": the entity name clears 4.5:1 on its 12% kind tint over card',
    (kind) => {
      const { container, getByText } = render(
        createElement(DetailPanelHeader, { kind, id: 'X-1', onClose: () => {} }),
      );
      const chip = getByText(kindLabels[kind]);
      const header = container.querySelector(`[data-kind="${kind}"]`) as HTMLElement;
      const text = [...chip.classList].find((part) => /^text-(text|accent|status)-/.test(part));
      const tintToken = header.style
        .getPropertyValue('--detail-panel-kind-tint')
        .match(/rgb\(var\((--[\w-]+)\)\s*\/\s*0\.12\)/)?.[1];
      if (text === undefined || tintToken === undefined) throw new Error(`Missing chip colours for ${kind}`);

      const tint = blend(resolveRgb(props, tintToken), card, 0.12).map(Math.round) as [number, number, number];
      expect(contrastRatio(resolveRgb(props, `--${text.slice('text-'.length)}`), tint)).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
    },
  );
});


it.each(['blue', 'violet', 'green'])('keeps the %s table highlight edge distinct and its card text readable', theme => {
  const defaults = parseCustomProps(TOKENS_CSS_PATH);
  const platform = parseCustomProps(path.resolve(__dirname, '../platform-tokens.css'));
  const overrides = parseCustomProps(path.resolve(__dirname, '../themes.css'), `:root[data-theme="${theme}"]`);
  const props = new Map([...defaults, ...platform, ...overrides]);
  const accent = resolveRgb(props, '--accent-primary');
  const card = resolveRgb(props, '--surface-card');

  // #4639: the chart selection line no longer follows the accent (theme-roles.node.test.ts pins its blue).
  for (const surface of ['--surface-card', '--surface-row-hover', '--surface-row-selected']) {
    expect(contrastRatio(accent, resolveRgb(props, surface)), surface).toBeGreaterThanOrEqual(3);
  }
  for (const text of ['--text-primary', '--text-secondary', '--text-muted', '--text-link',
    '--text-success-label', '--text-info-label', '--text-warning-label', '--text-danger-label']) {
    expect(contrastRatio(resolveRgb(props, text), card), text).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  }
});
