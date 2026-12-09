import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusBadgeFrame, type StatusBadgeTone } from '../../badges/StatusBadgeFrame';
import { StatusBadge, type Tone } from '../StatusBadge';

// rq17 Q67 (#3764): one tone table gives both status badges the same label and dot colour; each keeps its own background.
const dotOf = (badge: HTMLElement) => Array.from((badge.firstElementChild as HTMLElement).classList).filter((name) => name.startsWith('bg-'));
const labelOf = (badge: HTMLElement) => Array.from(badge.classList).filter((name) => name.startsWith('text-text-'));

describe('StatusBadge and StatusBadgeFrame share one tone colour table', () => {
  it.each([
    { tone: 'success', frameTone: 'success' },
    { tone: 'warning', frameTone: 'warning' },
    { tone: 'danger', frameTone: 'danger' },
    { tone: 'neutral', frameTone: 'muted' },
  ] as { tone: Tone; frameTone: StatusBadgeTone }[])('draws the $tone dot and label the same in both badges', ({ tone, frameTone }) => {
    const pill = render(<StatusBadge tone={tone} dot>pill</StatusBadge>).getByText('pill');
    const frame = render(<StatusBadgeFrame appearance="compact" tone={frameTone} dot>frame</StatusBadgeFrame>).getByText('frame');
    expect(dotOf(frame)).toEqual(dotOf(pill));
    expect(labelOf(frame)).toEqual(labelOf(pill));
  });
});
