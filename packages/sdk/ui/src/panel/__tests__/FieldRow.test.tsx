/// <reference types="@testing-library/jest-dom" />
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { FieldRow } from '../FieldRow.js';
import { FieldList } from '../FieldList.js';

describe('FieldRow', () => {
  it('renders label text', () => {
    render(<FieldRow label="담당자">Alice</FieldRow>);
    expect(screen.getByText('담당자')).toBeInTheDocument();
  });

  it('renders children value', () => {
    render(<FieldRow label="심각도">높음</FieldRow>);
    expect(screen.getByText('높음')).toBeInTheDocument();
  });

  it('left-aligns wrapped default values and keeps Korean word boundaries (#4085)', () => {
    const { container } = render(<FieldRow label="라벨">값</FieldRow>);
    expect(container.firstElementChild?.lastElementChild).toHaveClass('text-left', 'break-keep', 'wrap-anywhere');
  });

  it('applies custom className to row', () => {
    const { container } = render(<FieldRow label="l" className="custom-row">v</FieldRow>);
    expect(container.firstElementChild).toHaveClass('custom-row');
  });

  it('renders ReactNode children', () => {
    render(
      <FieldRow label="상태">
        <span data-testid="node-val">활성</span>
      </FieldRow>,
    );
    expect(screen.getByTestId('node-val')).toBeInTheDocument();
  });

  it('inside FieldList renders label as dt and value as dd of one dl', () => {
    const { container } = render(
      <FieldList>
        <FieldRow label="담당자">Alice</FieldRow>
        <FieldRow label="상태">활성</FieldRow>
      </FieldList>,
    );
    const dl = container.querySelector('dl');
    expect(dl).not.toBeNull();
    expect(screen.getAllByRole('term').map((el) => el.textContent)).toEqual(['담당자', '상태']);
    expect(screen.getAllByRole('definition').map((el) => el.textContent)).toEqual(['Alice', '활성']);
    for (const el of [...screen.getAllByRole('term'), ...screen.getAllByRole('definition')]) {
      expect(dl?.contains(el)).toBe(true);
    }
  });

  it('keeps the property layout left-aligned inside FieldList', () => {
    render(<FieldList><FieldRow label="담당자" layout="property">Alice</FieldRow></FieldList>);
    expect(screen.getByRole('definition').closest('div')?.className).toContain('[&>dd]:text-left');
  });

  it('outside FieldList keeps span/div markup', () => {
    const { container } = render(<FieldRow label="담당자">Alice</FieldRow>);
    expect(container.querySelector('dt, dd, dl')).toBeNull();
    expect(container.querySelector('span')).toHaveTextContent('담당자');
  });

  it('detail layout draws the 9rem label column, divided rows and tabular value inside a FieldList (#891)', () => {
    const { container } = render(<FieldList><FieldRow layout="detail" label="단위">min</FieldRow></FieldList>);
    const row = container.querySelector('dl > div');
    expect(row).toHaveClass('grid', 'grid-cols-[9rem_1fr]', 'gap-3', 'border-b', 'border-border-subtle', 'py-1.5', 'text-sm', 'last:border-0');
    expect(container.querySelector('dt')).toHaveClass('min-w-0', 'break-words', 'text-text-muted');
    expect(container.querySelector('dd')).toHaveClass('tabular');
  });

  it('detail layout renders the value in mono when asked', () => {
    const { container } = render(<FieldList><FieldRow layout="detail" label="id" mono>x</FieldRow></FieldList>);
    expect(container.querySelector('dd')).toHaveClass('t-mono');
    expect(container.querySelector('dd')).not.toHaveClass('tabular');
  });

  it('detail layout folds a camelCase string label with <wbr> and keeps its text', () => {
    const { container } = render(<FieldList><FieldRow layout="detail" label="averageOfRatiosAllowed">true</FieldRow></FieldList>);
    const dt = container.querySelector('dt');
    expect(dt?.querySelectorAll('wbr')).toHaveLength(3);
    expect(dt).toHaveTextContent('averageOfRatiosAllowed');
  });

  it('detail layout leaves an element label as-is', () => {
    const { container } = render(<FieldList><FieldRow layout="detail" label={<span>소유 조직</span>}>MEM</FieldRow></FieldList>);
    expect(container.querySelector('dt')?.querySelector('wbr')).toBeNull();
    expect(container.querySelector('dt')).toHaveTextContent('소유 조직');
  });
});

