/** Accepted model header aliases, checked against the API declaration by modelImportContract.test.ts. */
export const MODEL_HEADER_ALIASES = {
  vendor_name: ['설비사명', '설비사', '메이커명', '메이커', '제조사', 'vendor_name'],
  model_name: ['모델명', '모델', 'model_name'],
  process_names: ['공정명', '공정', 'process_names'],
  vendor_code: ['vendor_code'],
  model_code: ['model_code'],
  process_codes: ['process_codes'],
} as const;

export const MODEL_GRID_LABELS = {
  vendor_name: { ko: '설비사명', en: 'Maker name' },
  process_names: { ko: '공정명', en: 'Process name' },
  model_name: { ko: '모델명', en: 'Model name' },
} as const;

/** The file importer accepts these headers, but the grid has no matching columns. */
export const MODEL_UNSUPPORTED_GRID_HEADERS = Object.entries(MODEL_HEADER_ALIASES)
  .filter(([field]) => !Object.hasOwn(MODEL_GRID_LABELS, field))
  .flatMap(([, aliases]): readonly string[] => aliases);

/** Order of the name columns in the grid and in the copied template. */
export const MODEL_TEMPLATE_COLUMNS = ([
  { field: 'vendor_name', required: true },
  { field: 'process_names', required: false },
  { field: 'model_name', required: true },
] as const).map(({ field, required }) => ({
  field,
  required,
  // The grid accepts both display labels as well as the API aliases for each field.
  headerAliases: [...MODEL_HEADER_ALIASES[field], ...Object.values(MODEL_GRID_LABELS[field])],
}));
