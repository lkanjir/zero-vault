import { describe, expect, it } from 'vitest';
import {
  DropFileSystemDirectoryEntry,
  DropFileSystemEntry,
  DropFileSystemFileEntry,
  extractDropItems,
  hasDraggedFiles,
  scanDirectoryInputFiles,
  scanDroppedEntries,
} from './folder-upload-scanner';

describe('folder-upload-scanner', () => {
  it('scans webkitdirectory files, derives all ancestor folder paths, and sorts shallowest-first', () => {
    const f1 = makeRelativeFile('a.txt', 'Photos/2026/Summer/a.txt');
    const f2 = makeRelativeFile('b.txt', 'Photos/2026/b.txt');
    const f3 = makeRelativeFile('notes.md', ' Photos / 2026 / Winter / notes.md ');

    const batches = scanDirectoryInputFiles([f1, f2, f3]);

    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      rootName: 'Photos',
      folderPaths: ['Photos', 'Photos/2026', 'Photos/2026/Summer', 'Photos/2026/Winter'],
    });
    expect(batches[0].files.map((item) => item.relativePath)).toStrictEqual([
      'Photos/2026/Summer/a.txt',
      'Photos/2026/b.txt',
      'Photos/2026/Winter/notes.md',
    ]);
    expect(batches[0].files.map((item) => item.folderPath)).toStrictEqual([
      'Photos/2026/Summer',
      'Photos/2026',
      'Photos/2026/Winter',
    ]);
  });

  it('ignores files without a valid folder webkitRelativePath', () => {
    const bareFile = new File(['x'], 'orphan.txt');
    const topOnly = makeRelativeFile('orphan.txt', 'orphan.txt');

    expect(scanDirectoryInputFiles([bareFile, topOnly])).toStrictEqual([]);
  });

  it('loops readEntries() until empty, preserves empty folders, and handles mixed drops', async () => {
    const looseFile = new File(['loose'], 'readme.txt', { type: 'text/plain' });
    const nestedFile1 = new File(['1'], 'one.txt');
    const nestedFile2 = new File(['2'], 'two.txt');
    const nestedFile3 = new File(['3'], 'three.txt');

    const emptyChildDir = makeDirectoryEntry('EmptySub', [[]]);
    const bigDir = makeDirectoryEntry('Project', [
      // Simulate browser paging readEntries() across multiple chunks
      [makeFileEntry(nestedFile1), emptyChildDir],
      [makeFileEntry(nestedFile2), makeFileEntry(nestedFile3)],
      [],
    ]);
    const emptyRootDir = makeDirectoryEntry('EmptyRoot', [[]]);

    const scanned = await scanDroppedEntries({
      entries: [makeFileEntry(looseFile), bigDir, emptyRootDir],
      fallbackFiles: [],
    });

    expect(scanned.looseFiles).toStrictEqual([looseFile]);
    expect(scanned.folders).toHaveLength(2);
    expect(scanned.folders[0]).toMatchObject({
      rootName: 'Project',
      folderPaths: ['Project', 'Project/EmptySub'],
    });
    expect(scanned.folders[0].files.map((item) => item.relativePath)).toStrictEqual([
      'Project/one.txt',
      'Project/two.txt',
      'Project/three.txt',
    ]);
    expect(scanned.folders[1]).toStrictEqual({
      rootName: 'EmptyRoot',
      folderPaths: ['EmptyRoot'],
      files: [],
    });
  });

  it('extracts webkitGetAsEntry entries synchronously and falls back to files when unavailable', () => {
    const fallbackFile = new File(['data'], 'fallback.txt');
    const dirEntry = makeDirectoryEntry('Docs', [[]]);

    const mockDataTransfer = {
      items: [
        {
          kind: 'string',
          webkitGetAsEntry: () => null,
          getAsFile: () => null,
        },
        {
          kind: 'file',
          webkitGetAsEntry: () => dirEntry,
          getAsFile: () => null,
        },
        {
          kind: 'file',
          getAsFile: () => fallbackFile,
        },
      ],
      files: [],
    } as unknown as DataTransfer;

    const extracted = extractDropItems(mockDataTransfer);
    expect(extracted.entries).toStrictEqual([dirEntry]);
    expect(extracted.fallbackFiles).toStrictEqual([fallbackFile]);
  });

  it('preserves blank middle folder segments instead of silently moving files into an ancestor folder', () => {
    const weirdFile = makeRelativeFile('secret.txt', 'Docs/   /secret.txt');

    const batches = scanDirectoryInputFiles([weirdFile]);

    expect(batches).toHaveLength(1);
    expect(batches[0].folderPaths).toContain('Docs/');
    expect(batches[0].files[0].folderPath).toBe('Docs/');
  });

  it('bounds recursive directory scanning against symlink cycles', async () => {
    const loopEntry: DropFileSystemDirectoryEntry = {
      isFile: false,
      isDirectory: true,
      name: 'Loop',
      createReader: () => {
        let done = false;
        return {
          readEntries: (success) => {
            if (done) {
              success([]);
              return;
            }
            done = true;
            success([loopEntry]);
          },
        };
      },
    };

    const scanned = await scanDroppedEntries({
      entries: [loopEntry],
      fallbackFiles: [],
    });

    expect(scanned.folders).toHaveLength(1);
    expect(scanned.folders[0].folderPaths.length).toBe(64);
    expect(scanned.folders[0].folderPaths.at(-1)?.split('/').length).toBe(64);
  });

  it('includes files at depth 64 while omitting subdirectories at depth 65', async () => {
    const deepFile = new File(['leaf'], 'leaf.txt', { type: 'text/plain' });
    let currentDir = makeDirectoryEntry('d64', [
      [makeFileEntry(deepFile), makeDirectoryEntry('d65', [[]])],
    ]);
    for (let depth = 63; depth >= 1; depth -= 1) {
      currentDir = makeDirectoryEntry(`d${depth}`, [[currentDir]]);
    }

    const scanned = await scanDroppedEntries({
      entries: [currentDir],
      fallbackFiles: [],
    });

    expect(scanned.folders).toHaveLength(1);
    expect(scanned.folders[0].folderPaths).toHaveLength(64);
    expect(scanned.folders[0].folderPaths.at(-1)?.split('/').length).toBe(64);
    expect(scanned.folders[0].files).toHaveLength(1);
    expect(scanned.folders[0].files[0].file).toBe(deepFile);
    expect(scanned.folders[0].files[0].folderPath.split('/').length).toBe(64);
  });

  it('falls back to dataTransfer.files when items list is absent or yields no entries/files', () => {
    const file = new File(['abc'], 'plain.txt');
    const missingItemsTransfer = {
      items: undefined,
      files: [file],
    } as unknown as DataTransfer;

    expect(extractDropItems(missingItemsTransfer)).toStrictEqual({
      entries: [],
      fallbackFiles: [file],
    });

    const emptyItemsTransfer = {
      items: [
        {
          kind: 'file',
          webkitGetAsEntry: () => null,
          getAsFile: () => null,
        },
      ],
      files: [file],
    } as unknown as DataTransfer;

    expect(extractDropItems(emptyItemsTransfer)).toStrictEqual({
      entries: [],
      fallbackFiles: [file],
    });

    expect(extractDropItems(null)).toStrictEqual({
      entries: [],
      fallbackFiles: [],
    });
  });

  it('recovers via item.getAsFile() when webkitGetAsEntry throws or fileEntry.file() fails', async () => {
    const recoveredFromThrow = new File(['a'], 'throw-fallback.txt');
    const recoveredFromReadError = new File(['b'], 'read-fallback.txt');

    const failingFileEntry: DropFileSystemFileEntry = {
      isFile: true,
      isDirectory: false,
      name: 'read-fallback.txt',
      file: (_success, error) => error?.(new DOMException('Unreadable', 'NotReadableError')),
    };

    const mockDataTransfer = {
      items: [
        {
          kind: 'file',
          webkitGetAsEntry: () => {
            throw new Error('Unsupported');
          },
          getAsFile: () => recoveredFromThrow,
        },
        {
          kind: 'file',
          webkitGetAsEntry: () => failingFileEntry,
          getAsFile: () => recoveredFromReadError,
        },
      ],
      files: [],
    } as unknown as DataTransfer;

    const extracted = extractDropItems(mockDataTransfer);
    const scanned = await scanDroppedEntries(extracted);

    expect(scanned.looseFiles).toStrictEqual([recoveredFromThrow, recoveredFromReadError]);
  });

  it('skips unreadable nested file entries and failing directory readers without aborting the drop', async () => {
    const goodFile = new File(['good'], 'good.txt');
    const brokenFileEntry: DropFileSystemFileEntry = {
      isFile: true,
      isDirectory: false,
      name: 'broken.txt',
      file: (_success, error) => error?.(new DOMException('Denied', 'NotReadableError')),
    };
    const brokenDirEntry: DropFileSystemDirectoryEntry = {
      isFile: false,
      isDirectory: true,
      name: 'Locked',
      createReader: () => ({
        readEntries: (_success, error) => error?.(new DOMException('Denied', 'NotReadableError')),
      }),
    };
    const rootDir = makeDirectoryEntry('Mixed', [
      [brokenFileEntry, makeFileEntry(goodFile), brokenDirEntry],
    ]);

    const scanned = await scanDroppedEntries({
      entries: [rootDir],
      fallbackFiles: [],
    });

    expect(scanned.folders).toHaveLength(1);
    expect(scanned.folders[0].folderPaths).toStrictEqual(['Mixed', 'Mixed/Locked']);
    expect(scanned.folders[0].files.map((item) => item.relativePath)).toStrictEqual([
      'Mixed/good.txt',
    ]);
  });

  it('detects dragged files across standard types, Firefox type, files list, and DataTransferItem kind', () => {
    expect(hasDraggedFiles(null)).toBe(false);
    expect(hasDraggedFiles(undefined)).toBe(false);
    expect(
      hasDraggedFiles({
        types: ['text/plain'],
        files: [],
        items: [{ kind: 'string' }],
      } as unknown as DataTransfer),
    ).toBe(false);
    expect(
      hasDraggedFiles({
        types: ['Files'],
        files: [],
        items: [],
      } as unknown as DataTransfer),
    ).toBe(true);
    expect(
      hasDraggedFiles({
        types: ['application/x-moz-file'],
        files: [],
        items: [],
      } as unknown as DataTransfer),
    ).toBe(true);
    expect(
      hasDraggedFiles({
        types: [],
        files: [new File(['x'], 'a.txt')],
        items: [],
      } as unknown as DataTransfer),
    ).toBe(true);
    expect(
      hasDraggedFiles({
        types: [],
        files: [],
        items: [{ kind: 'file' }],
      } as unknown as DataTransfer),
    ).toBe(true);
  });
});

function makeRelativeFile(name: string, relativePath: string): File {
  const file = new File(['content'], name, { type: 'text/plain' });
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
  return file;
}

function makeFileEntry(file: File): DropFileSystemFileEntry {
  return {
    isFile: true,
    isDirectory: false,
    name: file.name,
    file: (success) => success(file),
  };
}

function makeDirectoryEntry(
  name: string,
  chunks: readonly (readonly DropFileSystemEntry[])[],
): DropFileSystemDirectoryEntry {
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      let chunkIndex = 0;
      return {
        readEntries: (success) => {
          const next = chunks[chunkIndex] ?? [];
          chunkIndex += 1;
          success(next);
        },
      };
    },
  };
}
