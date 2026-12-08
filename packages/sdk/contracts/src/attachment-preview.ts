export const PREVIEW_ENCODINGS = ['utf-8', 'cp949', 'utf-8-bom'] as const;
export const PREVIEW_DELIMITERS = ['comma', 'tab', 'none'] as const;
export const PREVIEW_ERROR_CODES = ['preview.too_large', 'preview.timeout', 'preview.unsupported', 'preview.not_found'] as const;

type Encoding = (typeof PREVIEW_ENCODINGS)[number];
type Delimiter = (typeof PREVIEW_DELIMITERS)[number];

export type FilePreviewRequest = {
  attachmentId: string;
  from: number;
  limit: number;
  sheet?: string;
  encoding?: Encoding;
  delimiter?: Delimiter;
  /** Opaque token from the previous text window, sent with that window's nextFrom. */
  resume?: string;
};

type PreviewRows = {
  attachmentId: string;
  sha256: string;
  encodingReplaced: boolean;
  rows: { row: number; cells: string[] }[];
  nextFrom: number | null;
  truncated: { columns: boolean; cells: boolean };
};

export type FilePreviewWindow = PreviewRows & (
  | { format: 'text'; encoding: Encoding; delimiter: Delimiter; sheet: null; sheets: { name: string }[]; resume?: string | null }
  | { format: 'sheet'; encoding: null; delimiter: null; sheet: string; sheets: { name: string }[] }
);

export type FilePreviewErrorCode = (typeof PREVIEW_ERROR_CODES)[number];
