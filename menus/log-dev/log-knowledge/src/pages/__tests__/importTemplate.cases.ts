// Expected fields are independent of both classifiers. The menu contract and API drift use the same sheets.
const maker = 'Maker A';
const model = 'Model A';
const process = 'Etch';
const names = { vendor_name: maker, model_name: model };
const allNames = { ...names, process_names: process };

type Rows = Record<string, string>[];
type FileExpectation = Rows | { code: string; detail?: string[] };
export type ModelSheetCase = {
  label: string;
  sheet: string[][];
  grid: string[][] | RegExp;
  preview: string[][] | 'original' | 'repeated-header';
  file: FileExpectation;
};

const nameSheet = (label: string, header: string[], row: string[], grid: ModelSheetCase['grid'], file: Rows): ModelSheetCase => ({
  label, sheet: [header, row], grid, preview: [row.length === 2 ? [maker, model] : [maker, process, model]], file,
});

const extras = [
  ['vendor_code', 'MK1'], ['process_codes', 'ETCH'], ['model_code', 'M1'], ['Notes', 'Memo'],
] as const;
const nameColumns = [['vendor_name', maker], ['model_name', model]] as const;
const processColumn = ['process_names', process] as const;

function permutations<T>(values: readonly T[]): T[][] {
  if (values.length <= 1) return [[...values]];
  return values.flatMap((value, index) => permutations(values.filter((_, i) => i !== index)).map(rest => [value, ...rest]));
}

const extraColumnSheets = [nameColumns, [...nameColumns, processColumn]].flatMap(columns =>
  permutations(columns).flatMap(order => extras.flatMap(([extra, value]) => Array.from({ length: order.length + 1 }, (_, position) => {
    const header = order.map(([field]): string => field);
    const row = order.map(([, cell]): string => cell);
    header.splice(position, 0, extra);
    row.splice(position, 0, value);
    const expected = order.length === 2 ? names : allNames;
    return {
      label: `${extra} at position ${position + 1} in ${order.map(([field]) => field).join('/')}`,
      sheet: [header, row], grid: new RegExp(`${extra}.*CSV`), preview: 'original' as const,
      file: [extra === 'Notes' ? expected : { ...expected, [extra]: value }],
    };
  }))),
);

