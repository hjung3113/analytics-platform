/// <reference types="@testing-library/jest-dom" />
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
import { DetailPanelFullscreenContext, useDetailPanelEscape } from '../DetailPanelFullscreenContext.js';
import { DetailPanelHeader } from '../DetailPanelHeader.js';
import type { DetailPanelKind } from '../DetailPanelHeader.js';

// #525: the tokens are raw RGB triplets, so tint CSS needs an `rgb(...)`
// wrapper. The exact tint assertion below catches a bare `var(--color-X)`,
// which jsdom's CSSOM does not validate when reading the style back.
// #5131: the chip text is the shared `-label` colour of its hue (DESIGN.md badge rule: 4.5:1 on the surface mixed with
// the 12% kind tint); the stripe and dot keep the vivid accent.
type KindAccent = { token: string; bgClass: string; textClass: string };

const KIND_ACCENT = {
  voc: { token: '--color-aether-blue', bgClass: 'bg-accent-voc', textClass: 'text-accent-voc' },
  finding: {
    token: '--color-emerald',
    bgClass: 'bg-accent-success',
    textClass: 'text-text-success-label',
  },
  task: { token: '--color-amethyst', bgClass: 'bg-accent-task', textClass: 'text-status-internal-review-label' },
  task_request: {
    token: '--color-amber',
    bgClass: 'bg-accent-warn',
    textClass: 'text-text-warning-label',
  },
  survey: {
    token: '--color-cyan-spark',
    bgClass: 'bg-accent-info',
    textClass: 'text-text-info-label',
  },
  cluster: { token: '--color-amber', bgClass: 'bg-accent-warn', textClass: 'text-text-warning-label' },
  milestone: {
    token: '--color-amber',
    bgClass: 'bg-accent-warn',
    textClass: 'text-text-warning-label',
  },
} satisfies Record<DetailPanelKind, KindAccent>;

const KIND_LABELS: Record<DetailPanelKind, string> = {
  voc: 'VOC',
  finding: 'Finding',
  task: 'Task',
  task_request: 'Task 요청',
  survey: '설문',
  cluster: '반복 VOC',
  milestone: 'Milestone',
};

const kinds = Object.keys(KIND_ACCENT) as DetailPanelKind[];

function PanelWithHeader({ onClose }: { onClose: () => void }) {
  return (
    <section onKeyDown={useDetailPanelEscape(onClose)}>
      <DetailPanelHeader onClose={onClose} />
    </section>
  );
}

describe('DetailPanelHeader — kind accent stripe', () => {
  for (const kind of kinds) {
    it(`kind="${kind}" sets data-kind attribute`, () => {
      const { container } = render(
        <DetailPanelHeader kind={kind} id="V-1024" onClose={() => {}} />,
      );
      const header = container.querySelector(`[data-kind="${kind}"]`);
      expect(header).not.toBeNull();
    });
  }

  for (const kind of kinds.filter((kind) => kind !== 'milestone')) {
    it(`kind="${kind}" accent stripe uses the kind token class`, () => {
      const { container } = render(
        <DetailPanelHeader kind={kind} id="V-1024" onClose={() => {}} />,
      );
      // The first child inside the data-kind element is the accent stripe div
      const header = container.querySelector(`[data-kind="${kind}"]`);
      expect(header).not.toBeNull();
      const stripe = header?.querySelector('[aria-hidden="true"]') as HTMLElement | null;
      expect(stripe).not.toBeNull();
      expect(stripe).toHaveClass(KIND_ACCENT[kind].bgClass);
    });
  }
});

describe('DetailPanelHeader — milestone kind badge', () => {
  it.each(kinds)('renders kind="%s" as a title-case chip with a dot', (kind) => {
    const { container } = render(<DetailPanelHeader kind={kind} id="ID-1" onClose={() => {}} />);
    const chip = screen.getByText(KIND_LABELS[kind]);

    expect(chip).toHaveClass('rounded');
    expect(chip).toHaveClass('text-tiny');
    expect(chip).toHaveClass(KIND_ACCENT[kind].textClass);
    expect(chip).not.toHaveClass('uppercase');
    const dot = chip.querySelector('[aria-hidden="true"]');
    expect(dot).not.toBeNull();
    expect(dot).toHaveClass(KIND_ACCENT[kind].bgClass);
    const header = container.querySelector(`[data-kind="${kind}"]`) as HTMLElement;
    expect(header.style.getPropertyValue('--detail-panel-kind-tint')).toBe(
      `rgb(var(${KIND_ACCENT[kind].token}) / 0.12)`,
    );
    expect(container.querySelector(`[data-kind="${kind}"]`)).toBeInTheDocument();
  });

  it('renders the rounded title-case badge without a leading stripe', () => {
    const { container } = render(
      <DetailPanelHeader
        kind="milestone"
        id="M-21"
        onClose={() => {}}
        extras={<span data-testid="extra-slot">extra</span>}
      />,
    );

    const header = container.querySelector('[data-kind="milestone"]');
    const badge = screen.getByText('Milestone');

    expect(badge).toHaveClass('rounded');
    expect(badge).toHaveClass('text-tiny');
    expect(badge).not.toHaveClass('uppercase');
    expect((badge as HTMLElement).querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(header?.querySelector(':scope > div[aria-hidden="true"]')).toBeNull();
    expect(screen.getByText('M-21')).toBeInTheDocument();
    expect(screen.getByTestId('extra-slot')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '패널 닫기' })).toBeInTheDocument();
  });
});

