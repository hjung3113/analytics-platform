/** ADR-0184 §9. Intake and Round budgets for received logs. */
export const LOG_ARCHIVE_MAX_BYTES = 32 * 1024 * 1024; // Hourly files are about 1 MB compressed.
export const LOG_ARCHIVE_MAX_ENTRIES = 100; // One ZIP cannot consume the 1,000-entry Round budget.
export const LOG_ARCHIVE_ENTRY_MAX_BYTES = 128 * 1024 * 1024; // Headroom over a 50 MB original day.
export const LOG_ARCHIVE_TOTAL_MAX_BYTES = 2 * 1024 * 1024 * 1024; // A single archive may not exceed the Round budget.
export const ROUND_LOG_MAX_FILES = 1000;
export const ROUND_LOG_MAX_COMPRESSED_BYTES = 1024 * 1024 * 1024;
export const LOG_ARCHIVE_MAX_RATIO = 200; // Bound expansion against compressed bytes.
export const LOG_ARCHIVE_ENTRY_NAME_MAX = 1024 - 36 - 1; // fileRef = attachment UUID + '#' + entry name.
// Reject absolute and drive paths, dot segments, backslashes and C0/C1 controls.
export const LOG_ARCHIVE_ENTRY_NAME_PATTERN = new RegExp(
  String.raw`^(?!/|[A-Za-z]:)(?!(?:[^/]*/)*\.{1,2}(?:/|$))[^\u0000-\u001f\u007f-\u009f\\]+(?<!\s)$`,
);

export const LOG_ARCHIVE_MIME_TYPES = { '.gz': 'application/gzip', '.zip': 'application/zip' } as const;

export function logArchiveExtension(name: string): keyof typeof LOG_ARCHIVE_MIME_TYPES | undefined {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith('.gz')) return '.gz';
  if (lower.endsWith('.zip')) return '.zip';
  return undefined;
}

export type LogArchiveEntry = {
  name: string;
  /** One-based position among file entries, in central directory order for ZIP. */
  order: number;
  sha256: string;
  lineCount: number;
  inflatedBytes: number;
};

export const LOG_ARCHIVE_REFUSALS = [
  'too_large', 'unsupported_type', 'type_mismatch', 'invalid_archive', 'entry_name_invalid', 'too_many_entries',
  'entry_too_large', 'archive_too_large', 'inflate_ratio', 'nested_archive', 'encrypted_entry', 'symlink_entry',
  'unsupported_text',
] as const;

export type LogArchiveRefusal = typeof LOG_ARCHIVE_REFUSALS[number];
export type LogArchiveInspection = { ok: true; entries: LogArchiveEntry[] } | { ok: false; reason: LogArchiveRefusal };

export function validLogArchiveEntryName(name: string): boolean {
  return name.length <= LOG_ARCHIVE_ENTRY_NAME_MAX && LOG_ARCHIVE_ENTRY_NAME_PATTERN.test(name);
}

export function isLogArchiveEntries(value: unknown): value is LogArchiveEntry[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > LOG_ARCHIVE_MAX_ENTRIES) return false;
  const names = new Set<string>();
  let total = 0;
  return value.every((entry: unknown, index) => {
    if (!entry || typeof entry !== 'object') return false;
    const { name, order, sha256, lineCount, inflatedBytes } = entry as Partial<LogArchiveEntry>;
    if (Object.keys(entry).length !== 5 || typeof name !== 'string' || !validLogArchiveEntryName(name) ||
        names.has(name) || order !== index + 1 || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        typeof inflatedBytes !== 'number' || !Number.isSafeInteger(inflatedBytes) || inflatedBytes < 0 ||
        inflatedBytes > LOG_ARCHIVE_ENTRY_MAX_BYTES || typeof lineCount !== 'number' ||
        !Number.isSafeInteger(lineCount) || lineCount < 0 || lineCount > inflatedBytes) return false;
    total += inflatedBytes;
    names.add(name);
    return total <= LOG_ARCHIVE_TOTAL_MAX_BYTES;
  });
}

export type RoundLogUpload = {
  attachmentId: string;
  fileName: string;
  archiveSha256: string;
  entries: { entryName: string; contentSha256: string; lineCount: number; byteCount: number; order: number }[];
  totals: { files: number; bytes: number; inflatedBytes: number };
};

export type RoundLogInspectRow =
  | (RoundLogUpload & { ok: true; error: null })
  | { attachmentId: string; fileName: null; archiveSha256: null; ok: false; entries: []; totals: null; error: { path: string[]; code: string } };

export function roundLogUpload(attachmentId: string, fileName: string, archiveSha256: string, bytes: number, entries: LogArchiveEntry[]): RoundLogUpload {
  return {
    attachmentId, fileName, archiveSha256,
    entries: entries.map(({ name, sha256, lineCount, inflatedBytes, order }) => ({
      entryName: name, contentSha256: sha256, lineCount, byteCount: inflatedBytes, order,
    })),
    totals: { files: entries.length, bytes, inflatedBytes: entries.reduce((sum, entry) => sum + entry.inflatedBytes, 0) },
  };
}

/** The first row over the Round budget and all following rows refuse the batch. */
export function applyRoundLogTotals(rows: RoundLogInspectRow[]): RoundLogInspectRow[] {
  let files = 0;
  let bytes = 0;
  let inflatedBytes = 0;
  let exhausted = false;
  return rows.map((row, index) => {
    if (!exhausted && row.ok) {
      files += row.totals.files;
      bytes += row.totals.bytes;
      inflatedBytes += row.totals.inflatedBytes;
      exhausted = files > ROUND_LOG_MAX_FILES || bytes > ROUND_LOG_MAX_COMPRESSED_BYTES ||
        inflatedBytes > LOG_ARCHIVE_TOTAL_MAX_BYTES;
    }
    if (!exhausted) return row;
    return {
      attachmentId: row.attachmentId, ok: false, fileName: null, archiveSha256: null, entries: [], totals: null,
      error: { path: ['attachmentIds', String(index)], code: 'log_total_too_large' },
    };
  });
}

export function roundLogFiles(uploads: RoundLogUpload[]) {
  return uploads.flatMap(upload => upload.entries.map(entry => ({ ...entry, attachmentId: upload.attachmentId })))
    .sort((a, b) => a.entryName.localeCompare(b.entryName, 'en') || a.attachmentId.localeCompare(b.attachmentId, 'en'))
    .map((entry, index) => ({ ...entry, order: index + 1 }));
}

export function roundLogSampleSet(files: ReturnType<typeof roundLogFiles>) {
  return {
    sourceOwner: 'platform-attachment',
    files: files.map(({ attachmentId, entryName, contentSha256, order }) => ({
      fileRef: `${attachmentId}#${entryName}`, order, sha256: contentSha256,
    })),
  };
}
