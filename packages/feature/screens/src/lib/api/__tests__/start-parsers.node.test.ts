// #4924: a read of the start whose schema file does not arrive, through the real loader.
import { afterEach, describe, expect, it, vi } from 'vitest';

const file = vi.hoisted(() => ({ asked: 0 }));
vi.mock('../start-schemas', async (importOriginal) => {
  file.asked += 1;
  if (file.asked === 1) throw new TypeError('Failed to fetch dynamically imported module');
  return importOriginal<typeof import('../start-schemas')>();
});

import { fetchManagedSystems } from '../registry-reads';

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

describe('startParser', () => {
  it('fails the read whose schema file is lost and asks for the file again on the next read', async () => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ items: [{ id: 'system-a' }], total: 1 }), { status: 200 }));
    await expect(fetchManagedSystems()).rejects.toThrow();
    expect(file.asked).toBe(1);
    await expect(fetchManagedSystems()).resolves.toMatchObject({ items: [{ id: 'system-a' }] });
    expect(file.asked).toBe(2);
  });
});
