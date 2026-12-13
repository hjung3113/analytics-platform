export function isRecommendationPair(sourceVocId: string, candidateVocId: string): boolean {
  return sourceVocId !== candidateVocId;
}

export function canConfirmRecommendation(
  sourceManagedSystemId: string,
  candidateManagedSystemId: string,
): boolean {
  return sourceManagedSystemId === candidateManagedSystemId;
}
