import { render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Stepper } from '../../index';

const steps = [
  { id: 1, label: 'Plan' },
  { id: 2, label: 'Review' },
  { id: 3, label: 'Send' },
];
const labels = { 'aria-label': 'Stages', completedLabel: 'Completed' };

it('marks the current step and leaves skipped steps uncompleted', () => {
  render(<Stepper {...labels} steps={steps} current={3} completed={[1]} />);

  const list = screen.getByRole('list', { name: 'Stages' });
  expect(list.tagName).toBe('OL');
  const [plan, review, send] = within(list).getAllByRole('listitem');
  if (!plan || !review || !send) throw new Error('Expected all three steps');
  expect(plan).toHaveTextContent('Completed');
  expect(plan).not.toHaveAttribute('aria-current');
  expect(review).toHaveTextContent('2Review');
  expect(review).not.toHaveTextContent('Completed');
  expect(send).toHaveAttribute('aria-current', 'step');
  expect(within(send).getByText('3')).toBeVisible();
});

it('keeps the ordinal while acknowledging completion on the current step', () => {
  render(<Stepper {...labels} steps={steps} current={2} completed={[2]} />);
  const review = screen.getByRole('listitem', { current: 'step' });
  expect(within(review).getByText('2')).toBeVisible();
  expect(within(review).getByText('Completed')).toHaveClass('sr-only');
});

it('marks the final step complete when the workflow has no current step', () => {
  render(<Stepper {...labels} steps={steps} completed={[1, 2, 3]} />);
  expect(screen.queryByRole('listitem', { current: 'step' })).toBeNull();
  const send = screen.getAllByRole('listitem')[2];
  if (!send) throw new Error('Expected the final step');
  expect(within(send).getByText('Completed')).toBeInTheDocument();
  expect(within(send).queryByText('3')).toBeNull();
});

it('treats completed as optional and shows no completion', () => {
  render(<Stepper {...labels} steps={steps} current={1} />);
  expect(screen.queryByText('Completed')).toBeNull();
  expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('1Plan');
});

function parts(item: HTMLElement) {
  const [circle, , connector] = Array.from(item.children);
  if (!circle) throw new Error('Expected the step circle');
  return { circle, connector };
}

it('shows a completed step as a filled soft circle with a check and an accent connector', () => {
  render(<Stepper {...labels} steps={steps} current={2} completed={[1]} />);
  const [plan] = screen.getAllByRole('listitem');
  if (!plan) throw new Error('Expected the first step');
  const { circle, connector } = parts(plan);
  expect(circle).toHaveClass('bg-accent-primary-soft', 'text-accent-primary-label');
  expect(circle.querySelector('svg')).not.toBeNull();
  expect(connector).toHaveClass('bg-accent-primary');
  expect(connector).not.toHaveClass('bg-border-subtle');
});

it('keeps the connector of a step that is not completed neutral', () => {
  render(<Stepper {...labels} steps={steps} current={2} completed={[1]} />);
  const [, review] = screen.getAllByRole('listitem');
  if (!review) throw new Error('Expected the second step');
  expect(parts(review).connector).toHaveClass('bg-border-subtle');
  expect(parts(review).connector).not.toHaveClass('bg-accent-primary');
});

it('draws the pending circle with the visible control border and no fill', () => {
  render(<Stepper {...labels} steps={steps} current={1} />);
  const [, review] = screen.getAllByRole('listitem');
  if (!review) throw new Error('Expected the second step');
  const { circle } = parts(review);
  expect(circle).toHaveClass('border-border-control');
  expect(circle).not.toHaveClass('border-border-subtle', 'bg-accent-primary-soft');
});

it('keeps the current step as an accent ring with its number and label', () => {
  render(<Stepper {...labels} steps={steps} current={2} completed={[1]} />);
  const review = screen.getByRole('listitem', { current: 'step' });
  const { circle } = parts(review);
  expect(circle).toHaveClass('border-accent-primary', 'text-accent-primary');
  expect(circle).not.toHaveClass('bg-accent-primary-soft');
  expect(circle).toHaveTextContent('2');
  expect(within(review).getByText('Review')).toHaveClass('text-accent-primary');
});
