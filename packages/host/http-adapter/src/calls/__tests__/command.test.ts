import { describe, expect, it, vi } from 'vitest';
import { commandGeneration, finishCommand, sendCommand, TransportError, type CallContext } from '../calls.js';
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

const reply = (value: unknown) => ({ value, correlationId: 'srv-1' });

describe('command POST core shared by the command stores', () => {
  it('sendCommand posts the versioned command with the CSRF token once', async () => {
    const { context, sent } = contextWith(() => ok('{"ok":true}'));
    await expect(sendCommand(context, '/api/v1/x/commands', { op: 'open', id: 'a' })).resolves.toEqual(reply({ ok: true }));
    expect(sent).toEqual([expect.objectContaining({ method: 'POST', path: '/api/v1/x/commands', body: { version: 1, op: 'open', id: 'a' }, headers: { 'X-CSRF-Token': 'csrf-1' } })]);
  });

  it('sendCommand passes a transport failure through unchanged for the caller\'s own policy', async () => {
    const { context } = contextWith(() => ({ kind: 'network', correlationId: 'c-9' }));
    await expect(sendCommand(context, '/p', { op: 'open' })).rejects.toMatchObject({ code: 'network_error', correlationId: 'c-9' });
  });

  it('finishCommand returns the guarded reply in the same session', () => {
    expect(finishCommand(contextWith(() => ok('{}'), [1]).context, reply({ ok: true }), isOk, { generation: 1 })).toEqual({ ok: true });
  });

  it('finishCommand: a reply that crossed a session change is session_expired, named by the reply', () => {
    const run = () => finishCommand(contextWith(() => ok('{}'), [2]).context, reply({ ok: true }), isOk, { generation: 1 });
    expect(run).toThrow(TransportError);
    expect(run).toThrow(expect.objectContaining({ code: 'session_expired', correlationId: 'srv-1' }));
  });

  it('finishCommand: a reply the guard refuses is invalid_response', () => {
    expect(() => finishCommand(contextWith(() => ok('{}'), [1]).context, reply({ ok: 'yes' }), isOk, { generation: 1 }))
      .toThrow(expect.objectContaining({ code: 'invalid_response', correlationId: 'srv-1' }));
  });

  it('finishCommand: a caller that stopped waiting gets the abort, not the value', () => {
    const controller = new AbortController();
    controller.abort();
    expect(() => finishCommand(contextWith(() => ok('{}'), [1]).context, reply({ ok: true }), isOk, { generation: 1, signal: controller.signal }))
      .toThrow(expect.objectContaining({ name: 'AbortError' }));
  });

  it('commandGeneration binds a command to the live session and refuses after confirmed loss', () => {
    expect(commandGeneration(contextWith(() => ok('{}'), [7]).context)).toBe(7);
    expect(() => commandGeneration(contextWith(() => ok('{}'), [null]).context)).toThrow(expect.objectContaining({ code: 'session_expired' }));
  });
});