export const modelSheetCases: ModelSheetCase[] = [
  ...['설비사명', '설비사', '메이커명', '메이커', '제조사', 'vendor_name'].map(alias =>
    nameSheet(`maker alias ${alias}`, [alias, '모델명'], [maker, model], [[maker, model]], [names])),
  ...['공정명', '공정', 'process_names'].map(alias =>
    nameSheet(`process alias ${alias}`, ['설비사명', alias, '모델명'], [maker, process, model], [[maker, process, model]], [allNames])),
  ...['모델명', '모델', 'model_name'].map(alias =>
    nameSheet(`model alias ${alias}`, ['설비사명', '공정명', alias], [maker, process, model], [[maker, process, model]], [allNames])),
  nameSheet('reversed names', ['model_name', 'vendor_name'], [model, maker], /설비사명.*열 순서/, [names]),
  ...([
    [['vendor_name', 'model_name', 'process_names'], [maker, model, process], '공정명'],
    [['process_names', 'vendor_name', 'model_name'], [process, maker, model], '설비사명'],
    [['process_names', 'model_name', 'vendor_name'], [process, model, maker], '설비사명'],
    [['model_name', 'vendor_name', 'process_names'], [model, maker, process], '설비사명'],
    [['model_name', 'process_names', 'vendor_name'], [model, process, maker], '설비사명'],
  ] as const).map(([header, row, field]) => nameSheet(`file order ${header.join('/')}`, [...header], [...row], new RegExp(`${field}.*열 순서`), [allNames])),
  nameSheet('BOM, whitespace, NFKC and ASCII case', ['\uFEFF  ＶｅＮＤｏＲ＿ＮａＭｅ ', ' MODEL_NAME '], [maker, model], [[maker, model]], [names]),
  ...extraColumnSheets,
  {
    label: 'custom column between the two required names', sheet: [['제조사', 'Notes', '모델'], [maker, 'Memo', model]],
    grid: /Notes.*CSV/, preview: 'original', file: [names],
  },
  {
    label: 'all extra columns, arbitrary order and blank codes',
    sheet: [['Notes', 'model_code', '모델', 'process_codes', '제조사', 'vendor_code'], ['Memo', '', model, '', maker, '']],
    grid: /Notes.*CSV/, preview: 'original', file: [{ ...names, vendor_code: '', process_codes: '', model_code: '' }],
  },
  {
    label: 'legacy codes in place of names', sheet: [['MODEL_CODE', 'vendor_code', 'process_codes'], ['M1', 'MK1', 'ETCH']],
    grid: /MODEL_CODE.*CSV/, preview: 'original', file: [{ model_code: 'M1', vendor_code: 'MK1', process_codes: 'ETCH' }],
  },
  {
    label: 'header only', sheet: [['vendor_name', 'model_name']], grid: [], preview: 'original', file: { code: 'empty' },
  },
  {
    label: 'header only with code and custom columns', sheet: [['vendor_name', 'model_name', 'model_code', 'Notes']],
    grid: /model_code.*CSV/, preview: 'original', file: { code: 'empty' },
  },
  {
    label: 'identical and alias headers repeated in the body',
    sheet: [['제조사', '모델'], [maker, model], ['제조사', '모델'], [' MODEL_NAME ', ' vendor_name '], ['Maker B', 'Model B']],
    grid: [[maker, model], ['Maker B', 'Model B']], preview: 'repeated-header', file: { code: 'repeated_header' },
  },
  {
    label: 'reordered body aliases and custom columns',
    sheet: [['제조사', 'Notes', '모델', 'Memo'], [maker, 'note', model, 'memo'], ['Memo', 'model_name', 'vendor_name', 'Notes']],
    grid: /Notes.*CSV/, preview: 'repeated-header', file: { code: 'repeated_header' },
  },
  {
    label: 'reordered body aliases with a blank code cell',
    sheet: [['제조사', 'model_code', '모델'], [maker, '', model], ['', 'model_name', 'vendor_name']],
    grid: /model_code.*CSV/, preview: 'repeated-header', file: { code: 'repeated_header' },
  },
  {
    label: 'data containing a header word', sheet: [['제조사', '모델'], [maker, '모델']],
    grid: [[maker, '모델']], preview: [[maker, '모델']], file: [{ vendor_name: maker, model_name: '모델' }],
  },
  {
    label: 'data with header words and a new note', sheet: [['제조사', 'Notes', '모델'], ['제조사', 'A new note', '모델']],
    grid: /Notes.*CSV/, preview: 'original', file: [{ vendor_name: '제조사', model_name: '모델' }],
  },
  {
    label: 'missing required header', sheet: [['설비사명', '공정'], [maker, process]],
    grid: /모델명.*머리글이 없습니다/, preview: 'original', file: { code: 'missing_header', detail: ['모델명'] },
  },
  {
    label: 'duplicate field aliases', sheet: [['제조사', '모델', 'MODEL_NAME'], [maker, model, 'Other']],
    grid: /모델.*MODEL_NAME/, preview: 'original', file: { code: 'duplicate_header', detail: ['모델', 'MODEL_NAME'] },
  },
  {
    label: 'duplicate custom headers', sheet: [['제조사', '모델', 'Notes', 'Notes'], [maker, model, 'One', 'Two']],
    grid: /Notes.*Notes/, preview: 'original', file: { code: 'duplicate_header', detail: ['Notes', 'Notes'] },
  },
  {
    label: 'blank header', sheet: [['제조사', '', '모델'], [maker, '', model]],
    grid: /비어 있는 머리글/, preview: 'original', file: { code: 'invalid_headers' },
  },
];