describe('DetailPanelHeader — title lines', () => {
  it.each([1, 2] as const)('preserves word boundaries in title and metadata with %i title lines', (titleLines) => {
    render(
      <DetailPanelHeader
        title="장비 정기 보전 이력"
        titleLines={titleLines}
        metadata={<span>최근 보전 11/04</span>}
      />,
    );

    const heading = screen.getByRole('heading', { name: '장비 정기 보전 이력' });
    const metadata = screen.getByText('최근 보전 11/04');
    expect(heading).toHaveClass('break-keep');
    expect(heading).toHaveClass(titleLines === 2 ? 'wrap-anywhere' : 'truncate');
    expect(metadata.closest('.break-keep')).toHaveClass('wrap-normal');
  });

  it.each([{}, { titleLines: 1 }] as const)('keeps the single-line title layout with %j', options => {
    render(<DetailPanelHeader title="Record title" {...options} />);
    const heading = screen.getByRole('heading', { name: 'Record title' });
    expect(heading.closest('header')).toHaveClass('h-toolbar');
    expect(heading).toHaveClass('truncate');
  });

  it('lets the header grow for a title clamped at two lines', () => {
    render(<DetailPanelHeader title="A long record title" titleLines={2} />);
    const heading = screen.getByRole('heading', { name: 'A long record title' });
    expect(heading.closest('header')).toHaveClass('min-h-toolbar');
    expect(heading.closest('header')).not.toHaveClass('h-toolbar');
    expect(heading).toHaveClass('line-clamp-2', 'wrap-anywhere');
    expect(heading).not.toHaveClass('truncate');
  });

  it.each([1, 2] as const)('keeps the story date whole and reserves action space at 440px with %i title lines', titleLines => {
    render(
      <div style={{ width: 440 }}>
        <DetailPanelHeader
          label="설비"
          id="EQ0207"
          title="증착 2라인 챔버 B"
          titleLines={titleLines}
          metadata="최근 보전 11-04"
          onClose={() => {}}
        />
      </div>,
    );

    const date = screen.getByText('11-04');
    const title = screen.getByRole('heading', { name: '증착 2라인 챔버 B' });
    expect(date).toHaveClass('whitespace-nowrap');
    expect(date.parentElement).toHaveTextContent('최근 보전 11-04');
    expect(date.parentElement).toHaveClass('min-w-0');
    expect(title.parentElement?.parentElement).toHaveClass('flex-1', 'min-w-0');
    expect(screen.getByRole('button', { name: '패널 닫기' }).parentElement).toHaveClass('ml-auto', 'shrink-0');
  });

  it.each([1, 2] as const)('ellipsizes a 60-character metadata ID at 440px with %i title lines', titleLines => {
    const metadata = 'ABC123'.repeat(10);
    render(
      <div style={{ width: 440 }}>
        <DetailPanelHeader title="Record title" titleLines={titleLines} metadata={metadata} onClose={() => {}} />
      </div>,
    );

    expect(screen.getByText(metadata)).toHaveClass('min-w-0', 'overflow-hidden', 'text-ellipsis');
    expect(screen.getByRole('button', { name: '패널 닫기' }).parentElement).toHaveClass('ml-auto', 'shrink-0');
  });

  it('wraps and clamps a single long title token within the space before the actions', () => {
    const title = 'ABC123'.repeat(20);
    render(
      <div style={{ width: 440 }}>
        <DetailPanelHeader id="EQ0207" title={title} titleLines={2} onClose={() => {}} />
      </div>,
    );

    const heading = screen.getByRole('heading', { name: title });
    expect(heading).toHaveClass('min-w-0', 'line-clamp-2', 'break-keep', 'wrap-anywhere');
    expect(heading.parentElement).toHaveClass('min-w-0', 'max-w-full');
    expect(heading.parentElement?.parentElement).toHaveClass('flex-1', 'min-w-0');
    expect(screen.getByRole('button', { name: '패널 닫기' }).parentElement).toHaveClass('ml-auto', 'shrink-0');
  });

  it('keeps metadata beside a single-line title', () => {
    render(<DetailPanelHeader title="Record title" metadata={<span>Request</span>} />);
    const heading = screen.getByRole('heading', { name: 'Record title' });
    expect(heading.parentElement?.parentElement).toContainElement(screen.getByText('Request'));
    expect(heading.parentElement?.parentElement).not.toHaveClass('flex-col');
  });

  it('moves the kind label and metadata to a line under a two-line title', () => {
    render(<DetailPanelHeader title="A long record title" titleLines={2} label="Kind" metadata={<span>Request</span>} />);
    const heading = screen.getByRole('heading', { name: 'A long record title' });
    const titleBlock = heading.parentElement?.parentElement;
    expect(titleBlock).toHaveClass('flex-col');
    const metaRow = screen.getByText('Request').parentElement;
    expect(metaRow?.parentElement).toBe(titleBlock);
    expect(metaRow).toContainElement(screen.getByText('Kind'));
    expect(metaRow).not.toContainElement(heading);
  });

  it.each([1, 2] as const)('keeps each block of Fragment metadata a direct flex child with %i title lines', titleLines => {
    render(
      <DetailPanelHeader
        title="Record title"
        titleLines={titleLines}
        label="Kind"
        metadata={<><div>가동</div><div>서울</div></>}
      />,
    );
    const first = screen.getByText('가동');
    const row = first.parentElement;
    expect(screen.getByText('서울').parentElement).toBe(row);
    expect(row).toHaveClass('flex');
    expect(row).toContainElement(screen.getByText('Kind'));
  });

  it('shows numeric 0 metadata under a two-line title', () => {
    render(<DetailPanelHeader title="A long record title" titleLines={2} metadata={0} />);
    expect(screen.getByText('0')).toBeInTheDocument();
  });

  it('adds no empty line under a two-line title without metadata', () => {
    render(<DetailPanelHeader title="A long record title" titleLines={2} metadata={false} />);
    const titleBlock = screen.getByRole('heading', { name: 'A long record title' }).parentElement?.parentElement;
    expect(titleBlock?.children).toHaveLength(1);
  });
});

