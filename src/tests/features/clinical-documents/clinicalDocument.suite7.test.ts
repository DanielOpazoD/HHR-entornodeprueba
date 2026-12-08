// @vitest-environment jsdom
import {
  CLINICAL_ATTACHMENT_COMPRESSIBLE_IMAGE_MAX_BYTES,
  CLINICAL_ATTACHMENT_INLINE_IMAGE_MAX_BYTES,
} from '@/features/clinical-documents/controllers/clinicalAttachmentFilePolicy';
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
import { buildClinicalDocumentPrintHtml } from '@/features/clinical-documents/services/clinicalDocumentPrintHtmlBuilder';
import { CLINICAL_DOCUMENT_SHEET_ID } from '@/features/clinical-documents/services/clinicalDocumentPrintSupport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('clinicalDocumentMandatoryListShapeController', () => {
  const mountEditor = (innerHtml: string): HTMLDivElement => {
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    editor.innerHTML = innerHtml;
    document.body.appendChild(editor);
    return editor;
  };

  const cleanup = (editor: HTMLDivElement) => {
    editor.remove();
  };

  describe('editorMatchesMandatoryListShape', () => {
    it('returns true when the editor wraps content in the required list with at least one li', () => {
      const editor = mountEditor('<ol><li>uno</li><li>dos</li></ol>');
      expect(editorMatchesMandatoryListShape(editor, 'ol')).toBe(true);
      cleanup(editor);
    });

    it('returns false when the wrapper tag does not match', () => {
      const editor = mountEditor('<ul><li>uno</li></ul>');
      expect(editorMatchesMandatoryListShape(editor, 'ol')).toBe(false);
      cleanup(editor);
    });

    it('returns false when the editor contains no list at all', () => {
      const editor = mountEditor('<div>texto plano</div>');
      expect(editorMatchesMandatoryListShape(editor, 'ul')).toBe(false);
      cleanup(editor);
    });

    it('returns false when extra siblings exist after the list', () => {
      const editor = mountEditor('<ul><li>x</li></ul><div>basura</div>');
      expect(editorMatchesMandatoryListShape(editor, 'ul')).toBe(false);
      cleanup(editor);
    });

    it('returns false when the list exists but has no list items', () => {
      const editor = mountEditor('<ol></ol>');
      expect(editorMatchesMandatoryListShape(editor, 'ol')).toBe(false);
      cleanup(editor);
    });
  });

  describe('enforceMandatoryListShape', () => {
    it('is a no-op when the editor already complies', () => {
      const editor = mountEditor('<ol><li>uno</li></ol>');
      const mutated = enforceMandatoryListShape(editor, 'ol');
      expect(mutated).toBe(false);
      expect(editor.innerHTML).toBe('<ol><li>uno</li></ol>');
      cleanup(editor);
    });

    it('rebuilds the list wrapper when the user has destroyed it (plain text remains)', () => {
      const editor = mountEditor('<div>uno</div><div>dos</div>');
      const mutated = enforceMandatoryListShape(editor, 'ul');
      expect(mutated).toBe(true);
      expect(editor.innerHTML).toBe('<ul><li>uno</li><li>dos</li></ul>');
      cleanup(editor);
    });

    it('restores an empty list scaffold when the editor is left blank', () => {
      const editor = mountEditor('');
      const mutated = enforceMandatoryListShape(editor, 'ol');
      expect(mutated).toBe(true);
      expect(editor.innerHTML).toBe('<ol><li><br></li></ol>');
      cleanup(editor);
    });

    it('escapes HTML special characters when rebuilding from text', () => {
      const editor = mountEditor('<div>1 &lt; 2 &amp; 3</div>');
      enforceMandatoryListShape(editor, 'ol');
      expect(editor.innerHTML).toContain('1 &lt; 2 &amp; 3');
      expect(editor.innerHTML).not.toContain('<script>');
      cleanup(editor);
    });

    it('replaces a wrong wrapper tag with the required one', () => {
      const editor = mountEditor('<ul><li>x</li></ul>');
      const mutated = enforceMandatoryListShape(editor, 'ol');
      expect(mutated).toBe(true);
      expect(editor.innerHTML).toBe('<ol><li>x</li></ol>');
      cleanup(editor);
    });

    it('preserves inline formatting (bold/italic/colour) when repairing a stray sibling', () => {
      // Reproduces the browser behaviour where pressing Enter exits the list and
      // leaves a trailing block sibling, tripping the shape check.
      const editor = mountEditor(
        '<ol><li><b>Diagnostico uno</b></li><li>Diagnostico <span style="color: rgb(220, 38, 38)">dos</span></li></ol><div><br></div>'
      );
      const mutated = enforceMandatoryListShape(editor, 'ol');
      expect(mutated).toBe(true);
      expect(editor.innerHTML).toBe(
        '<ol><li><b>Diagnostico uno</b></li><li>Diagnostico <span style="color: rgb(220, 38, 38)">dos</span></li></ol>'
      );
      cleanup(editor);
    });

    it('preserves inline formatting when the wrapper itself was destroyed', () => {
      const editor = mountEditor('<div><b>uno</b></div><div><i>dos</i></div>');
      enforceMandatoryListShape(editor, 'ul');
      expect(editor.innerHTML).toBe('<ul><li><b>uno</b></li><li><i>dos</i></li></ul>');
      cleanup(editor);
    });

    it('strips unsafe markup (event handlers, disallowed tags) while repairing the list', () => {
      const editor = mountEditor(
        '<ol><li><b onclick="alert(1)">Dx</b><script>alert(1)</script></li></ol><div>stray</div>'
      );
      enforceMandatoryListShape(editor, 'ol');

      expect(editor.innerHTML).not.toContain('onclick');
      expect(editor.innerHTML).not.toContain('<script');
      // The documented inline formatting survives, just without the handler.
      expect(editor.innerHTML).toContain('<b>Dx</b>');
      cleanup(editor);
    });
  });
});

