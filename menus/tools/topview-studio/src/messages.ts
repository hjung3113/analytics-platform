import type { Text } from '@ap/kernel';

export const STUDIO_MESSAGES = {
  propertiesSaveStatus: { ko: '저장 상태', en: 'Save status' },
  propertiesSaved: { ko: '저장됨', en: 'Saved' },
  propertiesUnsaved: { ko: '저장 안 됨', en: 'Unsaved changes' },
  onboardingFleet: { ko: 'Fleet', en: 'Fleet' },
  onboardingEquipmentScopes: { ko: '설비 범위', en: 'Equipment scope' },
  onboardingSampleWindows: { ko: 'Sample Windows', en: 'Sample Windows' },
  onboardingBindings: { ko: 'Binding', en: 'Bindings' },
  onboardingLayoutDraft: { ko: 'Layout 초안', en: 'Layout draft' },
  onboardingBundledTemplates: { ko: '기본 제공 EV Template', en: 'Bundled EV Templates' },
  onboardingObservedInventory: { ko: 'Observed Inventory', en: 'Observed Inventory' },
  onboardingTypeDictionary: { ko: 'Type Dictionary', en: 'Type Dictionary' },
  onboardingAliasRules: { ko: 'Alias 규칙', en: 'Alias rules' },
  onboardingMappingVersion: { ko: 'Mapping Version', en: 'Mapping Version' },
  onboardingMappingVersionUnavailable: { ko: '최신 Mapping Version을 확인할 수 없습니다.', en: 'The latest Mapping Version is unavailable.' },
  onboardingBaselineInventory: { ko: 'Baseline Inventory', en: 'Baseline Inventory' },
  onboardingPinnedRevision: { ko: '게시된 Layout Revision', en: 'Published Layout revision' },
  onboardingLayoutRevisions: { ko: 'Layout Revision 이력', en: 'Layout revision history' },
} satisfies Record<string, Text>;
