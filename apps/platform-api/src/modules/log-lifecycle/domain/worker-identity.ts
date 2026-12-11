import { VALIDATION_WORKER_KIND, VALIDATION_WORKER_KIND_MAX, VALIDATION_WORKER_NAME_MAX } from '@ap/contract-schemas';

import { HttpError } from '../../../lib/errors.js';
import { cleanText } from '../../../lib/secret-text.js';
import { unsafeText } from '../../../lib/text-safety.js';

export function parseWorkerIdentity(body: unknown): { workerKind: string; workerName: string | null } | undefined {
  const worker = (body as { worker?: unknown } | null)?.worker;
  if (worker === undefined) return undefined;
  const refuse = (field: string, code: string): never => {
    throw new HttpError('validation.failed', 'request body refused', { fields: [{ path: ['worker', field], code }] });
  };
  const { kind, name } = worker && typeof worker === 'object' ? worker as { kind?: unknown; name?: unknown } : {};
  if (typeof kind !== 'string') return refuse('kind', 'malformed');
  if (cleanText(kind).secret) return refuse('kind', 'secret_detected');
  if ([...kind].length > VALIDATION_WORKER_KIND_MAX) return refuse('kind', 'too_long');
  if (!VALIDATION_WORKER_KIND.test(kind)) return refuse('kind', 'malformed');
  if (name === undefined) return { workerKind: kind, workerName: null };
  if (typeof name !== 'string') return refuse('name', 'malformed');
  const cleaned = cleanText(name);
  if (cleaned.secret) return refuse('name', 'secret_detected');
  if (unsafeText(cleaned.text)) return refuse('name', 'malformed');
  if ([...cleaned.text].length > VALIDATION_WORKER_NAME_MAX) return refuse('name', 'too_long');
  return { workerKind: kind, workerName: cleaned.text };
}
