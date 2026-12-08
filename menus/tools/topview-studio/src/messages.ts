import type { Text } from '@ap/kernel';

export const STUDIO_MESSAGES = {
  propertiesSaveStatus: { ko: '저장 상태', en: 'Save status' },
  propertiesSaved: { ko: '저장됨', en: 'Saved' },
  propertiesUnsaved: { ko: '저장 안 됨', en: 'Unsaved changes' },
  onboardingFleet: { ko: 'Fleet', en: 'Fleet' },
  onboardingLayoutDraft: { ko: 'Layout 초안', en: 'Layout draft' },
  onboardingBundledTemplates: { ko: '기본 제공 EV Template', en: 'Bundled EV Templates' },
  onboardingObservedInventory: { ko: 'Observed Inventory', en: 'Observed Inventory' },
  onboardingTypeDictionary: { ko: 'Type Dictionary', en: 'Type Dictionary' },
  onboardingAliasRules: { ko: 'Alias 규칙', en: 'Alias rules' },
  onboardingMappingVersion: { ko: 'Mapping Version', en: 'Mapping Version' },
  onboardingLayoutRevisions: { ko: 'Layout Revision 이력', en: 'Layout revision history' },
} satisfies Record<string, Text>;
