import { CAPABILITY_LABELS, CAPABILITY_LABELS_EN, type DeclaredCapabilityItem, isCapability, isDeclaredCapabilityId } from '@ap/feature-shared';

export { CAPABILITY_LABELS, CAPABILITY_LABELS_EN } from '@ap/feature-shared';

/** Marker for a grant, deny or request whose declared capability the deployment bundle no longer declares (ADR-0157). */
const capabilityLabels = { ko: CAPABILITY_LABELS, en: CAPABILITY_LABELS_EN };
const unknownLabel = { ko: '권한 요청', en: 'Permission request' };

export const UNDECLARED_CAPABILITY_LABEL = '선언에 없음';
export const UNDECLARED_CAPABILITY_TEXT = {
  ko: UNDECLARED_CAPABILITY_LABEL,
  en: 'Missing from declarations',
} as const;

/**
 * A declared capability (ADR-0157 decision 9) shows its display name with its id beside it; until the server read is
 * loaded, or when the bundle no longer declares it, the id alone. Display names are plain text only.
 */
export function getCapabilityDisplayLabel(
  capability: string,
  declared: readonly DeclaredCapabilityItem[] = [],
  lang: keyof typeof capabilityLabels = 'ko',
): string {
  if (isCapability(capability)) return capabilityLabels[lang][capability];
  if (isDeclaredCapabilityId(capability)) {
    const item = declared.find((entry) => entry.id === capability);
    return item && item.display_name !== item.id ? `${item.display_name} (${item.id})` : capability;
  }
  return unknownLabel[lang];
}
