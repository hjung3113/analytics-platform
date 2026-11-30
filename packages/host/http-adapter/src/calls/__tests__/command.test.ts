import { describe, expect, it, vi } from 'vitest';
import { commandGeneration, postCommand, TransportError, type CallContext } from '../calls.js';
import type { Raw, SendRequest } from '../transport.js';

const isOk = (value: unknown): value is { ok: true } => typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === true;

function contextWith(reply: (request: SendRequest) => Raw | Promise<Raw>, generations: (number | null)[] = [1]) {
  let read = 0;
  const sent: SendRequest[] = [];
  const context = {
    transport: { send: async (request: SendRequest) => { sent.push(request); return reply(request); } },
    store: {
      csrfToken: () => 'csrf-1',
      recheck: vi.fn(async () => {}),
      generation: () => generations[Math.min(read++, generations.length - 1)] ?? null,
    },
    timeoutMs: 1_000,
    fireAndForgetTimeoutMs: 1_000,
  } as unknown as CallContext;
  return { context, sent };
}

const ok = (text: string): Raw => ({ kind: 'response', status: 200, ok: true, correlationId: 'srv-1', text });

describe('command POST core shared by the command stores', () => {
  it('posts the versioned command with the CSRF token and returns the guarded reply', async () => {
    const { context, sent } = contextWith(() => ok('{"ok":true}'));
    await expect(postCommand(context, '/api/v1/x/commands', { op: 'open', id: 'a' }, isOk, { generation: 1 })).resolves.toEqual({ ok: true });
    expect(sent).toEqual([expect.objectContaining({ method: 'POST', path: '/api/v1/x/commands', body: { version: 1, op: 'open', id: 'a' }, headers: { 'X-CSRF-Token': 'csrf-1' } })]);
  });

  it('a reply that crossed a session change is session_expired, named by the reply', async () => {
    const { context } = contextWith(() => ok('{"ok":true}'), [2]);
    const result = postCommand(context, '/p', { op: 'open' }, isOk, { generation: 1 });
    await expect(result).rejects.toBeInstanceOf(TransportError);
    await expect(result).rejects.toMatchObject({ code: 'session_expired', correlationId: 'srv-1' });
  });

  it('a reply the guard refuses is invalid_response', async () => {
    const { context } = contextWith(() => ok('{"ok":"yes"}'));
    await expect(postCommand(context, '/p', { op: 'open' }, isOk, { generation: 1 })).rejects.toMatchObject({ code: 'invalid_response', correlationId: 'srv-1' });
  });

  it('a caller that aborted while the reply was in flight gets the abort, not the value', async () => {
    const controller = new AbortController();
    const { context } = contextWith(() => { controller.abort(); return ok('{"ok":true}'); });
    await expect(postCommand(context, '/p', { op: 'open' }, isOk, { generation: 1, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('a transport failure passes through unchanged for the caller\'s own policy', async () => {
    const { context } = contextWith(() => ({ kind: 'network', correlationId: 'c-9' }));
    await expect(postCommand(context, '/p', { op: 'open' }, isOk, { generation: 1 })).rejects.toMatchObject({ code: 'network_error', correlationId: 'c-9' });
  });

  it('commandGeneration binds a command to the live session and refuses after confirmed loss', () => {
    expect(commandGeneration(contextWith(() => ok('{}'), [7]).context)).toBe(7);
    expect(() => commandGeneration(contextWith(() => ok('{}'), [null]).context)).toThrow(expect.objectContaining({ code: 'session_expired' }));
  });
});
