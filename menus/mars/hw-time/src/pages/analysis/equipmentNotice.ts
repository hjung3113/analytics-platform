import { isAnswered, type ApiResponse } from '@ap/contracts';

/**
 * Whether an answer may explain that selected equipment does not match the conditions. Every confirmed finding says that data is missing or late (06 §19),
 * and then absence from the answer proves nothing; an `unknown` finding is no such statement.
 */
export function isConclusivePopulation(response: Pick<ApiResponse<unknown>, 'outcome' | 'assessments'> | null | undefined): boolean {
  return !!response && isAnswered(response.outcome) && !response.assessments.some(finding => finding.state === 'confirmed');
}
