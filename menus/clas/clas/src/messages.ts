/** Fixed CLAS copy (06 §23 copy table). The screen reads it with `tx`, like its other copy, so its tests' `useI18n` stub still covers it. */
export const CLAS_MESSAGES = {
  // Module row names read in the operation flow chart (#3764 UX-06, owner-confirmed wording; GLOSSARY «LL · TM · CH»).
  operationTimeModuleNameTerms: { ko: 'LL1·LL2: Load Lock(대기압 ↔ 진공 전환실) · TM: Transfer Module(이송 로봇실) · CH1–CH3: Chamber(공정실). 행 이름은 설비 안 Module입니다.', en: 'LL1 · LL2: Load Lock (atmosphere ↔ vacuum) · TM: Transfer Module (robot) · CH1–CH3: Chamber (process). Rows are Modules inside the equipment.' },
} as const;
