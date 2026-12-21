import { expect, it, vi } from 'vitest';
import { createScreenModule } from '../screen-module';

it('shares a pending attempt and publishes only loading and ready on success', async () => {
  const value = {};
  const load = vi.fn(async () => value);
  const module = createScreenModule(load);
  const publish = vi.fn(() => module.status());
  const unsubscribe = module.subscribe(publish);

  const warming = module.load(true);
  expect(module.load()).toBe(warming);
  await expect(warming).resolves.toBe(value);
  expect(load).toHaveBeenCalledOnce();
  expect(publish.mock.results.map(result => result.value)).toEqual([
    { status: 'loading' }, { status: 'ready', value },
  ]);
  unsubscribe();
  await expect(module.load()).resolves.toBe(value);
  expect(load).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledTimes(2);
});

it('retries a speculative failure on demand and retains a demanded failure until its boundary handles it', async () => {
  const failure = new Error('fixture');
  const load = vi.fn(async () => ({ result: 'ready' })).mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
  const module = createScreenModule(load);
  await expect(module.load(true)).rejects.toBe(failure);
  expect(module.status()).toEqual({ status: 'idle' });
  const demanded = module.load();
  await expect(demanded).rejects.toBe(failure);
  expect(module.status()).toEqual({ status: 'failed', error: failure });
  expect(module.load()).toBe(demanded);
  module.clearFailure();
  await expect(module.load()).resolves.toEqual({ result: 'ready' });
  expect(load).toHaveBeenCalledTimes(3);
});
