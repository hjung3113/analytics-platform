import {
  type VocDetailEnvelope,
  type VocSummaryEnvelope,
  vocDetailEnvelopeSchema,
  vocSummaryEnvelopeSchema,
} from '@ap/feature-shared';

export type VocDetailResult = VocDetailEnvelope | VocSummaryEnvelope;

// Pick the schema by shape: a body is a summary only when it carries neither
// `title` nor `description_rich_content`; otherwise the detail schema decides so
// a malformed full detail surfaces as an error instead of reading as «권한 제한».
export const vocDetailResultSchema = {
  parse(data: unknown): VocDetailResult {
    return typeof data === 'object' &&
      data !== null &&
      !('title' in data) &&
      !('description_rich_content' in data)
      ? vocSummaryEnvelopeSchema.parse(data)
      : vocDetailEnvelopeSchema.parse(data);
  },
};
