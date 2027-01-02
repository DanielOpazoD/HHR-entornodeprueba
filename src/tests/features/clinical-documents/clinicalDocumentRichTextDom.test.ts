// @vitest-environment jsdom
import {
  CLINICAL_ATTACHMENT_COMPRESSIBLE_IMAGE_MAX_BYTES,
  CLINICAL_ATTACHMENT_INLINE_IMAGE_MAX_BYTES,
} from '@/features/clinical-documents/controllers/clinicalAttachmentFilePolicy';
import { compressClinicalAttachmentImage } from '@/features/clinical-documents/controllers/clinicalAttachmentImageCompressionController';
import { removeTrailingPatternAtCaret } from '@/features/clinical-documents/controllers/clinicalDocumentEditorInsertionController';
import {
  ALLOWED_STYLE_KEYS,
  ALLOWED_TAGS,
  IMAGE_ALLOWED_STYLE_KEYS,
  preserveElementAttributes,
  sanitizeClinicalDocumentHref,
  sanitizeClinicalDocumentImageSrc,
  sanitizeElementStyle,
} from '@/features/clinical-documents/controllers/clinicalDocumentHtmlSanitizer';
import {
  applyClinicalDocumentIndentationCommand,
  normalizeNestedListStructure,
} from '@/features/clinical-documents/controllers/clinicalDocumentIndentationController';
import {
  editorMatchesMandatoryListShape,
  enforceMandatoryListShape,
} from '@/features/clinical-documents/controllers/clinicalDocumentMandatoryListShapeController';
import {
  buildPastedImageHtml,
  buildPastedStorageImageHtml,
  classifyPasteContent,
  readFileAsDataUrl,
} from '@/features/clinical-documents/controllers/clinicalDocumentPasteController';
import {
  appendClinicalDocumentPlanSubsectionText,
  appendClinicalDocumentUnifiedPlanText,
  buildClinicalDocumentPlanSectionContent,
  buildStructuredClinicalDocumentPlanSectionContent,
  buildUnifiedClinicalDocumentPlanSectionContent,
  parseClinicalDocumentPlanSectionContent,
  resolveClinicalDocumentPlanSectionLayout,
  updateClinicalDocumentPlanSubsectionContent,
} from '@/features/clinical-documents/controllers/clinicalDocumentPlanSectionController';
import {
  applyClinicalDocumentEditorCommand,
  normalizeClinicalDocumentContentForStorage,
  sanitizeClinicalDocumentHtml,
  sanitizePastedHtml,
  stripClinicalDocumentHtml,
} from '@/features/clinical-documents/controllers/clinicalDocumentRichTextController';
import type { ClinicalDocumentRichTextEditorActivationApi } from '@/features/clinical-documents/hooks/clinicalDocumentRichTextEditorTypes';
import { useClinicalDocumentRichTextEditorController } from '@/features/clinical-documents/hooks/useClinicalDocumentRichTextEditorController';
import { extractClinicalDocumentAiImportFileText } from '@/features/clinical-documents/services/clinicalDocumentAiFileTextService';
import { buildClinicalDocumentPrintHtml } from '@/features/clinical-documents/services/clinicalDocumentPrintHtmlBuilder';
import { CLINICAL_DOCUMENT_SHEET_ID } from '@/features/clinical-documents/services/clinicalDocumentPrintSupport';
import { act, renderHook } from '@testing-library/react';
import PizZip from 'pizzip';
import { createRef, type MutableRefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mountEditor = (options: {
  innerHtml?: string;
  text?: string;
  className?: string;
}): HTMLDivElement => {
  const editor = document.createElement('div');
  if (options.className) {
    editor.className = options.className;
  }
  editor.setAttribute('contenteditable', 'true');
  if (options.text !== undefined) {
    editor.textContent = options.text;
  } else if (options.innerHtml !== undefined) {
    editor.innerHTML = options.innerHtml;
  }
  document.body.appendChild(editor);
  return editor;
};

describe('clinicalAttachmentImageCompressionController', () => {
  describe('compressClinicalAttachmentImage', () => {
    it('returns not_needed when the image is already below target size', async () => {
      const file = new File([new Uint8Array(1024)], 'small.jpg', { type: 'image/jpeg' });

      await expect(compressClinicalAttachmentImage(file, { targetBytes: 2048 })).resolves.toEqual({
        status: 'not_needed',
        file,
      });
    });

    it('compresses using injected browser primitives', async () => {
      const original = new File([new Uint8Array(4096)], 'large.jpg', { type: 'image/jpeg' });
      const compressedBlob = new Blob([new Uint8Array(1024)], { type: 'image/jpeg' });
      const canvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({ drawImage: vi.fn() })),
        toBlob: vi.fn((callback: BlobCallback) => callback(compressedBlob)),
      } as unknown as HTMLCanvasElement;

      const result = await compressClinicalAttachmentImage(original, {
        targetBytes: 2048,
        createImageBitmap: vi.fn(async () => ({ width: 3000, height: 1500 }) as ImageBitmap),
        createCanvas: () => canvas,
      });

      expect(result).toMatchObject({
        status: 'compressed',
        originalSizeBytes: 4096,
        compressedSizeBytes: 1024,
      });
      if (result.status === 'compressed') {
        expect(result.file.name).toBe('large.jpg');
        expect(result.file.type).toBe('image/jpeg');
      }
    });

    it('retries with lower quality when the first compressed image is still too large', async () => {
      const original = new File([new Uint8Array(4096)], 'large.jpg', { type: 'image/jpeg' });
      const blobs = [
        new Blob([new Uint8Array(3072)], { type: 'image/jpeg' }),
        new Blob([new Uint8Array(1536)], { type: 'image/jpeg' }),
      ];
      const toBlob = vi.fn((callback: BlobCallback) => callback(blobs.shift() ?? null));
      const canvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({ drawImage: vi.fn() })),
        toBlob,
      } as unknown as HTMLCanvasElement;

      const result = await compressClinicalAttachmentImage(original, {
        targetBytes: 2048,
        quality: 0.86,
        createImageBitmap: vi.fn(async () => ({ width: 3000, height: 1500 }) as ImageBitmap),
        createCanvas: () => canvas,
      });

      expect(toBlob).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({
        status: 'compressed',
        compressedSizeBytes: 1536,
        quality: 0.74,
      });
    });

    it('falls back to jpeg output when a large png does not compress enough', async () => {
      const original = new File([new Uint8Array(4096)], 'large.png', { type: 'image/png' });
      const oversizedPng = new Blob([new Uint8Array(3072)], { type: 'image/png' });
      const compressedJpeg = new Blob([new Uint8Array(1536)], { type: 'image/jpeg' });
      const toBlob = vi.fn((callback: BlobCallback, contentType?: string) => {
        callback(contentType === 'image/jpeg' ? compressedJpeg : oversizedPng);
      });
      const canvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({ drawImage: vi.fn() })),
        toBlob,
      } as unknown as HTMLCanvasElement;

      const result = await compressClinicalAttachmentImage(original, {
        targetBytes: 2048,
        quality: 0.82,
        createImageBitmap: vi.fn(async () => ({ width: 3000, height: 1500 }) as ImageBitmap),
        createCanvas: () => canvas,
      });

      expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png', 0.82);
      expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.82);
      expect(result).toMatchObject({
        status: 'compressed',
        compressedSizeBytes: 1536,
      });
      if (result.status === 'compressed') {
        expect(result.file.name).toBe('large.jpg');
        expect(result.file.type).toBe('image/jpeg');
      }
    });

    it('returns a failed result when the browser cannot decode the image', async () => {
      const original = new File([new Uint8Array(4096)], 'large.jpg', { type: 'image/jpeg' });

      await expect(
        compressClinicalAttachmentImage(original, {
          targetBytes: 2048,
          createImageBitmap: vi.fn(async () => {
            throw new Error('decode failed');
          }),
        })
      ).resolves.toMatchObject({
        status: 'failed',
        reason: 'No se pudo leer la imagen para comprimirla.',
      });
    });
  });
});

