// @vitest-environment jsdom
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
  sanitizeClinicalDocumentHtml,
  sanitizePastedHtml,
} from '@/features/clinical-documents/controllers/clinicalDocumentRichTextController';
import { extractClinicalDocumentAiImportFileText } from '@/features/clinical-documents/services/clinicalDocumentAiFileTextService';
import PizZip from 'pizzip';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

  describe('clinicalDocumentAiFileTextService', () => {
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
});

describe('clinicalDocumentEditorInsertionController', () => {
  const SLASH_LAB = /\/lab\s*$/;

  const mountEditor = (text: string): HTMLDivElement => {
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    editor.textContent = text;
    document.body.appendChild(editor);
    return editor;
  };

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
      const editor = mountEditor('Nota /lab ');
      placeCaretAtEnd(editor);

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(true);
      expect(editor.textContent).toBe('Nota ');

      const range = window.getSelection()!.getRangeAt(0);
      expect(range.collapsed).toBe(true);
      expect(range.startOffset).toBe('Nota '.length);
      expect(editor.contains(range.startContainer)).toBe(true);
    });

    it('returns false (no mutation) when the caret text does not end with the pattern', () => {
      const editor = mountEditor('Nota sin comando');
      placeCaretAtEnd(editor);

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(false);
      expect(editor.textContent).toBe('Nota sin comando');
    });

    it('returns false when there is no active selection', () => {
      const editor = mountEditor('x /lab ');
      window.getSelection()?.removeAllRanges();

      expect(removeTrailingPatternAtCaret(editor, SLASH_LAB)).toBe(false);
      expect(editor.textContent).toBe('x /lab ');
    });

    it('removes the pattern even when it spans multiple text nodes', () => {
      // "/lab " split across an inline boundary: "Nota /la" + "b ".
      const editor = document.createElement('div');
      editor.contentEditable = 'true';
      editor.appendChild(document.createTextNode('Nota /la'));
      editor.appendChild(document.createTextNode('b '));
      document.body.appendChild(editor);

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
      // "/la" ends one block and "b " starts the next — must NOT be matched as
      // "/lab" and deleted across the two blocks.
      const editor = document.createElement('div');
      editor.contentEditable = 'true';
      editor.innerHTML = '<div>Nota /la</div><div>b </div>';
      document.body.appendChild(editor);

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
      const editor = mountEditor('Nota /lab ');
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
  /**
   * Builds an editor root attached to <body> (so window.getSelection resolves)
   * with the supplied inner HTML, and returns the editor element.
   */
  const mountEditor = (innerHtml: string): HTMLDivElement => {
    const editor = document.createElement('div');
    editor.className = 'clinical-document-rich-text-editor';
    editor.setAttribute('contenteditable', 'true');
    editor.innerHTML = innerHtml;
    document.body.appendChild(editor);
    return editor;
  };

  /** Collapses the caret at the start of the given block's text content. */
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
      const editor = mountEditor('<div>Linea uno</div><div>Linea dos</div>');
      const second = editor.children[1];
      placeCaretIn(second);

      expect(applyClinicalDocumentIndentationCommand('indent')).toBe(true);
      expect((second as HTMLElement).style.marginLeft).toBe('24px');

      placeCaretIn(second);
      applyClinicalDocumentIndentationCommand('indent');
      expect((second as HTMLElement).style.marginLeft).toBe('48px');
    });

    it('decreases the margin on outdent and removes the style at zero', () => {
      const editor = mountEditor('<div style="margin-left: 48px;">Indentada</div>');
      const block = editor.children[0] as HTMLElement;
      placeCaretIn(block);

      expect(applyClinicalDocumentIndentationCommand('outdent')).toBe(true);
      expect(block.style.marginLeft).toBe('24px');

      placeCaretIn(block);
      applyClinicalDocumentIndentationCommand('outdent');
      expect(block.style.marginLeft).toBe('');
      // The now-empty style attribute must not linger on the element.
      expect(block.getAttribute('style')).toBeNull();
    });

    it('never produces a negative margin on outdent of a non-indented block', () => {
      const editor = mountEditor('<div>Sin sangria</div>');
      const block = editor.children[0] as HTMLElement;
      placeCaretIn(block);

      applyClinicalDocumentIndentationCommand('outdent');
      expect(block.style.marginLeft).toBe('');
      expect(block.getAttribute('style')).toBeNull();
    });

    it('indents every block intersecting a multi-block selection', () => {
      const editor = mountEditor('<div>Uno</div><div>Dos</div><div>Tres</div>');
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
      // The third block sits outside the selection and stays untouched.
      expect((editor.children[2] as HTMLElement).style.marginLeft).toBe('');
    });
  });

  describe('normalizeNestedListStructure', () => {
    it('relocates a list nested directly in a list into the preceding <li>', () => {
      const editor = mountEditor('<ol><li>uno</li><ol><li>dos</li></ol><li>tres</li></ol>');

      normalizeNestedListStructure(editor);

      // The sublist now lives inside <li>uno</li>, producing valid HTML.
      expect(editor.innerHTML).toBe('<ol><li>uno<ol><li>dos</li></ol></li><li>tres</li></ol>');
    });

    it('wraps the orphan sublist in a new <li> when there is no preceding item', () => {
      const editor = mountEditor('<ul><ul><li>solo</li></ul></ul>');

      normalizeNestedListStructure(editor);

      expect(editor.innerHTML).toBe('<ul><li><ul><li>solo</li></ul></li></ul>');
    });

    it('repairs multiple levels of invalid nesting', () => {
      const editor = mountEditor('<ol><li>a</li><ol><li>b</li><ol><li>c</li></ol></ol></ol>');

      normalizeNestedListStructure(editor);

      expect(editor.innerHTML).toBe('<ol><li>a<ol><li>b<ol><li>c</li></ol></li></ol></li></ol>');
    });

    it('leaves already-valid nesting untouched', () => {
      const valid = '<ol><li>a<ol><li>b</li></ol></li><li>c</li></ol>';
      const editor = mountEditor(valid);

      normalizeNestedListStructure(editor);

      expect(editor.innerHTML).toBe(valid);
    });

    it('relocates by moving nodes (preserving identity), not by rebuilding markup', () => {
      // Moving the existing node keeps live ranges/caret valid in a real browser;
      // re-creating it via innerHTML would not. We assert the original text node
      // survives the relocation, still connected to the editor.
      const editor = mountEditor('<ol><li>uno</li><ol><li>dos</li></ol></ol>');
      const dosText = editor.querySelectorAll('li')[1].firstChild as Text;

      normalizeNestedListStructure(editor);

      expect(editor.contains(dosText)).toBe(true);
      expect(dosText.textContent).toBe('dos');
      // It now lives in the sublist nested inside the first <li>, so that outer
      // item's text spans both labels.
      const outerItem = editor.querySelector('li');
      expect(outerItem?.textContent).toContain('uno');
      expect(outerItem?.textContent).toContain('dos');
    });
  });
});
