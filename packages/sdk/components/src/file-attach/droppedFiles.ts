const DIRECTORY_METADATA = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

type DropSource = File | FileSystemEntry;

export async function readDroppedFiles(transfer: DataTransfer, signal: AbortSignal) {
  // The browser only exposes drag data during the drop event. Snapshot it before awaiting any reads.
  const flatFiles = Array.from(transfer.files);
  const sources = Array.from(transfer.items ?? []).flatMap<DropSource>(item => {
    if (item.kind !== 'file') return [];
    const source = item.webkitGetAsEntry?.() ?? item.getAsFile();
    return source ? [source] : [];
  });
  if (flatFiles.length && !sources.some(source => 'isDirectory' in source && source.isDirectory)) {
    return { files: flatFiles, unreadable: [] };
  }

  const files: File[] = [];
  const unreadable: string[] = [];
  async function walk(source: DropSource): Promise<void> {
    if (signal.aborted) return;
    if (!('isDirectory' in source)) {
      files.push(source);
      return;
    }
    try {
      if (source.isDirectory) {
        const reader = (source as FileSystemDirectoryEntry).createReader();
        // A directory can span multiple batches. Only an empty batch marks the end.
        while (!signal.aborted) {
          const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
          if (!entries.length) break;
          for (const entry of entries) {
            if (signal.aborted) break;
            if (entry.isFile && DIRECTORY_METADATA.has(entry.name)) continue;
            await walk(entry);
          }
        }
      } else if (source.isFile) {
        files.push(await new Promise<File>((resolve, reject) => (source as FileSystemFileEntry).file(resolve, reject)));
      }
    } catch {
      // Report the unreadable entry and continue with its readable siblings.
      unreadable.push(source.name);
    }
  }

  for (const source of sources) {
    if (signal.aborted) break;
    await walk(source);
  }
  return { files, unreadable };
}