describe('FieldList columns (#4085)', () => {
  it.each([undefined, 'detail'] as const)('uses the classed dl as the root with row layout %s (U1)', layout => {
    const { container } = render(
      <FieldList className="field-list">
        <FieldRow label="담당자" {...(layout && { layout })}>Alice</FieldRow>
      </FieldList>,
    );
    expect(container.firstElementChild?.tagName).toBe('DL');
    expect(container.firstElementChild).toHaveClass('field-list');
  });

  it('keeps one dl with dt/dd groups and consumes the layout props', () => {
    const { container } = render(
      <FieldList className="field-list">
        <FieldRow label="담당자">Alice</FieldRow>
        <FieldRow label="설명" wide className="narrative">검토 내역</FieldRow>
      </FieldList>,
    );
    const dl = container.querySelector('dl')!;
    expect(container.querySelectorAll('dl')).toHaveLength(1);
    expect(dl).toHaveClass('field-list');
    expect(dl.parentElement).not.toHaveClass('field-list');
    expect(dl).not.toHaveAttribute('columns');
    expect(Array.from(dl.children, row => Array.from(row.children, field => field.tagName))).toEqual([
      ['DT', 'DD'], ['DT', 'DD'],
    ]);
    expect(dl.children[0]).toHaveAttribute('data-field-column', 'pair');
    expect(dl.children[1]).toHaveAttribute('data-field-column', 'wide');
    expect(dl.children[1]).toHaveClass('narrative');
    expect(dl.children[1]).not.toHaveAttribute('wide');
  });

  it('marks only the column rows that keep their default inset, so the list can take it', () => {
    const { container } = render(
      <FieldList>
        <FieldRow label="담당자">Alice</FieldRow>
        <FieldRow label="시스템" inset="none">분석</FieldRow>
        <FieldRow label="이름" layout="default">값</FieldRow>
      </FieldList>,
    );
    expect(Array.from(container.querySelectorAll('dl > div'), row => row.getAttribute('data-field-inset'))).toEqual(['default', null, null]);
  });

  it.each(['default', 'property', 'detail', 'inline'] as const)('keeps an explicit %s row out of the column pairs', layout => {
    const { container } = render(<FieldList><FieldRow label="이름" layout={layout}>값</FieldRow></FieldList>);
    const row = container.querySelector('dl > div')!;
    expect(row).not.toHaveAttribute('data-field-column');
    expect(row.querySelector('dt')).toHaveTextContent('이름');
    expect(row.querySelector('dd')).toHaveTextContent('값');
  });

  it('ignores wide in an inline list', () => {
    const { container } = render(
      <FieldList layout="inline"><FieldRow label="이름" wide>값</FieldRow></FieldList>,
    );
    const list = container.firstElementChild!;
    expect(list.tagName).toBe('DL');
    expect(list).toHaveClass('flex', 'flex-wrap');
    expect(list.firstElementChild).toHaveClass('inline-flex');
    expect(list.firstElementChild).not.toHaveAttribute('data-field-column');
  });
});

describe('FieldRow inline layout (#2300)', () => {
  it('FieldList layout="inline" makes one wrapping dl of dt/dd pairs', () => {
    const { container } = render(
      <FieldList layout="inline">
        <FieldRow label="버전">v3</FieldRow>
        <FieldRow label="담당">홍길동</FieldRow>
      </FieldList>,
    );
    const dl = container.querySelector('dl')!;
    expect(dl).toHaveClass('flex', 'flex-wrap');
    const rows = Array.from(dl.children);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toHaveClass('inline-flex');
      expect(row.children[0]!.tagName).toBe('DT');
      expect(row.children[0]).toHaveClass('text-xs', 'text-text-muted');
      expect(row.children[1]!.tagName).toBe('DD');
    }
    expect(screen.getByText('버전').nextElementSibling).toHaveTextContent('v3');
  });

  it('a row layout overrides the list layout', () => {
    const { container } = render(
      <FieldList layout="inline"><FieldRow label="a" layout="detail">b</FieldRow></FieldList>,
    );
    expect(container.querySelector('dl > div')).toHaveClass('grid');
  });

  it('works alone outside a list with span label and value', () => {
    const { container } = render(<FieldRow label="버전" layout="inline" mono>v3</FieldRow>);
    const row = container.firstElementChild!;
    expect(row).toHaveClass('inline-flex');
    expect(row.children[0]!.tagName).toBe('SPAN');
    expect(row.children[1]!.tagName).toBe('SPAN');
    expect(row.children[1]).toHaveClass('t-mono');
  });

  it('puts className on the dl of an explicit-only FieldList', () => {
    const { container } = render(<FieldList className="space-y-1"><FieldRow layout="detail" label="a">b</FieldRow></FieldList>);
    expect(container.querySelector('dl')).toHaveClass('space-y-1');
  });
});

it('gives implicit FieldRows columns without an opt-in (#4085)', () => {
  render(<FieldList><FieldRow label="담당자">Alice</FieldRow></FieldList>);
  expect(screen.getByText('담당자').parentElement).toHaveAttribute('data-field-column', 'pair');
});