describe('clinicalDocumentAiFileTextService', () => {
  const buildDocxFile = (documentXml: string): File => {
    const zip = new PizZip();
    zip.file(
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'
    );
    zip.file('word/document.xml', documentXml);
    const content = zip.generate({ type: 'uint8array' });
    return new File([content], 'informe-traslado.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  };

  it('extracts DOCX text in the browser without relying on mammoth DOMParser behavior', async () => {
    const file = buildDocxFile(`
      <?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>Informe de traslado por neumonia.</w:t></w:r></w:p>
          <w:p><w:r><w:t>Continuar manejo antibiotico en centro receptor.</w:t></w:r></w:p>
          <w:p><w:r><w:t>Antecedentes: HTA, DM2, EPOC, ERC, FA anticoagulada, alergia a penicilina.</w:t></w:r></w:p>
        </w:body>
      </w:document>
    `);

    const result = await extractClinicalDocumentAiImportFileText(file);

    expect(result.status).toBe('success');
    expect(result.data).toContain('Informe de traslado por neumonia.');
    expect(result.data).toContain('Continuar manejo antibiotico en centro receptor.');
  });
});

describe('clinicalDocumentEditorInsertionController', () => {
  const SLASH_LAB = /\/lab\s*$/;

  const placeCaretAtEnd = (editor: HTMLDivElement): void => {
    const textNode = editor.firstChild as Text;
    const selection = window.getSelection();
    if (!selection) throw new Error('no selection');
    const range = document.createRange();
    range.setStart(textNode, (textNode.textContent ?? '').length);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('removeTrailingPatternAtCaret', () => {
    it('removes the trailing match and keeps the caret at the removal point', () => {
      const editor = mountEditor({ text: 'Nota /lab ' });
      placeCaretAtEnd(editor);

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(true);
      expect(editor.textContent).toBe('Nota ');

      const range = window.getSelection()!.getRangeAt(0);
      expect(range.collapsed).toBe(true);
      expect(range.startOffset).toBe('Nota '.length);
      expect(editor.contains(range.startContainer)).toBe(true);
    });

    it('returns false (no mutation) when the caret text does not end with the pattern', () => {
      const editor = mountEditor({ text: 'Nota sin comando' });
      placeCaretAtEnd(editor);

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(false);
      expect(editor.textContent).toBe('Nota sin comando');
    });

    it('returns false when there is no active selection', () => {
      const editor = mountEditor({ text: 'x /lab ' });
      window.getSelection()?.removeAllRanges();

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(false);
      expect(editor.textContent).toBe('x /lab ');
    });

    it('removes the pattern even when it spans multiple text nodes', () => {
      const editor = mountEditor({});
      editor.appendChild(document.createTextNode('Nota /la'));
      editor.appendChild(document.createTextNode('b '));

      const lastNode = editor.lastChild as Text;
      const selection = window.getSelection()!;
      const range = document.createRange();
      range.setStart(lastNode, (lastNode.textContent ?? '').length);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(true);
      expect(editor.textContent).toBe('Nota ');
    });

    it('does not splice the pattern across a block boundary', () => {
      const editor = mountEditor({ innerHtml: '<div>Nota /la</div><div>b </div>' });

      const secondBlockText = editor.children[1].firstChild as Text;
      const selection = window.getSelection()!;
      const range = document.createRange();
      range.setStart(secondBlockText, (secondBlockText.textContent ?? '').length);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(false);
      expect(editor.textContent).toContain('/la');
    });

    it('returns false when the selection is not collapsed', () => {
      const editor = mountEditor({ text: 'Nota /lab ' });
      const textNode = editor.firstChild as Text;
      const selection = window.getSelection()!;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, (textNode.textContent ?? '').length);
      selection.removeAllRanges();
      selection.addRange(range);

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(false);
      expect(editor.textContent).toBe('Nota /lab ');
    });
  });
});

describe('clinicalDocumentHtmlSanitizer', () => {
  describe('ALLOWED_TAGS', () => {
    it('includes formatting tags', () => {
      expect(ALLOWED_TAGS.has('B')).toBe(true);
      expect(ALLOWED_TAGS.has('I')).toBe(true);
      expect(ALLOWED_TAGS.has('U')).toBe(true);
    });

    it('includes structural tags', () => {
      expect(ALLOWED_TAGS.has('P')).toBe(true);
      expect(ALLOWED_TAGS.has('DIV')).toBe(true);
      expect(ALLOWED_TAGS.has('BR')).toBe(true);
    });

    it('includes table tags', () => {
      expect(ALLOWED_TAGS.has('TABLE')).toBe(true);
      expect(ALLOWED_TAGS.has('TR')).toBe(true);
      expect(ALLOWED_TAGS.has('TD')).toBe(true);
      expect(ALLOWED_TAGS.has('TH')).toBe(true);
    });

    it('includes IMG', () => {
      expect(ALLOWED_TAGS.has('IMG')).toBe(true);
    });

    it('excludes script and iframe', () => {
      expect(ALLOWED_TAGS.has('SCRIPT')).toBe(false);
      expect(ALLOWED_TAGS.has('IFRAME')).toBe(false);
    });
  });

  describe('IMAGE_ALLOWED_STYLE_KEYS', () => {
    it('includes all base style keys', () => {
      for (const key of ALLOWED_STYLE_KEYS) {
        expect(IMAGE_ALLOWED_STYLE_KEYS.has(key)).toBe(true);
      }
    });

    it('includes sizing and alignment styles', () => {
      expect(IMAGE_ALLOWED_STYLE_KEYS.has('width')).toBe(true);
      expect(IMAGE_ALLOWED_STYLE_KEYS.has('height')).toBe(true);
      expect(IMAGE_ALLOWED_STYLE_KEYS.has('max-width')).toBe(true);
      expect(IMAGE_ALLOWED_STYLE_KEYS.has('display')).toBe(true);
      expect(IMAGE_ALLOWED_STYLE_KEYS.has('margin-left')).toBe(true);
      expect(IMAGE_ALLOWED_STYLE_KEYS.has('margin-right')).toBe(true);
    });

    it('excludes dangerous properties', () => {
      expect(IMAGE_ALLOWED_STYLE_KEYS.has('position')).toBe(false);
      expect(IMAGE_ALLOWED_STYLE_KEYS.has('z-index')).toBe(false);
    });
  });

  describe('sanitizeElementStyle', () => {
    const createElement = (style: string): HTMLElement => {
      const el = document.createElement('div');
      el.setAttribute('style', style);
      return el;
    };

    it('preserves allowed styles for regular elements', () => {
      const el = createElement('color: red; font-size: 14px; background-color: blue');
      const result = sanitizeElementStyle(el);
      expect(result).toContain('color: red');
      expect(result).toContain('background-color: blue');
      expect(result).not.toContain('font-size');
    });

    it('preserves width/height for IMG elements', () => {
      const el = createElement('width: 300px; height: auto; font-family: Arial');
      const result = sanitizeElementStyle(el, 'IMG');
      expect(result).toContain('width: 300px');
      expect(result).toContain('height: auto');
      expect(result).not.toContain('font-family');
    });

    it('strips width/height for non-IMG elements', () => {
      const el = createElement('width: 300px; color: red');
      const result = sanitizeElementStyle(el, 'DIV');
      expect(result).not.toContain('width');
      expect(result).toContain('color: red');
    });

    it('returns empty string for elements without style', () => {
      const el = document.createElement('div');
      expect(sanitizeElementStyle(el)).toBe('');
    });
  });

  describe('preserveElementAttributes', () => {
    it('copies src and alt for IMG elements', () => {
      const source = document.createElement('img');
      source.setAttribute('src', 'data:image/png;base64,abc');
      source.setAttribute('alt', 'test');
      const clone = document.createElement('img');

      preserveElementAttributes(source, clone, 'IMG');

      expect(clone.getAttribute('src')).toBe('data:image/png;base64,abc');
      expect(clone.getAttribute('alt')).toBe('test');
    });

    it('copies colspan and rowspan for TD elements', () => {
      const source = document.createElement('td');
      source.setAttribute('colspan', '2');
      source.setAttribute('rowspan', '3');
      const clone = document.createElement('td');

      preserveElementAttributes(source, clone, 'TD');

      expect(clone.getAttribute('colspan')).toBe('2');
      expect(clone.getAttribute('rowspan')).toBe('3');
    });

    it('does nothing for other element types', () => {
      const source = document.createElement('div');
      source.setAttribute('data-custom', 'value');
      const clone = document.createElement('div');

      preserveElementAttributes(source, clone, 'DIV');

      expect(clone.getAttribute('data-custom')).toBeNull();
    });

    it('strips dangerous URI schemes from links and images and enforces rel on _blank links', () => {
      expect(sanitizeClinicalDocumentHref('javascript:alert(1)')).toBeNull();
      expect(sanitizeClinicalDocumentHref('  JaVaScRiPt:\talert(1)')).toBeNull();
      expect(sanitizeClinicalDocumentHref('data:text/html,<script>alert(1)</script>')).toBeNull();
      expect(sanitizeClinicalDocumentHref('https://hospitalhangaroa.cl/guia')).toBe(
        'https://hospitalhangaroa.cl/guia'
      );
      expect(sanitizeClinicalDocumentImageSrc('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
      expect(sanitizeClinicalDocumentImageSrc('javascript:alert(1)')).toBeNull();
      expect(sanitizeClinicalDocumentImageSrc('data:image/png;base64,abc')).toBe(
        'data:image/png;base64,abc'
      );

      const xssLink = document.createElement('a');
      xssLink.setAttribute('href', 'javascript:alert(1)');
      xssLink.setAttribute('target', '_blank');
      const xssClone = document.createElement('a');
      preserveElementAttributes(xssLink, xssClone, 'A');
      expect(xssClone.getAttribute('href')).toBeNull();
      expect(xssClone.getAttribute('target')).toBeNull();

      const safeLink = document.createElement('a');
      safeLink.setAttribute('href', 'https://hospitalhangaroa.cl');
      safeLink.setAttribute('target', '_blank');
      const safeClone = document.createElement('a');
      preserveElementAttributes(safeLink, safeClone, 'A');
      expect(safeClone.getAttribute('href')).toBe('https://hospitalhangaroa.cl');
      expect(safeClone.getAttribute('rel')).toBe('noopener noreferrer');
    });

    it('drops script and style subtrees completely instead of unwrapping text into clinical prose', () => {
      const raw =
        '<p>Paciente estable</p><style>body{display:none}</style><script>alert(1)</script><a href="javascript:evil()">Enlace</a>';
      const sanitized = sanitizeClinicalDocumentHtml(raw);
      expect(sanitized).toContain('Paciente estable');
      expect(sanitized).not.toContain('display:none');
      expect(sanitized).not.toContain('alert(1)');
      expect(sanitized).not.toContain('javascript:');

      const pasted = sanitizePastedHtml(raw);
      expect(pasted).not.toContain('display:none');
      expect(pasted).not.toContain('alert(1)');
      expect(pasted).not.toContain('javascript:');
    });
  });
});

describe('clinicalDocumentIndentationController', () => {
  const mountRichTextEditor = (innerHtml: string): HTMLDivElement =>
    mountEditor({ innerHtml, className: 'clinical-document-rich-text-editor' });

  const placeCaretIn = (block: Element): void => {
    const selection = window.getSelection();
    if (!selection) throw new Error('no selection');
    const range = document.createRange();
    range.selectNodeContents(block);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('applyClinicalDocumentIndentationCommand', () => {
    it('applies an incremental left margin to the caret block on indent', () => {
      const editor = mountRichTextEditor('<div>Linea uno</div><div>Linea dos</div>');
      const second = editor.children[1];
      placeCaretIn(second);

      expect(applyClinicalDocumentIndentationCommand('indent')).toBe(true);
      expect((second as HTMLElement).style.marginLeft).toBe('24px');

      placeCaretIn(second);
      applyClinicalDocumentIndentationCommand('indent');
      expect((second as HTMLElement).style.marginLeft).toBe('48px');
    });

    it('decreases the margin on outdent and removes the style at zero', () => {
      const editor = mountRichTextEditor('<div style="margin-left: 48px;">Indentada</div>');
      const block = editor.children[0] as HTMLElement;
      placeCaretIn(block);

      expect(applyClinicalDocumentIndentationCommand('outdent')).toBe(true);
      expect(block.style.marginLeft).toBe('24px');

      placeCaretIn(block);
      applyClinicalDocumentIndentationCommand('outdent');
      expect(block.style.marginLeft).toBe('');
      expect(block.getAttribute('style')).toBeNull();
    });

    it('never produces a negative margin on outdent of a non-indented block', () => {
      const editor = mountRichTextEditor('<div>Sin sangria</div>');
      const block = editor.children[0] as HTMLElement;
      placeCaretIn(block);

      applyClinicalDocumentIndentationCommand('outdent');
      expect(block.style.marginLeft).toBe('');
      expect(block.getAttribute('style')).toBeNull();
    });

    it('indents every block intersecting a multi-block selection', () => {
      const editor = mountRichTextEditor('<div>Uno</div><div>Dos</div><div>Tres</div>');
      const selection = window.getSelection();
      if (!selection) throw new Error('no selection');
      const range = document.createRange();
      range.setStart(editor.children[0], 0);
      range.setEnd(editor.children[1], (editor.children[1] as HTMLElement).childNodes.length);
      selection.removeAllRanges();
      selection.addRange(range);

      expect(applyClinicalDocumentIndentationCommand('indent')).toBe(true);
      expect((editor.children[0] as HTMLElement).style.marginLeft).toBe('24px');
      expect((editor.children[1] as HTMLElement).style.marginLeft).toBe('24px');
      expect((editor.children[2] as HTMLElement).style.marginLeft).toBe('');
    });
  });

  describe('normalizeNestedListStructure', () => {
    it('relocates a list nested directly in a list into the preceding <li>', () => {
      const editor = mountRichTextEditor('<ol><li>uno</li><ol><li>dos</li></ol><li>tres</li></ol>');

      normalizeNestedListStructure(editor);

      expect(editor.innerHTML).toBe('<ol><li>uno<ol><li>dos</li></ol></li><li>tres</li></ol>');
    });

    it('wraps the orphan sublist in a new <li> when there is no preceding item', () => {
      const editor = mountRichTextEditor('<ul><ul><li>solo</li></ul></ul>');

      normalizeNestedListStructure(editor);

      expect(editor.innerHTML).toBe('<ul><li><ul><li>solo</li></ul></li></ul>');
    });

    it('repairs multiple levels of invalid nesting', () => {
      const editor = mountRichTextEditor(
        '<ol><li>a</li><ol><li>b</li><ol><li>c</li></ol></ol></ol>'
      );

      normalizeNestedListStructure(editor);

      expect(editor.innerHTML).toBe('<ol><li>a<ol><li>b<ol><li>c</li></ol></li></ol></li></ol>');
    });

    it('leaves already-valid nesting untouched', () => {
      const valid = '<ol><li>a<ol><li>b</li></ol></li><li>c</li></ol>';
      const editor = mountRichTextEditor(valid);

      normalizeNestedListStructure(editor);

      expect(editor.innerHTML).toBe(valid);
    });

    it('relocates by moving nodes (preserving identity), not by rebuilding markup', () => {
      const editor = mountRichTextEditor('<ol><li>uno</li><ol><li>dos</li></ol></ol>');
      const dosText = editor.querySelectorAll('li')[1].firstChild as Text;

      normalizeNestedListStructure(editor);

      expect(editor.contains(dosText)).toBe(true);
      expect(dosText.textContent).toBe('dos');
      const outerItem = editor.querySelector('li');
      expect(outerItem?.textContent).toContain('uno');
      expect(outerItem?.textContent).toContain('dos');
    });
  });
});

describe('clinicalDocumentMandatoryListShapeController', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('editorMatchesMandatoryListShape', () => {
    it('returns true when the editor wraps content in the required list with at least one li', () => {
      const editor = mountEditor({ innerHtml: '<ol><li>uno</li><li>dos</li></ol>' });
      expect(editorMatchesMandatoryListShape(editor, 'ol')).toBe(true);
    });

    it('returns false when the wrapper tag does not match', () => {
      const editor = mountEditor({ innerHtml: '<ul><li>uno</li></ul>' });
      expect(editorMatchesMandatoryListShape(editor, 'ol')).toBe(false);
    });

    it('returns false when the editor contains no list at all', () => {
      const editor = mountEditor({ innerHtml: '<div>texto plano</div>' });
      expect(editorMatchesMandatoryListShape(editor, 'ul')).toBe(false);
    });

    it('returns false when extra siblings exist after the list', () => {
      const editor = mountEditor({ innerHtml: '<ul><li>x</li></ul><div>basura</div>' });
      expect(editorMatchesMandatoryListShape(editor, 'ul')).toBe(false);
    });

    it('returns false when the list exists but has no list items', () => {
      const editor = mountEditor({ innerHtml: '<ol></ol>' });
      expect(editorMatchesMandatoryListShape(editor, 'ol')).toBe(false);
    });
  });

  describe('enforceMandatoryListShape', () => {
    it('is a no-op when the editor already complies', () => {
      const editor = mountEditor({ innerHtml: '<ol><li>uno</li></ol>' });
      const mutated = enforceMandatoryListShape(editor, 'ol');
      expect(mutated).toBe(false);
      expect(editor.innerHTML).toBe('<ol><li>uno</li></ol>');
    });

    it('rebuilds the list wrapper when the user has destroyed it (plain text remains)', () => {
      const editor = mountEditor({ innerHtml: '<div>uno</div><div>dos</div>' });
      const mutated = enforceMandatoryListShape(editor, 'ul');
      expect(mutated).toBe(true);
      expect(editor.innerHTML).toBe('<ul><li>uno</li><li>dos</li></ul>');
    });

    it('restores an empty list scaffold when the editor is left blank', () => {
      const editor = mountEditor({ innerHtml: '' });
      const mutated = enforceMandatoryListShape(editor, 'ol');
      expect(mutated).toBe(true);
      expect(editor.innerHTML).toBe('<ol><li><br></li></ol>');
    });

    it('escapes HTML special characters when rebuilding from text', () => {
      const editor = mountEditor({ innerHtml: '<div>1 &lt; 2 &amp; 3</div>' });
      enforceMandatoryListShape(editor, 'ol');
      expect(editor.innerHTML).toContain('1 &lt; 2 &amp; 3');
      expect(editor.innerHTML).not.toContain('<script>');
    });

    it('replaces a wrong wrapper tag with the required one', () => {
      const editor = mountEditor({ innerHtml: '<ul><li>x</li></ul>' });
      const mutated = enforceMandatoryListShape(editor, 'ol');
      expect(mutated).toBe(true);
      expect(editor.innerHTML).toBe('<ol><li>x</li></ol>');
    });

    it('preserves inline formatting (bold/italic/colour) when repairing a stray sibling', () => {
      const editor = mountEditor({
        innerHtml:
          '<ol><li><b>Diagnostico uno</b></li><li>Diagnostico <span style="color: rgb(220, 38, 38)">dos</span></li></ol><div><br></div>',
      });
      const mutated = enforceMandatoryListShape(editor, 'ol');
      expect(mutated).toBe(true);
      expect(editor.innerHTML).toBe(
        '<ol><li><b>Diagnostico uno</b></li><li>Diagnostico <span style="color: rgb(220, 38, 38)">dos</span></li></ol>'
      );
    });

    it('preserves inline formatting when the wrapper itself was destroyed', () => {
      const editor = mountEditor({ innerHtml: '<div><b>uno</b></div><div><i>dos</i></div>' });
      enforceMandatoryListShape(editor, 'ul');
      expect(editor.innerHTML).toBe('<ul><li><b>uno</b></li><li><i>dos</i></li></ul>');
    });

    it('strips unsafe markup (event handlers, disallowed tags) while repairing the list', () => {
      const editor = mountEditor({
        innerHtml:
          '<ol><li><b onclick="alert(1)">Dx</b><script>alert(1)</script></li></ol><div>stray</div>',
      });
      enforceMandatoryListShape(editor, 'ol');

      expect(editor.innerHTML).not.toContain('onclick');
      expect(editor.innerHTML).not.toContain('<script');
      expect(editor.innerHTML).toContain('<b>Dx</b>');
    });
  });
});

describe('clinicalDocumentPasteController', () => {
  const buildMockDataTransfer = ({
    files = [] as File[],
    htmlData = '',
    textData = '',
  } = {}): DataTransfer =>
    ({
      files,
      getData: (type: string) => {
        if (type === 'text/html') return htmlData;
        if (type === 'text/plain') return textData;
        return '';
      },
    }) as unknown as DataTransfer;

  describe('classifyPasteContent', () => {
    it('returns image-file when an image file is present', () => {
      const file = new File(['blob'], 'shot.png', { type: 'image/png' });
      const dt = buildMockDataTransfer({ files: [file] });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('image-file');
      if (result.kind === 'image-file') {
        expect(result.file).toBe(file);
      }
    });

    it('prioritises image files over HTML content', () => {
      const file = new File(['blob'], 'photo.jpg', { type: 'image/jpeg' });
      const dt = buildMockDataTransfer({
        files: [file],
        htmlData: '<b>bold</b>',
        textData: 'bold',
      });

      expect(classifyPasteContent(dt).kind).toBe('image-file');
    });

    it('marks images above the inline limit for Storage upload', () => {
      const oversizedPayload = new Uint8Array(CLINICAL_ATTACHMENT_INLINE_IMAGE_MAX_BYTES + 1);
      const file = new File([oversizedPayload], 'large.png', { type: 'image/png' });
      const dt = buildMockDataTransfer({
        files: [file],
        htmlData: '<b>fallback</b>',
        textData: 'fallback',
      });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('image-file');
      if (result.kind === 'image-file') {
        expect(result.file).toBe(file);
        expect(result.requiresStorage).toBe(true);
        expect(result.requiresCompression).toBe(false);
      }
    });

    it('rejects images beyond the compressible browser limit', () => {
      const file = new File(
        [new Uint8Array(CLINICAL_ATTACHMENT_COMPRESSIBLE_IMAGE_MAX_BYTES + 1)],
        'huge.png',
        { type: 'image/png' }
      );
      const dt = buildMockDataTransfer({ files: [file] });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('image-too-large');
      if (result.kind === 'image-too-large') {
        expect(result.file).toBe(file);
        expect(result.message).toContain('supera el limite seguro');
      }
    });

    it('returns html with sanitised content when HTML is present', () => {
      const dt = buildMockDataTransfer({
        htmlData: '<b style="color:red">bold</b>',
        textData: 'bold',
      });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('html');
      if (result.kind === 'html') {
        expect(result.sanitizedHtml).toContain('<b');
        expect(result.sanitizedHtml).not.toContain('color:red');
      }
    });

    it('strips background-color highlights coming from external sources but keeps text color', () => {
      const dt = buildMockDataTransfer({
        htmlData: '<span style="color: red; background-color: yellow">Texto resaltado</span>',
        textData: 'Texto resaltado',
      });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('html');
      if (result.kind === 'html') {
        expect(result.sanitizedHtml).toContain('Texto resaltado');
        expect(result.sanitizedHtml).toContain('color: red');
        expect(result.sanitizedHtml).not.toContain('background-color');
        expect(result.sanitizedHtml).not.toContain('yellow');
      }
    });

    it('strips Word and Outlook clipboard wrappers before sanitising HTML', () => {
      const dt = buildMockDataTransfer({
        htmlData:
          '<!--StartFragment--><p class="MsoNormal">Informe<o:p></o:p></p><!--EndFragment-->',
        textData: 'Informe',
      });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('html');
      if (result.kind === 'html') {
        expect(result.sanitizedHtml).toContain('Informe');
        expect(result.sanitizedHtml).not.toContain('StartFragment');
        expect(result.sanitizedHtml).not.toContain('MsoNormal');
        expect(result.sanitizedHtml).not.toContain('o:p');
      }
    });

    it('returns plain-text when only text is available', () => {
      const dt = buildMockDataTransfer({ textData: 'hello world' });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('plain-text');
      if (result.kind === 'plain-text') {
        expect(result.text).toBe('hello world');
      }
    });

    it('normalises pasted plain text from PDF or email soft wraps', () => {
      const dt = buildMockDataTransfer({
        textData:
          'Hallazgos radiológicos\ndescritos en detalle.\n\nCONCLUSIÓN:\nSin derrame pleural.',
      });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('plain-text');
      if (result.kind === 'plain-text') {
        expect(result.text).toBe(
          'Hallazgos radiológicos descritos en detalle.\n\nCONCLUSIÓN:\nSin derrame pleural.'
        );
      }
    });

    it('collapses noisy blank lines from Syslab or MMRAD plain text pastes', () => {
      const dt = buildMockDataTransfer({
        textData: 'Cultivo corriente\n\n\nBacilos Gram (-)\n\n\nResistente',
      });

      const result = classifyPasteContent(dt);

      expect(result.kind).toBe('plain-text');
      if (result.kind === 'plain-text') {
        expect(result.text).toBe('Cultivo corriente\n\nBacilos Gram (-)\n\nResistente');
      }
    });

    it('returns empty when nothing useful is in the clipboard', () => {
      const dt = buildMockDataTransfer();
      expect(classifyPasteContent(dt).kind).toBe('empty');
    });

    it('ignores non-image files', () => {
      const pdf = new File(['data'], 'doc.pdf', { type: 'application/pdf' });
      const dt = buildMockDataTransfer({
        files: [pdf],
        textData: 'fallback',
      });

      expect(classifyPasteContent(dt).kind).toBe('plain-text');
    });
  });

  describe('buildPastedImageHtml', () => {
    it('builds an img tag with the data URL', () => {
      const dataUrl = 'data:image/png;base64,AAAA';
      const html = buildPastedImageHtml(dataUrl);

      expect(html).toContain('src="data:image/png;base64,AAAA"');
      expect(html).toContain('alt="Imagen pegada"');
      expect(html).toContain('max-width:100%');
    });
  });

  describe('buildPastedStorageImageHtml', () => {
    it('builds a Storage-backed image tag with attachment metadata', () => {
      const html = buildPastedStorageImageHtml({
        attachmentId: 'att_1',
        imageUrl: 'https://storage.test/image.jpg?token=abc&alt=media',
        storagePath: 'clinical-attachments/hhr/rut/episode/att_1/image.jpg',
      });

      expect(html).toContain('src="https://storage.test/image.jpg?token=abc&amp;alt=media"');
      expect(html).toContain('data-clinical-attachment-id="att_1"');
      expect(html).toContain(
        'data-clinical-document-storage-path="clinical-attachments/hhr/rut/episode/att_1/image.jpg"'
      );
      expect(html).toContain('alt="Imagen adjunta"');
    });
  });

  describe('readFileAsDataUrl', () => {
    it('resolves with a data URL string', async () => {
      const blob = new Blob(['hello'], { type: 'text/plain' });
      const file = new File([blob], 'test.txt', { type: 'text/plain' });

      const result = await readFileAsDataUrl(file);

      expect(result).toMatch(/^data:text\/plain;base64,/);
    });
  });
});

describe('clinicalDocumentPlanSectionController', () => {
  it('builds and parses the three plan subsections', () => {
    const content = buildClinicalDocumentPlanSectionContent({
      generales: 'Reposo relativo',
      farmacologicas: 'Paracetamol 1 g cada 8 horas',
      control_clinico: 'Control en 7 dias',
    });

    const parsed = parseClinicalDocumentPlanSectionContent(content);

    expect(parsed.generales).toContain('Reposo relativo');
    expect(parsed.farmacologicas).toContain('Paracetamol');
    expect(parsed.control_clinico).toContain('Control en 7 dias');
  });

  it('preserves legacy free text before recognized plan headings as general indications', () => {
    const parsed = parseClinicalDocumentPlanSectionContent(
      [
        '<div>Reposo relativo previo</div>',
        '<div><strong>Indicaciones farmacológicas</strong></div>',
        '<div>Paracetamol según dolor</div>',
        '<div><strong>Control clínico</strong></div>',
        '<div>Control en policlínico</div>',
      ].join('')
    );

    expect(parsed.generales).toBe('<div>Reposo relativo previo</div>');
    expect(parsed.farmacologicas).toBe('<div>Paracetamol según dolor</div>');
    expect(parsed.control_clinico).toBe('<div>Control en policlínico</div>');
  });

  it('updates and appends only the targeted subsection', () => {
    const updated = updateClinicalDocumentPlanSubsectionContent('', 'farmacologicas', 'Ibuprofeno');
    const appended = appendClinicalDocumentPlanSubsectionText(
      updated,
      'generales',
      'Reposo Absoluto'
    );
    const parsed = parseClinicalDocumentPlanSectionContent(appended);

    expect(parsed.generales).toContain('Reposo Absoluto');
    expect(parsed.farmacologicas).toContain('Ibuprofeno');
    expect(parsed.control_clinico).toBe('');
  });

  it('appends consecutive indication phrases as dash-prefixed lines without blank spacers', () => {
    const once = appendClinicalDocumentPlanSubsectionText('', 'generales', 'Reposo Absoluto');
    const twice = appendClinicalDocumentPlanSubsectionText(once, 'generales', 'Reposo Relativo');
    const parsed = parseClinicalDocumentPlanSectionContent(twice);

    expect(parsed.generales).toBe('<div>- Reposo Absoluto</div><div>- Reposo Relativo</div>');
  });

  it('appends multiline indications to unified plan content as dash-prefixed lines', () => {
    const appended = appendClinicalDocumentUnifiedPlanText(
      '<div>-</div>',
      'Reposo relativo\nControl en policlínico'
    );

    expect(appended).toBe('<div>- Reposo relativo</div><div>- Control en policlínico</div>');
    expect(appended).not.toContain('Indicaciones farmacológicas');
    expect(resolveClinicalDocumentPlanSectionLayout({ content: appended, layout: 'unified' })).toBe(
      'unified'
    );
  });

  it.each([
    '-',
    '<div>-<br></div>',
    '<div>-</div><div><br></div>',
    '<p>-</p>',
    '<ul><li><br></li></ul>',
    '<ul><li></li></ul>',
  ])(
    'replaces an empty dash placeholder before inserting into an empty unified plan: %s',
    placeholderContent => {
      const appended = appendClinicalDocumentUnifiedPlanText(placeholderContent, 'Reposo relativo');

      expect(appended).toBe('<div>- Reposo relativo</div>');
    }
  );

  it('does not duplicate dash prefixes when inserted indications already include them', () => {
    const appended = appendClinicalDocumentUnifiedPlanText('', '- Reposo relativo\n- Control SOS');

    expect(appended).toBe('<div>- Reposo relativo</div><div>- Control SOS</div>');
  });

  it('escapes plain-text indications before appending them to plan content', () => {
    const appended = appendClinicalDocumentUnifiedPlanText(
      '',
      '<img src=x onerror=alert(1)> & control'
    );

    expect(appended).toBe('<div>- &lt;img src=x onerror=alert(1)&gt; &amp; control</div>');
  });

  it('can simplify the structured plan into a unified free-text section', () => {
    const structured = buildClinicalDocumentPlanSectionContent({
      generales: '<div>Reposo relativo</div>',
      farmacologicas: '<div>Paracetamol</div>',
      control_clinico: '<div>Control en 7 días</div>',
    });

    const unified = buildUnifiedClinicalDocumentPlanSectionContent(structured);

    expect(unified).not.toContain('Indicaciones generales');
    expect(unified).toContain('Reposo relativo');
    expect(unified).toContain('Paracetamol');
    expect(unified).toContain('Control en 7 días');
    expect(resolveClinicalDocumentPlanSectionLayout({ content: unified, layout: undefined })).toBe(
      'unified'
    );
  });

  it('can rebuild a unified plan section into the structured template', () => {
    const rebuilt = buildStructuredClinicalDocumentPlanSectionContent(
      '<div>Reposo relativo, analgesia y control en 7 días</div>'
    );

    expect(rebuilt).toContain('Indicaciones generales');
    expect(rebuilt).toContain('Indicaciones farmacológicas');
    expect(rebuilt).toContain('Control clínico');

    const parsed = parseClinicalDocumentPlanSectionContent(rebuilt);
    expect(parsed.generales).toContain('Reposo relativo');
    expect(parsed.farmacologicas).toBe('');
    expect(parsed.control_clinico).toBe('');
  });

  it('defaults an empty plan section to the simplified (unified) layout', () => {
    expect(resolveClinicalDocumentPlanSectionLayout({ content: '', layout: undefined })).toBe(
      'unified'
    );
  });

  it('preserves the structured layout when content already has recognized headings', () => {
    const structured = buildClinicalDocumentPlanSectionContent({
      generales: '<div>Reposo</div>',
      farmacologicas: '',
      control_clinico: '',
    });
    expect(
      resolveClinicalDocumentPlanSectionLayout({ content: structured, layout: undefined })
    ).toBe('structured');
  });

  it('honors an explicit layout override even when content is empty', () => {
    expect(resolveClinicalDocumentPlanSectionLayout({ content: '', layout: 'structured' })).toBe(
      'structured'
    );
  });
});

describe('clinicalDocumentPrintHtmlBuilder', () => {
  describe('buildClinicalDocumentPrintHtml', () => {
    beforeEach(() => {
      const sheet = document.createElement('section');
      sheet.id = CLINICAL_DOCUMENT_SHEET_ID;
      sheet.innerHTML =
        '<div class="clinical-document-section-block">' +
        '<h3 class="clinical-document-section-title">Diagnósticos</h3>' +
        '<div class="clinical-document-rich-text-editor"><p>Contenido clínico</p></div>' +
        '</div>';
      document.body.appendChild(sheet);
    });

    afterEach(() => {
      document.body.innerHTML = '';
      vi.restoreAllMocks();
    });

    const fontFamilyDeclaration = (html: string): string =>
      html.match(/font-family:([^;]*);/)?.[1] ?? '';

    it('keeps the font-family stack valid CSS — preserves quotes, never HTML-escapes it', async () => {
      const html = await buildClinicalDocumentPrintHtml({
        bodyFontFamily: "Inter, 'Segoe UI', sans-serif",
      });

      expect(html).not.toBeNull();
      const fontFamily = fontFamilyDeclaration(html!);
      expect(fontFamily).toBe("Inter, 'Segoe UI', sans-serif");
      expect(fontFamily).not.toContain('&#39;');
      expect(fontFamily).not.toContain('&quot;');
    });

    it('neutralizes a <style>/declaration breakout attempt in bodyFontFamily', async () => {
      const html = await buildClinicalDocumentPrintHtml({
        bodyFontFamily: 'Arial;}</style><script>alert(1)</script>',
      });

      expect(html).not.toBeNull();
      expect(html).not.toContain('</style><script>');
      expect(fontFamilyDeclaration(html!)).not.toMatch(/[<>{}]/);
    });

    it('HTML-escapes the page title (a genuine HTML context)', async () => {
      const html = await buildClinicalDocumentPrintHtml({ pageTitle: 'A & B "C"' });

      expect(html).toContain('<title>A &amp; B &quot;C&quot;</title>');
    });
  });
});

describe('clinicalDocumentRichTextController', () => {
  const MALICIOUS_HTML_PAYLOADS = [
    '<script>alert(1)</script>',
    '<img src="x" onerror="alert(1)">',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
    '<object data="javascript:alert(1)"></object>',
    '<svg><script>alert(1)</script><circle /></svg>',
    '<span onclick="alert(1)">Texto</span>',
    '<span style="color: red; position: fixed; background-image: url(javascript:alert(1)); background-color: yellow;">Marcado</span>',
  ] as const;

  const MALICIOUS_WRAPPERS = [
    (payload: string) => payload,
    (payload: string) => `<div>${payload}</div>`,
    (payload: string) => `<p>${payload}</p>`,
    (payload: string) => `<blockquote>${payload}</blockquote>`,
    (payload: string) => `<ul><li>${payload}</li></ul>`,
  ] as const;

  it('converts plain text to safe rich text markup', () => {
    expect(normalizeClinicalDocumentContentForStorage('Linea 1\nLinea 2')).toBe(
      'Linea 1<br>Linea 2'
    );
  });

  it('avoids double-encoding html entities coming from contenteditable innerHTML', () => {
    expect(
      normalizeClinicalDocumentContentForStorage('Paciente con &lt; 24h y &gt; 3 episodios')
    ).toBe('Paciente con &lt; 24h y &gt; 3 episodios');
  });

  it('sanitizes unsupported tags and extracts plain text for exports', () => {
    const html = normalizeClinicalDocumentContentForStorage(
      '<script>alert(1)</script><b>Alta</b><div>Sin complicaciones</div><ul><li>Control</li></ul>'
    );

    expect(html).not.toContain('script');
    expect(stripClinicalDocumentHtml(html)).toContain('Alta');
    expect(stripClinicalDocumentHtml(html)).toContain('Sin complicaciones');
    expect(stripClinicalDocumentHtml(html)).toContain('• Control');
  });

  it('preserves blockquote markup used for indentation', () => {
    const html = normalizeClinicalDocumentContentForStorage(
      '<blockquote><div>- Prerrenal</div><blockquote><div>- Renal</div></blockquote></blockquote>'
    );

    expect(html).toContain('<blockquote>');
    expect(html).toContain('<div>- Prerrenal</div>');
    expect(html).toContain('<div>- Renal</div>');
  });

  it('preserves inline indentation styles on block elements', () => {
    const html = normalizeClinicalDocumentContentForStorage(
      '<div style="margin-left: 24px; color: red">Texto</div>'
    );

    expect(html).toContain('margin-left: 24px');
    expect(html).toContain('color: red');
  });

  it('keeps ordered list numbering when extracting plain text for exports', () => {
    const html = normalizeClinicalDocumentContentForStorage(
      '<ol><li>Primer paso</li><li>Segundo paso</li></ol>'
    );

    expect(stripClinicalDocumentHtml(html)).toContain('1. Primer paso');
    expect(stripClinicalDocumentHtml(html)).toContain('2. Segundo paso');
  });

  it('preserves nested ordered list indentation when extracting plain text for exports', () => {
    const html = normalizeClinicalDocumentContentForStorage(
      '<ol><li>Indicaciones<ol><li>Control en 7 días</li><li>Repetir exámenes</li></ol></li><li>Alta</li></ol>'
    );

    const text = stripClinicalDocumentHtml(html);
    expect(text).toContain('1. Indicaciones');
    expect(text).toContain('  1. Control en 7 días');
    expect(text).toContain('  2. Repetir exámenes');
    expect(text).toContain('2. Alta');
  });

  it('drops dangerous tags, attributes and disallowed style properties', () => {
    const html = normalizeClinicalDocumentContentForStorage(
      '<div onclick="alert(1)"><span style="color: red; position: fixed; background-image: url(javascript:alert(1)); background-color: yellow">Texto</span><img src="x" onerror="alert(1)"><iframe src="javascript:alert(1)"></iframe><a href="javascript:alert(1)">enlace</a></div>'
    );

    expect(html).toContain('<span style="color: red; background-color: yellow">Texto</span>');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onerror');
    expect(html).toContain('<img');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('position:');
    expect(html).not.toContain('background-image');

    const text = stripClinicalDocumentHtml(html);
    expect(text).toContain('Texto');
    expect(text).toContain('enlace');
  });

  it('keeps sanitization idempotent across a malicious html corpus', () => {
    for (const wrap of MALICIOUS_WRAPPERS) {
      for (const payload of MALICIOUS_HTML_PAYLOADS) {
        const sanitized = normalizeClinicalDocumentContentForStorage(wrap(payload));
        const resanitized = normalizeClinicalDocumentContentForStorage(sanitized);

        expect(resanitized).toBe(sanitized);
        expect(sanitized).not.toMatch(/<(script|iframe|object|embed|svg|math|style)\b/i);
        expect(sanitized).not.toMatch(/\son[a-z]+\s*=/i);
        expect(sanitized).not.toContain('position:');
        expect(sanitized).not.toContain('background-image');

        expect(() => stripClinicalDocumentHtml(sanitized)).not.toThrow();
      }
    }
  });

  it('applies indent and outdent to the selected block without relying on native execCommand', () => {
    const editor = mountEditor({ className: 'clinical-document-rich-text-editor' });

    const block = document.createElement('div');
    block.textContent = 'Linea clínica';
    editor.appendChild(block);

    const textNode = block.firstChild;
    const range = document.createRange();
    range.setStart(textNode!, 0);
    range.setEnd(textNode!, 5);

    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(applyClinicalDocumentEditorCommand('indent')).toBe(true);
    expect(block.style.marginLeft).toBe('24px');

    expect(applyClinicalDocumentEditorCommand('outdent')).toBe(true);
    expect(block.style.marginLeft).toBe('');

    editor.remove();
  });

  it('preserves pasted table rows that arrive without a <table> wrapper', () => {
    const sanitized = sanitizePastedHtml(
      '<tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr>'
    );
    expect(sanitized).toContain('<table');
    expect(sanitized).toContain('<td>A1</td>');
    expect(sanitized).toContain('<td>B2</td>');
  });

  it('preserves orphaned cells during storage normalization', () => {
    const normalized = normalizeClinicalDocumentContentForStorage('<td>Solo celda</td>');
    expect(normalized).toContain('<table');
    expect(normalized).toContain('Solo celda');
  });

  it('keeps a well-formed table untouched (no double wrapping)', () => {
    const sanitized = sanitizePastedHtml('<table><tbody><tr><td>X</td></tr></tbody></table>');
    expect(sanitized.match(/<table/g) ?? []).toHaveLength(1);
    expect(sanitized).toContain('<td>X</td>');
  });

  it('does not inject a table when there are no table cells', () => {
    const sanitized = sanitizePastedHtml('<p>Texto normal</p>');
    expect(sanitized).not.toContain('<table');
  });
});

describe('useClinicalDocumentEditorHistoryReseed', () => {
  describe('clinical document editor — external history replacement', () => {
    it.each([0, 500])(
      'discards a pending local snapshot after external replacement (%i ms)',
      delay => {
        vi.useFakeTimers();
        try {
          const editorRef = createRef<HTMLDivElement>() as MutableRefObject<HTMLDivElement | null>;
          const editor = document.createElement('div');
          editorRef.current = editor;
          let api: ClinicalDocumentRichTextEditorActivationApi | null = null;
          const onChange = vi.fn();
          const { result, rerender } = renderHook(
            ({ value }) =>
              useClinicalDocumentRichTextEditorController({
                sectionId: 'section-1',
                value,
                disabled: false,
                editorRef,
                onChange,
                onActivate: (_sectionId, editorApi) => {
                  api = editorApi;
                },
              }),
            { initialProps: { value: 'Inicial' } }
          );
          act(() => {
            result.current.handleActivateInteraction();
          });
          editor.innerHTML = 'Edición pendiente';
          act(() => {
            result.current.handleInput();
          });
          rerender({ value: 'Contenido externo' });
          expect(editor.innerHTML).toBe('Contenido externo');
          act(() => {
            vi.advanceTimersByTime(delay);
          });
          expect(api!.canUndo).toBe(false);
          act(() => {
            api!.applyCommand('undo');
            api!.applyCommand('redo');
          });
          expect(editor.innerHTML).toBe('Contenido externo');
          editor.innerHTML = 'Edición vigente';
          act(() => {
            result.current.handleInput();
            vi.advanceTimersByTime(500);
          });
          act(() => {
            api!.applyCommand('undo');
          });
          expect(editor.innerHTML).toBe('Contenido externo');
          act(() => {
            api!.applyCommand('redo');
          });
          expect(editor.innerHTML).toBe('Edición vigente');
        } finally {
          vi.useRealTimers();
        }
      }
    );
  });
});
