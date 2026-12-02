export type FolderUploadFile = {
  file: File;
  folderPath: string;
  relativePath: string;
};

export type FolderUploadBatch = {
  rootName: string;
  folderPaths: readonly string[];
  files: readonly FolderUploadFile[];
};

export type ScannedDropPayload = {
  folders: readonly FolderUploadBatch[];
  looseFiles: readonly File[];
};

export type DropFileSystemEntry = {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
};

export type DropFileSystemFileEntry = DropFileSystemEntry & {
  readonly isFile: true;
  file(successCallback: (file: File) => void, errorCallback?: (error: DOMException) => void): void;
};

export type DropFileSystemDirectoryReader = {
  readEntries(
    successCallback: (entries: readonly DropFileSystemEntry[]) => void,
    errorCallback?: (error: DOMException) => void,
  ): void;
};

export type DropFileSystemDirectoryEntry = DropFileSystemEntry & {
  readonly isDirectory: true;
  createReader(): DropFileSystemDirectoryReader;
};

export type ExtractedDropItems = {
  readonly entries: readonly DropFileSystemEntry[];
  readonly fallbackFiles: readonly File[];
  readonly entryFallbacks?: ReadonlyMap<DropFileSystemEntry, File>;
};

type MutableBatch = {
  rootName: string;
  folderPaths: Set<string>;
  files: FolderUploadFile[];
};

const MAX_FOLDER_SCAN_DEPTH = 64;

export function hasDraggedFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) {
    return false;
  }

  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes('Files') || types.includes('application/x-moz-file')) {
    return true;
  }

  if ((dataTransfer.files?.length ?? 0) > 0) {
    return true;
  }

  return Array.from(dataTransfer.items ?? []).some((item) => item.kind === 'file');
}

export function scanDirectoryInputFiles(files: readonly File[]): FolderUploadBatch[] {
  const batchesByRoot = new Map<string, MutableBatch>();

  for (const file of files) {
    const rawRelativePath = file.webkitRelativePath;
    if (!rawRelativePath) {
      continue;
    }

    const strippedPath = rawRelativePath.replace(/^\/+|\/+$/g, '');
    if (strippedPath.length === 0) {
      continue;
    }

    const segments = strippedPath.split('/').map((segment) => segment.trim());

    if (segments.length < 2 || segments[0].length === 0) {
      continue;
    }

    const folderSegments = segments.slice(0, -1);
    const rootName = folderSegments[0];
    const folderPath = folderSegments.join('/');
    const fileName = segments[segments.length - 1];

    let batch = batchesByRoot.get(rootName);
    if (!batch) {
      batch = {
        rootName,
        folderPaths: new Set<string>(),
        files: [],
      };
      batchesByRoot.set(rootName, batch);
    }

    for (let depth = 1; depth <= folderSegments.length; depth += 1) {
      batch.folderPaths.add(folderSegments.slice(0, depth).join('/'));
    }

    batch.files.push({
      file,
      folderPath,
      relativePath: `${folderPath}/${fileName}`,
    });
  }

  return Array.from(batchesByRoot.values()).map((batch) => ({
    rootName: batch.rootName,
    folderPaths: sortFolderPathsByDepth(batch.folderPaths),
    files: batch.files,
  }));
}

export function extractDropItems(dataTransfer: DataTransfer | null): ExtractedDropItems {
  if (!dataTransfer) {
    return { entries: [], fallbackFiles: [] };
  }

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    const entries: DropFileSystemEntry[] = [];
    const fallbackFiles: File[] = [];
    const entryFallbacks = new Map<DropFileSystemEntry, File>();

    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind !== 'file') {
        continue;
      }

      const fallbackFile = readItemAsFile(item);

      if (typeof item.webkitGetAsEntry === 'function') {
        let entry: DropFileSystemEntry | null = null;
        try {
          entry = item.webkitGetAsEntry() as DropFileSystemEntry | null;
        } catch {
          entry = null;
        }

        if (entry !== null) {
          entries.push(entry);
          if (entry.isFile && fallbackFile !== null) {
            entryFallbacks.set(entry, fallbackFile);
          }
          continue;
        }
      }

      if (fallbackFile !== null) {
        fallbackFiles.push(fallbackFile);
      }
    }

    if (entries.length > 0 || fallbackFiles.length > 0) {
      return entryFallbacks.size > 0
        ? { entries, fallbackFiles, entryFallbacks }
        : { entries, fallbackFiles };
    }
  }

  return {
    entries: [],
    fallbackFiles: Array.from(dataTransfer.files ?? []),
  };
}

