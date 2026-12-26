import {
  type VocDetailEnvelope,
  type VocSummaryEnvelope,
  vocDetailEnvelopeSchema,
  vocSummaryEnvelopeSchema,
} from '@ap/feature-shared';

export type VocDetailResult = VocDetailEnvelope | VocSummaryEnvelope;

// Pick the schema by shape: a full detail that fails its schema must surface as an
// error, not fall back to the summary parse and read as «권한 제한».
export const vocDetailResultSchema = {
  parse(data: unknown): VocDetailResult {
    return typeof data === 'object' && data !== null && 'title' in data
      ? vocDetailEnvelopeSchema.parse(data)
      : vocSummaryEnvelopeSchema.parse(data);
  },
};