describe('DetailPanelHeader — display', () => {
  it('renders the display id', () => {
    render(<DetailPanelHeader kind="voc" id="V-2048" onClose={() => {}} />);
    expect(screen.getByText('V-2048')).toBeInTheDocument();
  });

  it('renders kind label', () => {
    render(<DetailPanelHeader kind="voc" id="V-1" onClose={() => {}} />);
    expect(screen.getByText('VOC')).toBeInTheDocument();
  });

  // B2d fixup (#514): panels mount the header before their detail query
  // resolves; without an id the chrome and close action still render and no
  // unavailable record data appears.
  it('renders kind label and close action without an id span when id is omitted', () => {
    const { container } = render(<DetailPanelHeader kind="milestone" onClose={() => {}} />);
    expect(screen.getByText('Milestone')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '패널 닫기' })).toBeInTheDocument();
    expect(container.querySelector('.font-mono')).toBeNull();
  });

  it('matches prototype panel-header and panel-id typography', () => {
    const { container } = render(<DetailPanelHeader kind="voc" id="V-1" onClose={() => {}} />);
    const header = container.querySelector('[data-kind="voc"]');
    expect(header).toHaveClass('h-toolbar');
    const content = screen.getByTestId('detail-panel-header-content');
    expect(content).toHaveClass('pl-4');
    expect(content).toHaveClass('pr-3');

    const id = screen.getByText('V-1');
    expect(id).toHaveClass('font-mono');
    expect(id).toHaveClass('text-xs');
    expect(id).toHaveClass('text-text-muted');
  });

  it('renders extras slot when provided', () => {
    render(
      <DetailPanelHeader
        kind="voc"
        id="V-1"
        onClose={() => {}}
        extras={<span data-testid="extra-slot">extra</span>}
      />,
    );
    expect(screen.getByTestId('extra-slot')).toBeInTheDocument();
  });

  it('does not render extras container when extras is undefined', () => {
    const { container } = render(<DetailPanelHeader kind="voc" id="V-1" onClose={() => {}} />);
    expect(container.querySelector('[data-testid="extra-slot"]')).toBeNull();
  });
});

