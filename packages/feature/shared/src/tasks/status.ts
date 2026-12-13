import { z } from 'zod';
import { TASK_STATUSES } from '../enums/tasks.js';

export type { TaskStatus } from '../enums/tasks.js';

export const taskStatusSchema = z.enum(TASK_STATUSES);
