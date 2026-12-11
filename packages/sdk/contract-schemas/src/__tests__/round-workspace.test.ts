import type { RoundWorkspace, RoundWorkspaceRequest } from '@ap/contracts';
import { expectTypeOf, it } from 'vitest';
import type { z } from 'zod/v4';

import type { roundWorkspaceRequestSchema, roundWorkspaceSchema } from '../round-workspace.ts';

it('matches the SDK workspace types', () => {
  expectTypeOf<z.infer<typeof roundWorkspaceRequestSchema>>().toEqualTypeOf<RoundWorkspaceRequest>();
  expectTypeOf<z.infer<typeof roundWorkspaceSchema>>().toEqualTypeOf<RoundWorkspace>();
});
