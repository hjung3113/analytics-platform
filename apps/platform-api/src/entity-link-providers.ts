import { manualValidationAttachmentEntityLinkProvider } from './modules/attachments/entity-link-provider.js';
import type { AttachmentParentReader } from './modules/attachments/index.js';
import { opaqueSurveyResponseProvider } from './modules/entity-links/opaque-survey-response-provider.js';
import type { EntityLinkProvider, EntityLinkProviderRegistry } from './modules/entity-links/provider-types.js';
import { findingEntityLinkProvider } from './modules/findings/entity-link-provider.js';
import { taskRequestEntityLinkProvider } from './modules/task-requests/entity-link-provider.js';
import { taskEntityLinkProvider } from './modules/tasks/entity-link-provider.js';
import { surveyEntityLinkProvider } from './modules/surveys/entity-link-provider.js';
import { vocClusterEntityLinkProvider } from './modules/voc-clusters/entity-link-provider.js';
import { vocEntityLinkProvider } from './modules/voc/entity-link-provider.js';

/**
 * `attachmentParents` are the readers the attachment end consults (the same ones the download path uses); none registered
 * = every attachment end is denied. `providers` are the product ends: a type registered twice throws. Without a provider
 * the `validation_round` end resolves to nothing and is never readable.
 */
export function buildEntityLinkProviders(
  opts: { attachmentParents?: readonly AttachmentParentReader[]; providers?: readonly EntityLinkProvider[] } = {},
): EntityLinkProviderRegistry {
  const core = {
    voc: vocEntityLinkProvider,
    survey: surveyEntityLinkProvider,
    survey_response: opaqueSurveyResponseProvider,
    finding: findingEntityLinkProvider,
    voc_cluster: vocClusterEntityLinkProvider,
    task_request: taskRequestEntityLinkProvider,
    task: taskEntityLinkProvider,
    manual_validation_attachment: manualValidationAttachmentEntityLinkProvider(
      opts.attachmentParents ?? [],
    ),
  };
  const products: Partial<EntityLinkProviderRegistry> = {};
  for (const provider of opts.providers ?? []) {
    if (provider.entityType in core || products[provider.entityType]) {
      throw new Error(`entity link provider '${provider.entityType}' registered twice`);
    }
    products[provider.entityType] = provider;
  }
  return {
    ...core,
    validation_round: { ...opaqueSurveyResponseProvider, entityType: 'validation_round' },
    ...products,
  };
}
