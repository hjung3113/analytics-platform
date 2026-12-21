import {
  type PermissionSourceSummaryRegistry,
  createSourceSummaryProviderRegistry,
} from './modules/permissions/source-summary-provider.js';
import { taskSourceSummaryProvider } from './modules/tasks/permission-source-projection.js';
import { vocSourceSummaryProvider } from './modules/voc/permission-source-projection.js';

export function buildPermissionSourceSummaryProviders(): PermissionSourceSummaryRegistry {
  return createSourceSummaryProviderRegistry([
    taskSourceSummaryProvider,
    vocSourceSummaryProvider,
  ]);
}
