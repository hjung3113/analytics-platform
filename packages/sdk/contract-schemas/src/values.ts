import { z } from 'zod/v4';

export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
