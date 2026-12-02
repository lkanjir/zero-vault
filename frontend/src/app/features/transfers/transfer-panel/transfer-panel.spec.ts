import { TestBed } from '@angular/core/testing';
import {
  LucideChevronDown,
  LucideFileText,
  LucideFolder,
  LucideTrash2,
  LucideX,
  provideLucideIcons,
} from '@lucide/angular';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderUploadTransfer, UploadTransfer } from '../state/transfer-models';
import { TransferPanel } from './transfer-panel';

describe('TransferPanel', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TransferPanel],
      providers: [
        provideLucideIcons(LucideChevronDown, LucideFileText, LucideFolder, LucideTrash2, LucideX),
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders a grouped folder transfer item with uploaded/total bytes, speed, progress, cancel action, and collapsible per-file errors', () => {
    const fixture = TestBed.createComponent(TransferPanel);
    const activeFolder: FolderUploadTransfer = {
      kind: 'folder',
      id: 'folder-transfer-1',
      folderName: 'Vacation',
      totalSizeBytes: 2048,
      uploadedBytes: 1024,
      totalFiles: 4,
      completedFiles: 2,
      failedFiles: 1,
      totalFolders: 3,
      phase: 'uploading',
      progress: 50,
      bytesPerSecond: 512,
      error: null,
      fileErrors: [
        {
          relativePath: 'Vacation/raw/bad.bin',
          fileName: 'bad.bin',
          code: 'file_too_large',
          message: 'Datoteka ne može biti veća od 512 GB.',
        },
      ],
    };

    const transfers: UploadTransfer[] = [activeFolder];
    fixture.componentRef.setInput('open', true);
    fixture.componentRef.setInput('transfers', transfers);
    fixture.detectChanges();

    const text = normalizeWhitespace((fixture.nativeElement as HTMLElement).textContent ?? '');
    expect(text).toContain('Vacation');
    expect(text).toContain('2/4 datoteka');
    expect(text).toContain('1 KB / 2 KB');
    expect(text).toContain('512 B/s');
    expect(text).toContain('50%');
    expect(text).toContain('Prikaži greške (1)');
    expect(text).not.toContain('Vacation/raw/bad.bin');

    const cancelSpy = vi.fn();
    fixture.componentInstance.cancelRequested.subscribe(cancelSpy);

    const cancelButton = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label="Otkaži prijenos direktorija"]',
    );
    expect(cancelButton).not.toBeNull();
    cancelButton!.click();
    expect(cancelSpy).toHaveBeenCalledExactlyOnceWith('folder-transfer-1');

    const expandButton = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    );
    expect(expandButton).not.toBeNull();
    expandButton!.click();
    fixture.detectChanges();

    const expandedText = normalizeWhitespace(
      (fixture.nativeElement as HTMLElement).textContent ?? '',
    );
    expect(expandedText).not.toContain('Direktoriji:');
    expect(expandedText).not.toContain('Preneseno:');
    expect(expandedText).toContain('Vacation/raw/bad.bin');
    expect(expandedText).toContain('Datoteka ne može biti veća od 512 GB.');
  });

  it('shows exact saved file count phrasing for cancelled folder transfers and plain Zaustavljeno for empty folders', () => {
    const fixture = TestBed.createComponent(TransferPanel);
    const cancelledWithFiles: FolderUploadTransfer = {
      kind: 'folder',
      id: 'cancelled-1',
      folderName: 'Archive',
      totalSizeBytes: 1024 * 1024 * 100,
      uploadedBytes: 1024 * 1024 * 30,
      totalFiles: 80,
      completedFiles: 23,
      failedFiles: 0,
      totalFolders: 5,
      phase: 'cancelled',
      progress: 30,
      bytesPerSecond: null,
      error: null,
      fileErrors: [],
    };
    const cancelledEmpty: FolderUploadTransfer = {
      kind: 'folder',
      id: 'cancelled-empty',
      folderName: 'EmptyDir',
      totalSizeBytes: 0,
      uploadedBytes: 0,
      totalFiles: 0,
      completedFiles: 0,
      failedFiles: 0,
      totalFolders: 1,
      phase: 'cancelled',
      progress: 0,
      bytesPerSecond: null,
      error: null,
      fileErrors: [],
    };

    fixture.componentRef.setInput('open', true);
    fixture.componentRef.setInput('transfers', [cancelledWithFiles, cancelledEmpty]);
    fixture.detectChanges();

    const text = normalizeWhitespace((fixture.nativeElement as HTMLElement).textContent ?? '');
    expect(text).toContain('Zaustavljeno · 23 od 80 datoteka spremljeno');
    expect(text).toContain('23/80 datoteka');
    expect(text).toContain('30 MB / 100 MB');
    expect(text).toContain('Prazan direktorij');
    expect(text).toContain('Zaustavljeno');
  });

  it('omits expand toggle and summary box for folder transfers without errors', () => {
    const fixture = TestBed.createComponent(TransferPanel);
    const cleanFolder: FolderUploadTransfer = {
      kind: 'folder',
      id: 'clean-1',
      folderName: 'Photos',
      totalSizeBytes: 4096,
      uploadedBytes: 4096,
      totalFiles: 5,
      completedFiles: 5,
      failedFiles: 0,
      totalFolders: 2,
      phase: 'completed',
      progress: 100,
      bytesPerSecond: null,
      error: null,
      fileErrors: [],
    };

    fixture.componentRef.setInput('open', true);
    fixture.componentRef.setInput('transfers', [cleanFolder]);
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('button[aria-expanded]')).toBeNull();
    expect(host.textContent ?? '').not.toContain('Prikaži grešk');
    expect(host.textContent ?? '').not.toContain('Direktoriji:');
  });

  it('renders expand toggle and folder-level error details when transfer.error is set without fileErrors', () => {
    const fixture = TestBed.createComponent(TransferPanel);
    const failedFolder: FolderUploadTransfer = {
      kind: 'folder',
      id: 'folder-err-1',
      folderName: 'Blocked',
      totalSizeBytes: 1024,
      uploadedBytes: 0,
      totalFiles: 2,
      completedFiles: 0,
      failedFiles: 0,
      totalFolders: 1,
      phase: 'failed',
      progress: 0,
      bytesPerSecond: null,
      error: {
        status: 409,
        code: 'folder_path_conflict',
        message: 'Na odabranoj putanji već postoji datoteka s istim nazivom.',
      },
      fileErrors: [],
    };

    fixture.componentRef.setInput('open', true);
    fixture.componentRef.setInput('transfers', [failedFolder]);
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('button[aria-expanded="false"]')).not.toBeNull();
    expect(normalizeWhitespace(host.textContent ?? '')).toContain('Prikaži grešku');

    const expandButton = host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    expandButton.click();
    fixture.detectChanges();

    const expandedText = normalizeWhitespace(host.textContent ?? '');
    expect(expandedText).not.toContain('Direktoriji:');
    expect(expandedText).toContain('Na odabranoj putanji već postoji datoteka s istim nazivom.');
  });

  it('sets inert attribute on aside when closed and removes it when open', () => {
    const fixture = TestBed.createComponent(TransferPanel);
    fixture.componentRef.setInput('open', false);
    fixture.componentRef.setInput('transfers', []);
    fixture.detectChanges();

    const aside = (fixture.nativeElement as HTMLElement).querySelector('aside')!;
    expect(aside.hasAttribute('inert')).toBe(true);

    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    expect(aside.hasAttribute('inert')).toBe(false);
  });
});

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
