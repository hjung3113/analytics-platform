export const MCC_BASIS_KEY = 'basis';
export const MCC_MODULE_BASES = ['module-motion', 'type-motion', 'module'] as const;
export const MCC_BASES = [...MCC_MODULE_BASES, 'wafer'] as const;
export type MccScreenBasis = typeof MCC_BASES[number];
export const DEFAULT_MCC_BASIS: MccScreenBasis = 'module-motion';
export const isMccScreenBasis = (value: string): value is MccScreenBasis => MCC_BASES.some(basis => basis === value);
