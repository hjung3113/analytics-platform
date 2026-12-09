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
