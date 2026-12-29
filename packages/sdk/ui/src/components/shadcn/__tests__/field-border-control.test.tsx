import { render, screen } from '@testing-library/react';
import { Checkbox } from '../checkbox.js';
import { Combobox } from '../combobox.js';
import { Input } from '../input.js';
import { RadioGroup, RadioGroupItem } from '../radio-group.js';
import { Select, SelectTrigger, SelectValue } from '../select.js';
import { Textarea } from '../textarea.js';
import { RichEditor } from '../../../rich-content/RichEditor.js';
import { DatePicker } from '../../../forms/DatePicker.js';

// DESIGN.md "border-control" / ADR-0023: an input's identifying border is `border-control` (≥3:1), never `border-subtle` (1.44:1, #1423).
const expectControlBorder = (el: HTMLElement) => {
  expect(el).toHaveClass('border-border-control');
  expect(el).not.toHaveClass('border-border-subtle');
};

describe('field default border (#1423)', () => {
  it('Input and Textarea', () => {
    render(<><Input aria-label="i" /><Textarea aria-label="t" /></>);
    expectControlBorder(screen.getByLabelText('i'));
    expectControlBorder(screen.getByLabelText('t'));
  });
  it('SelectTrigger', () => {
    render(<Select><SelectTrigger aria-label="s"><SelectValue /></SelectTrigger></Select>);
    expectControlBorder(screen.getByLabelText('s'));
  });
  it.each(['canvas', 'field'] as const)('SelectTrigger appearance %s', appearance => {
    render(<Select><SelectTrigger aria-label="s" appearance={appearance}><SelectValue /></SelectTrigger></Select>);
    expectControlBorder(screen.getByLabelText('s'));
    expect(screen.getByLabelText('s')).not.toHaveClass('border-border-default');
  });
  it('Combobox trigger', () => {
    render(<Combobox options={[]} value={null} onChange={() => {}} placeholder="p" />);
    expectControlBorder(screen.getByRole('combobox'));
  });
  it('DatePicker field frame', () => {
    const { container } = render(<DatePicker value="" onChange={() => {}} aria-label="d" />);
    expectControlBorder(container.querySelector<HTMLElement>('div.h-10')!);
  });
  it('RichEditor frame', () => {
    const { container } = render(<RichEditor surface="internal-comment" ariaLabel="r" />);
    expectControlBorder(container.querySelector<HTMLElement>('.rich-editor')!);
  });
});

// WCAG 1.4.11: an unchecked box or radio is identified by its border alone, so it is `border-control` (≥3:1 on every
// surface, tokens.node.test.ts), never `border-strong` (#dce1e7, 1.32:1 on white). Checked and selected take the accent border (#3265).
describe('checkbox and radio border (#3265)', () => {
  const expectBoxBorder = (el: HTMLElement) => {
    expectControlBorder(el);
    expect(el).not.toHaveClass('border-border-strong');
  };
  it('Checkbox: unchecked, checked and indeterminate', () => {
    render(<><Checkbox aria-label="off" /><Checkbox aria-label="on" checked /><Checkbox aria-label="mixed" checked="indeterminate" /></>);
    for (const name of ['off', 'on', 'mixed']) expectBoxBorder(screen.getByRole('checkbox', { name }));
    expect(screen.getByRole('checkbox', { name: 'on' })).toHaveClass('data-[state=checked]:border-accent-primary');
    expect(screen.getByRole('checkbox', { name: 'mixed' })).toHaveClass('data-[state=indeterminate]:border-accent-primary');
  });
  it('default RadioGroupItem; segmented keeps its own frame', () => {
    render(<>
      <RadioGroup aria-label="default" defaultValue="a"><RadioGroupItem value="a" aria-label="a" /><RadioGroupItem value="b" aria-label="b" /></RadioGroup>
      <RadioGroup aria-label="segmented" appearance="segmented"><RadioGroupItem value="s" appearance="segmented">s</RadioGroupItem></RadioGroup>
    </>);
    for (const name of ['a', 'b']) {
      expectBoxBorder(screen.getByRole('radio', { name }));
      expect(screen.getByRole('radio', { name })).toHaveClass('data-[state=checked]:border-accent-primary');
    }
    expect(screen.getByRole('radio', { name: 's' })).not.toHaveClass('border-border-control');
  });
});
