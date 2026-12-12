import { z } from 'zod';
import { FINDING_STATUSES } from '../enums/findings.js';

export type { FindingStatus } from '../enums/findings.js';

export const findingStatusSchema = z.enum(FINDING_STATUSES);
