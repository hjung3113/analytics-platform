const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `value` is a UUID (any version, case-insensitive) — the shape every path id must have. */
export function isApiPathId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function assertRequestedId(received: string, requested: string, field = 'id'): void {
  if (received !== requested) {
    throw Object.assign(new Error('response id differs from the requested id'), {
      issues: [{ path: [field], code: 'custom' }],
    });
  }
}
