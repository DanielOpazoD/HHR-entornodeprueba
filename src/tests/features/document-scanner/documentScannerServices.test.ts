import { describe, expect, it } from 'vitest';
import { DOCUMENT_TONE_PROFILES } from '@/features/document-scanner/services/documentFilterProfiles';
import {
  moveDocumentPage,
  removeDocumentPage,
} from '@/features/document-scanner/services/documentPageCollection';
import {
  appendJscanifyDocumentPages,
  computeSha384Integrity,
  JSCANIFY_POC_METADATA,
} from '@/features/document-scanner/services/jscanifyDocumentScannerService';

describe('document page collection', () => {
  it('reorders only the selected page and returns its new position', () => {
    const document = { pages: ['one', 'two', 'three'] };

    expect(moveDocumentPage(document, 2, 0)).toBe(0);
    expect(document.pages).toEqual(['three', 'one', 'two']);
  });

  it('keeps a valid selected index after deleting a page', () => {
    const document = { pages: ['one', 'two'] };

    expect(removeDocumentPage(document, 1)).toBe(0);
    expect(document.pages).toEqual(['one']);
  });

  it('does not allow deleting the last page', () => {
    expect(() => removeDocumentPage({ pages: ['one'] }, 0)).toThrow('al menos una página');
  });
});

describe('JScanify document scanner proof of concept', () => {
  it('pins the open-source processing runtimes', () => {
    expect(JSCANIFY_POC_METADATA).toEqual({
      jscanifyVersion: '1.4.2',
      openCvVersion: '4.7.0-release.1',
      license: 'MIT',
      delivery: 'verified-worker-cdn-poc',
    });
  });

  it('verifies SHA-384 without Web Crypto for local HTTP on mobile Safari', async () => {
    const bytes = new TextEncoder().encode('abc');
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;

    await expect(computeSha384Integrity(buffer, null)).resolves.toBe(
      'sha384-ywB1P0WjXou1oD1pmsZQBycsMqsO3tFjGotgWkP/W+2AhgcroefMI1i67KE0yCWn'
    );
  });

  it('keeps the scanner, grayscale and color profiles visibly distinct', () => {
    expect(DOCUMENT_TONE_PROFILES.scanner.paperLift).toBeGreaterThan(
      DOCUMENT_TONE_PROFILES.grayscale.paperLift
    );
    expect(DOCUMENT_TONE_PROFILES.grayscale.paperLift).toBeGreaterThan(
      DOCUMENT_TONE_PROFILES.color.paperLift
    );
    expect(DOCUMENT_TONE_PROFILES.scanner.saturation).toBeLessThan(
      DOCUMENT_TONE_PROFILES.color.saturation
    );
  });

  it('rejects additional photos before processing when the PDF already has 12 pages', async () => {
    const session = {
      pages: Array.from({ length: 12 }, () => ({ filterMode: 'scanner' })),
    } as Parameters<typeof appendJscanifyDocumentPages>[0];

    await expect(
      appendJscanifyDocumentPages(session, [
        new File(['page'], 'pagina-13.jpg', { type: 'image/jpeg' }),
      ])
    ).rejects.toThrow('máximo de 12 páginas');
    expect(session.pages).toHaveLength(12);
  });
});
