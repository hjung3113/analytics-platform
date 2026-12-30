import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import postcss from 'postcss';
import { type ReporterFacingStatusEnum, ReporterStatusBadge } from '../ReporterStatusBadge.js';

const cases: Array<{ status: ReporterFacingStatusEnum; label: string }> = [
  { status: 'received', label: '접수됨' },
  { status: 'reviewing', label: '검토 중' },
  { status: 'assigned', label: '담당자 배정됨' },
  { status: 'progress', label: '처리 중' },
  { status: 'prep', label: '해결 준비 중' },
  { status: 'resolved', label: '해결됨' },
  { status: 'reopened', label: '다시 처리 중' },
  { status: 'closed', label: '종료됨' },
];

describe('ReporterStatusBadge', () => {
  it('keeps the rendered preparation label readable on its rounded amber canvas tint', () => {
    render(<ReporterStatusBadge status="prep" label="Example" />);
    const badge = screen.getByText('Example');
    expect(badge).toHaveClass('bg-(--status-badge-tint)');
    const foreground = badge.className.match(/\btext-((?:text|status)-[\w-]+)/)?.[1];
    const tint = badge.style.getPropertyValue('--status-badge-tint');
    const [, tintToken, opacity] = /^rgb\(var\((--[\w-]+)\)\s*\/\s*([\d.]+)\)$/.exec(tint) ?? [];
    if (!foreground || !tintToken || !opacity) throw new Error('Missing rendered preparation colours');

    const require = createRequire(import.meta.url);
    const css = postcss.parse(readFileSync(require.resolve('@ap/ui/styles/tokens.css'), 'utf8'));
    const tokens = new Map<string, string>();
    css.walkRules((rule) => {
      if (rule.selectors.includes(':root')) {
        rule.walkDecls(/^--/, ({ prop, value }) => { tokens.set(prop, value); });
      }
    });
    type Rgb = [number, number, number];
    const rgb = (token: string): Rgb => {
      const value = tokens.get(token);
      const alias = value?.match(/^var\((--[\w-]+)\)$/)?.[1];
      if (alias) return rgb(alias);
      if (!value || !/^\d+ \d+ \d+$/.test(value)) throw new Error(`Missing RGB token ${token}`);
      return value.split(' ').map(Number) as Rgb;
    };
    const [canvasRed, canvasGreen, canvasBlue] = rgb('--surface-canvas');
    const [tintRed, tintGreen, tintBlue] = rgb(tintToken);
    const alpha = Number(opacity);
    const blend = (tinted: number, ground: number) => Math.round(tinted * alpha + ground * (1 - alpha));
    const painted: Rgb = [blend(tintRed, canvasRed), blend(tintGreen, canvasGreen), blend(tintBlue, canvasBlue)];
    const linear = (channel: number) => {
      const srgb = channel / 255;
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]: Rgb) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    const a = luminance(rgb(`--${foreground}`));
    const b = luminance(painted);
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
  for (const { status, label } of cases) {
    it(`renders Korean label "${label}" for status="${status}"`, () => {
      render(<ReporterStatusBadge status={status} />);
      expect(screen.getByText(label)).toBeInTheDocument();
    });

    it(`sets data-token to --status-reporter-${status}`, () => {
      const { container } = render(<ReporterStatusBadge status={status} />);
      const badge = container.querySelector(`[data-token="--status-reporter-${status}"]`);
      expect(badge).not.toBeNull();
    });

    it(`uses a readable label color for ${status} over the 14% tint`, () => {
      const { container } = render(<ReporterStatusBadge status={status} />);
      const badge = container.querySelector(
        `[data-token="--status-reporter-${status}"]`,
      ) as HTMLElement;
      expect(badge).toHaveClass(
        status === 'prep' ? 'text-text-secondary' : `text-status-reporter-${status}-label`,
        'row-tinted-label',
      );
      expect(badge.style.getPropertyValue('--status-badge-tint')).toBe(
        `rgb(var(--status-reporter-${status}) / 0.14)`,
      );
    });
  }

  it.each(cases)('keeps the default pill geometry and tint for $status', ({ status }) => {
    const { container } = render(<ReporterStatusBadge status={status} />);
    const badge = container.firstElementChild as Element;
    expect(badge.className).toBe(
      `inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${status === 'prep' ? 'text-text-secondary' : `text-status-reporter-${status}-label`} bg-(--status-badge-tint) row-tinted-label`,
    );
    expect(badge.firstElementChild?.className).toBe(`inline-block h-1.5 w-1.5 rounded-full bg-status-reporter-${status}`);
  });

  it.each(cases)('in a list, $status is a dot and a word unless it needs attention', ({ status, label }) => {
    const { container } = render(<ReporterStatusBadge status={status} appearance="list" />);
    const badge = container.firstElementChild as Element;
    expect(badge).toHaveTextContent(label);
    expect(badge.querySelector(`.bg-status-reporter-${status}`)).not.toBeNull();
    expect(/(^| )bg-/.test(badge.className)).toBe(status === 'reopened');
  });

  it.each(['received', 'reopened'] as const)('in a list, %s shows the word its caller gives', (status) => {
    const { container } = render(<ReporterStatusBadge status={status} appearance="list" label="Other word" />);
    expect(container.firstElementChild?.textContent).toBe('Other word');
  });

  it('hangs exactly its own padding outside a list column, so its dot stands under the other dots', () => {
    const { container } = render(<ReporterStatusBadge status="reopened" appearance="list" />);
    const classes = (container.firstElementChild as Element).className;
    const step = (name: string) => new RegExp(`(?:^| )${name}-([\\d.]+)(?: |$)`).exec(classes)?.[1];
    expect(step('px')).toBeDefined();
    expect(step('-ml')).toBe(step('px'));
    expect(step('-my')).toBe(step('py'));
  });
});
