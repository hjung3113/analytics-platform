// Minimal IPC host for benchmark worker processes (#4443, design §7).
// Runs one request at a time with plain await (no deadline wrappers).
// Exits when the IPC channel disconnects so an orphaned worker cannot linger.

export function serializeError(error) {
  if (!error) return { name: 'Error', message: 'unknown error' };
  const out = {
    name: typeof error.name === 'string' ? error.name : 'Error',
    message: String(error.message ?? error),
  };
  if (typeof error.stack === 'string') out.stack = error.stack;
  if (error.code !== undefined) out.code = error.code;
  if (error.phase !== undefined) out.phase = error.phase;
  if (error.lastStatus !== undefined) out.lastStatus = error.lastStatus;
  if (error.timeoutMs !== undefined) out.timeoutMs = error.timeoutMs;
  return out;
}

/**
 * Serves `{ op: async (args, { emitPhase }) => value }` handlers over Node IPC.
 * Emits `{ type: 'phase', attemptId, phase, lastStatus }` diagnostics and replies
 * `{ id, ok: true, value }` or `{ id, ok: false, error }`.
 */
export function serve(handlers, { ipc = process, onExit = code => process.exit(code) } = {}) {
  const send = message => {
    if (ipc.connected === false) return;
    try {
      ipc.send?.(message);
    } catch {
      // IPC closed while replying; supervisor handles disconnect/exit.
    }
  };

  let busy = false;
  const emitPhase = ({ attemptId = null, phase, lastStatus = null }) => {
    send({ type: 'phase', attemptId, phase, lastStatus });
  };

  ipc.on('message', async message => {
    if (!message || typeof message !== 'object' || typeof message.id !== 'number') return;
    const { id, op, args } = message;
    if (busy) {
      send({ id, ok: false, error: serializeError(new Error(`worker busy when receiving op=${op}`)) });
      return;
    }
    const handler = handlers[op];
    if (typeof handler !== 'function') {
      send({ id, ok: false, error: serializeError(new Error(`unknown worker op: ${String(op)}`)) });
      return;
    }
    busy = true;
    try {
      const value = await handler(args ?? {}, { emitPhase });
      send({ id, ok: true, value });
    } catch (error) {
      send({ id, ok: false, error: serializeError(error) });
    } finally {
      busy = false;
    }
  });

  ipc.on('disconnect', () => {
    onExit(0);
  });
}