describe('DetailPanelHeader — onClose', () => {
  it('calls onClose when X button is clicked', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<DetailPanelHeader kind="voc" id="V-1" onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes the panel on the first Escape when its focused close button shows a tooltip', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<PanelWithHeader onClose={onClose} />);

    await user.tab();
    expect(screen.getByRole('button', { name: '패널 닫기' })).toHaveFocus();
    expect(await screen.findByRole('tooltip', { name: '패널 닫기' })).toBeVisible();
    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledOnce();
  });

  // #3764: the sticky header is its own stacking layer, so a tooltip drawn inside it is painted over by the sticky section
  // navigation below; in a portal it stays on top of the drawer.
  it('draws the close tooltip outside the header, in a portal on document.body', async () => {
    const user = userEvent.setup();
    render(<PanelWithHeader onClose={vi.fn()} />);

    await user.tab();
    const close = screen.getByRole('button', { name: '패널 닫기' });
    expect(close).toHaveFocus();
    const tooltip = await screen.findByRole('tooltip', { name: '패널 닫기' });
    expect(close.closest('header')?.contains(tooltip)).toBe(false);
    expect(tooltip.closest('[data-radix-popper-content-wrapper]')?.parentElement).toBe(document.body);
  });

  it('omits the close button when no callback is provided', () => {
    render(<DetailPanelHeader kind="survey" id="SRV-1" />);
    expect(screen.queryByRole('button', { name: '패널 닫기' })).not.toBeInTheDocument();
  });

  // #5131: a detail opened from a list row with Enter takes focus on its close button while that Enter is still held.
  // The repeats of the held key are part of the press that opened the detail, not a press of the close button.
  it('ignores the repeats of a key that was already held when the close button took focus; a separate press closes once', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    function Opener() {
      const close = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" onClick={() => close.current?.focus()}>open</button>
          <DetailPanelHeader onClose={onClose} closeRef={close} />
        </>
      );
    }
    render(<Opener />);
    screen.getByRole('button', { name: 'open' }).focus();

    // One held Enter: its first keydown presses the opener, its repeats reach the close button that then took focus.
    await user.keyboard('{Enter>3}');
    expect(screen.getByRole('button', { name: '패널 닫기' })).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard('{/Enter}');
    await user.keyboard('{Enter}');
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('DetailPanelHeader — fullscreen toggle', () => {
  it('does not render a toggle without a provider', () => {
    render(<DetailPanelHeader kind="voc" onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: '크게 보기' })).not.toBeInTheDocument();
  });

  it('renders before close, reflects expanded state, and calls the provider toggle', async () => {
    const toggle = vi.fn();
    const user = userEvent.setup();
    render(
      <DetailPanelFullscreenContext.Provider value={{ expanded: false, toggle }}>
        <DetailPanelHeader kind="voc" onClose={() => {}} />
      </DetailPanelFullscreenContext.Provider>,
    );

    const fullscreen = screen.getByRole('button', { name: '크게 보기' });
    const close = screen.getByRole('button', { name: '패널 닫기' });
    expect(fullscreen).toHaveAttribute('aria-label', '크게 보기');
    expect(fullscreen).toHaveAttribute('aria-pressed', 'false');
    expect(
      fullscreen.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(fullscreen.parentElement).toBe(close.parentElement);

    await user.click(fullscreen);
    expect(toggle).toHaveBeenCalledOnce();
  });

  it('renders the toggle even when the header has no close action', () => {
    render(
      <DetailPanelFullscreenContext.Provider value={{ expanded: true, toggle: vi.fn() }}>
        <DetailPanelHeader kind="finding" />
      </DetailPanelFullscreenContext.Provider>,
    );

    expect(screen.getByRole('button', { name: '원래 크기로' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByRole('button', { name: '패널 닫기' })).not.toBeInTheDocument();
  });

  it('renders no action group when there is neither a provider nor a close action', () => {
    render(<DetailPanelHeader kind="survey" />);
    // Only the kind chip block remains; an empty toggle/close wrapper would be a second child.
    expect(screen.getByTestId('detail-panel-header-content').children).toHaveLength(1);
  });
});

describe('DetailPanelHeader — consumer-owned kicker', () => {
  it('lets label and accent override legacy kind', () => {
    const { container } = render(<DetailPanelHeader kind="voc" label="Equipment" accent="success" />);
    expect(screen.getByText('Equipment')).toBeInTheDocument();
    expect(screen.queryByText('VOC')).not.toBeInTheDocument();
    expect(container.querySelector('.bg-accent-success')).not.toBeNull();
  });
  it('renders no kicker when neither label nor kind is supplied', () => {
    const { container } = render(<DetailPanelHeader id="ID-1" />);
    expect(screen.getByText('ID-1')).toBeInTheDocument();
    expect(container.querySelector('.tracking-kind-label')).toBeNull();
  });
});

it('preserves the milestone compact chrome through consumer-owned props', () => {
  const { container } = render(<DetailPanelHeader label="Milestone" accent="warn" appearance="badge" data-kind="milestone" />);
  expect(container.querySelector('[data-kind="milestone"]')).not.toBeNull();
  expect(container.querySelector('.w-1')).toBeNull();
  expect(screen.getByText('Milestone')).toBeInTheDocument();
});