describe('clinicalDocumentPasteController', () => {
  // ---------------------------------------------------------------------------
  // Helpers to build a mock DataTransfer
  // ---------------------------------------------------------------------------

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

  // ---------------------------------------------------------------------------
  // classifyPasteContent
  // ---------------------------------------------------------------------------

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
        // Style should have been stripped by sanitizePastedHtml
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

  // ---------------------------------------------------------------------------
  // buildPastedImageHtml
  // ---------------------------------------------------------------------------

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

  // ---------------------------------------------------------------------------
  // readFileAsDataUrl
  // ---------------------------------------------------------------------------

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
      const updated = updateClinicalDocumentPlanSubsectionContent(
        '',
        'farmacologicas',
        'Ibuprofeno'
      );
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
      expect(
        resolveClinicalDocumentPlanSectionLayout({ content: appended, layout: 'unified' })
      ).toBe('unified');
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
        const appended = appendClinicalDocumentUnifiedPlanText(
          placeholderContent,
          'Reposo relativo'
        );

        expect(appended).toBe('<div>- Reposo relativo</div>');
      }
    );

    it('does not duplicate dash prefixes when inserted indications already include them', () => {
      const appended = appendClinicalDocumentUnifiedPlanText(
        '',
        '- Reposo relativo\n- Control SOS'
      );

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
      expect(
        resolveClinicalDocumentPlanSectionLayout({ content: unified, layout: undefined })
      ).toBe('unified');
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
});

describe('clinicalDocumentPrintHtmlBuilder', () => {
  /**
   * Integration guard for the print HTML assembly. Regression coverage was absent,
   * which is exactly why the B1 escapeHtml unification corrupted the CSS
   * font-family stack (`'Segoe UI'` → `&#39;Segoe UI&#39;`) without a test catching
   * it. These assertions pin the per-context escaping contract.
   */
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
      // The B1 regression: an HTML-escaped quote (`&#39;`) here is invalid CSS.
      expect(fontFamily).not.toContain('&#39;');
      expect(fontFamily).not.toContain('&quot;');
    });

    it('neutralizes a <style>/declaration breakout attempt in bodyFontFamily', async () => {
      const html = await buildClinicalDocumentPrintHtml({
        bodyFontFamily: 'Arial;}</style><script>alert(1)</script>',
      });

      expect(html).not.toBeNull();
      // sanitizeCssValue strips `<>{};`, so neither the style tag nor a script can
      // re-form inside the <style> block.
      expect(html).not.toContain('</style><script>');
      expect(fontFamilyDeclaration(html!)).not.toMatch(/[<>{}]/);
    });

    it('HTML-escapes the page title (a genuine HTML context)', async () => {
      const html = await buildClinicalDocumentPrintHtml({ pageTitle: 'A & B "C"' });

      expect(html).toContain('<title>A &amp; B &quot;C&quot;</title>');
    });
  });
});
