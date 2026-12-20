import { act, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { expect, it, vi } from 'vitest';
import { screenModule, screenModuleFor } from '../screen-module';

it('retries a rejected speculative import joined through the React.lazy facade', async () => {
  let reject!: (reason: Error) => void;
  const attempt = new Promise<never>((_resolve, fail) => { reject = fail; });
  const load = vi.fn(async () => ({ default: () => <h1>Fixture recovered</h1> })).mockReturnValueOnce(attempt);
  const Page = screenModule(load);
  const module = screenModuleFor({ component: Page });
  const warmed = module!.load(true);
  const rejected = expect(warmed).rejects.toThrow('Fixture speculation failed');
  render(<Suspense fallback={<p>Fixture pending</p>}><Page params={{}} /></Suspense>);
  expect(screen.getByText('Fixture pending')).toBeInTheDocument();
  await act(async () => {
    reject(new Error('Fixture speculation failed'));
    await rejected;
  });
  expect(await screen.findByRole('heading', { name: 'Fixture recovered' })).toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(2);
});
