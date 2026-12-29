import { manualValidationAttachmentEntityLinkProvider } from './modules/attachments/entity-link-provider.js';
import type { AttachmentParentReader } from './modules/attachments/index.js';
import { opaqueSurveyResponseProvider } from './modules/entity-links/opaque-survey-response-provider.js';
import type { EntityLinkProvider, EntityLinkProviderRegistry } from './modules/entity-links/provider-types.js';

/** An end whose product is absent: it resolves to nothing and is never readable. */
const absent = <T extends EntityLinkProvider['entityType']>(entityType: T) => ({ ...opaqueSurveyResponseProvider, entityType });

/**
 * `attachmentParents` are the readers the attachment end consults (the same ones the download path uses); none registered
 * = every attachment end is denied. `providers` are the product ends: a type registered twice throws, and a type without
 * one is `absent`.
 */
export function buildEntityLinkProviders(
  opts: { attachmentParents?: readonly AttachmentParentReader[]; providers?: readonly EntityLinkProvider[] } = {},
): EntityLinkProviderRegistry {
  const core = {
    survey_response: opaqueSurveyResponseProvider,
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
    voc: absent('voc'),
    survey: absent('survey'),
    finding: absent('finding'),
    voc_cluster: absent('voc_cluster'),
    task_request: absent('task_request'),
    task: absent('task'),
    validation_round: absent('validation_round'),
    ...products,
  };
}
