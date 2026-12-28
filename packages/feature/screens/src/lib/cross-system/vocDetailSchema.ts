import {
  type VocDetailEnvelope,
  type VocSummaryEnvelope,
  vocDetailEnvelopeSchema,
  vocSummaryEnvelopeSchema,
} from '@ap/feature-shared';

export type VocDetailResult = VocDetailEnvelope | VocSummaryEnvelope;

// Pick the schema by shape: a body is a summary only when it carries no field that belongs to the full detail alone; otherwise the
// detail schema decides, so a malformed full detail surfaces as an error instead of reading as «권한 제한».
const detailOnlyFields = Object.keys(vocDetailEnvelopeSchema.shape).filter((key) => !(key in vocSummaryEnvelopeSchema.shape));

export const vocDetailResultSchema = {
  parse(data: unknown): VocDetailResult {
    return typeof data === 'object' && data !== null && !detailOnlyFields.some((key) => key in data)
      ? vocSummaryEnvelopeSchema.parse(data)
      : vocDetailEnvelopeSchema.parse(data);
  },
};
