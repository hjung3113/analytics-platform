import { z } from 'zod';

// Copy of @ap/contracts `src/values/equipment-id.ts` (`@eqv/core` imports no `@ap/*`, ADR-0132); pinned by `menus/tools/topview-studio/src/__tests__/equipment-id-drift.test.ts` and `test/equipment-id.test.ts` (JSON Schemas).
export const EQUIPMENT_ID_MAX = 10;
export const EQUIPMENT_ID_PATTERN = /^[A-Za-z0-9]{1,10}$/;
export const equipmentIdSchema = z.string().min(1).max(EQUIPMENT_ID_MAX).regex(EQUIPMENT_ID_PATTERN);
