import { z } from 'zod';

import { VOC_CLUSTER_STATUSES } from '../enums/voc.js';

export const vocClusterStatusSchema = z.enum(VOC_CLUSTER_STATUSES);
export type VocClusterStatus = z.infer<typeof vocClusterStatusSchema>;