export async function scanDroppedEntries(
  extracted: ExtractedDropItems,
): Promise<ScannedDropPayload> {
  const looseFiles: File[] = [...extracted.fallbackFiles];
  const folders: FolderUploadBatch[] = [];

  for (const entry of extracted.entries) {
    if (isFileEntry(entry)) {
      try {
        const file = await readFileEntry(entry);
        looseFiles.push(file);
      } catch {
        const fallbackFile = extracted.entryFallbacks?.get(entry);
        if (fallbackFile) {
          looseFiles.push(fallbackFile);
        }
      }
      continue;
    }

    if (entry.isFile) {
      const fallbackFile = extracted.entryFallbacks?.get(entry);
      if (fallbackFile) {
        looseFiles.push(fallbackFile);
      }
      continue;
    }

    if (isDirectoryEntry(entry)) {
      const rootName = entry.name.trim() || entry.name;
      const folderPaths = new Set<string>([rootName]);
      const files: FolderUploadFile[] = [];

      await walkDirectoryEntry(entry, rootName, folderPaths, files, 1);

      folders.push({
        rootName,
        folderPaths: sortFolderPathsByDepth(folderPaths),
        files,
      });
    }
  }

  return { folders, looseFiles };
}

async function walkDirectoryEntry(
  directoryEntry: DropFileSystemDirectoryEntry,
  currentFolderPath: string,
  folderPaths: Set<string>,
  files: FolderUploadFile[],
  depth: number,
): Promise<void> {
  if (depth > MAX_FOLDER_SCAN_DEPTH) {
    return;
  }

  const children = await readAllDirectoryEntries(directoryEntry);

  for (const child of children) {
    if (isFileEntry(child)) {
      try {
        const file = await readFileEntry(child);
        const fileName = file.name.trim() || child.name.trim() || file.name;
        files.push({
          file,
          folderPath: currentFolderPath,
          relativePath: `${currentFolderPath}/${fileName}`,
        });
      } catch {
        // Skip unreadable individual entries so the rest of the drop can proceed.
      }
      continue;
    }

    if (isDirectoryEntry(child) && depth < MAX_FOLDER_SCAN_DEPTH) {
      const childName = child.name.trim() || child.name;
      const childPath = `${currentFolderPath}/${childName}`;
      folderPaths.add(childPath);
      await walkDirectoryEntry(child, childPath, folderPaths, files, depth + 1);
    }
  }
}

async function readAllDirectoryEntries(
  directoryEntry: DropFileSystemDirectoryEntry,
): Promise<DropFileSystemEntry[]> {
  let reader: DropFileSystemDirectoryReader;
  try {
    reader = directoryEntry.createReader();
  } catch {
    return [];
  }

  const collected: DropFileSystemEntry[] = [];

  for (;;) {
    try {
      const batch = await readNextDirectoryBatch(reader);
      if (batch.length === 0) {
        break;
      }

      collected.push(...batch);
    } catch {
      break;
    }
  }

  return collected;
}

function readItemAsFile(item: DataTransferItem): File | null {
  if (typeof item.getAsFile !== 'function') {
    return null;
  }

  try {
    return item.getAsFile();
  } catch {
    return null;
  }
}

function readNextDirectoryBatch(
  reader: DropFileSystemDirectoryReader,
): Promise<readonly DropFileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    reader.readEntries(
      (entries) => resolve(entries),
      (error) => reject(error),
    );
  });
}

function readFileEntry(fileEntry: DropFileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    fileEntry.file(
      (file) => resolve(file),
      (error) => reject(error),
    );
  });
}

function isFileEntry(entry: DropFileSystemEntry): entry is DropFileSystemFileEntry {
  return entry.isFile && typeof (entry as Partial<DropFileSystemFileEntry>).file === 'function';
}

function isDirectoryEntry(entry: DropFileSystemEntry): entry is DropFileSystemDirectoryEntry {
  return (
    entry.isDirectory &&
    typeof (entry as Partial<DropFileSystemDirectoryEntry>).createReader === 'function'
  );
}

function sortFolderPathsByDepth(paths: Iterable<string>): string[] {
  return Array.from(paths).sort((left, right) => {
    const depthDiff = left.split('/').length - right.split('/').length;
    if (depthDiff !== 0) {
      return depthDiff;
    }

    return left.localeCompare(right);
  });
}
