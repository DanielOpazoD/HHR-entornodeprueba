import type PizZip from 'pizzip';
import { loadPdfLibGenerationRuntime } from '@/services/pdf/pdfLibRuntime';
import type { PdfSignatureAssets } from '@/services/pdf/pdfSignatureOverlay';

const readZipXml = (zip: PizZip, entryPath: string): Document => {
  const entry = zip.file(entryPath);
  if (!entry) throw new Error('La estructura Word no coincide con la plantilla verificada.');
  const parsed = new DOMParser().parseFromString(entry.asText(), 'application/xml');
  if (parsed.getElementsByTagName('parsererror').length)
    throw new Error('La estructura Word no coincide con la plantilla verificada.');
  return parsed;
};

const normalizeWordAssets = (
  input: Uint8Array | PdfSignatureAssets
): Array<{ png: Uint8Array; name: string; relId: string; docPrId: number; label: string }> => {
  const assets: PdfSignatureAssets = input instanceof Uint8Array ? { signaturePng: input } : input;
  const entries: Array<{
    png: Uint8Array;
    name: string;
    relId: string;
    docPrId: number;
    label: string;
  }> = [];
  if (assets.signaturePng) {
    entries.push({
      png: assets.signaturePng,
      name: 'sic-signature.png',
      relId: 'rIdSicSignature',
      docPrId: 9001,
      label: 'Firma del profesional',
    });
  }
  if (assets.stampPng) {
    entries.push({
      png: assets.stampPng,
      name: 'sic-stamp.png',
      relId: 'rIdSicStamp',
      docPrId: 9002,
      label: 'Timbre del profesional',
    });
  }
  return entries;
};

/** Embed bytes, never a remote image URL or credential, in the existing signature cell. */
export const insertSicWordSignature = async (
  zip: PizZip,
  document: Document,
  paragraph: Element,
  signatureOrAssets: Uint8Array | PdfSignatureAssets
) => {
  const entries = normalizeWordAssets(signatureOrAssets);
  if (entries.length === 0) return;

  const { PDFDocument } = await loadPdfLibGenerationRuntime();
  const helperPdf = await PDFDocument.create();
  const rels = readZipXml(zip, 'word/_rels/document.xml.rels');
  const maxWidth = entries.length > 1 ? 40 : 82;
  const maxHeight = 18;

  for (const entry of entries) {
    const image = await helperPdf.embedPng(entry.png);
    const { width, height } = image.scaleToFit(maxWidth, maxHeight);
    const cx = Math.floor(width * 12700);
    const cy = Math.floor(height * 12700);
    zip.file(`word/media/${entry.name}`, entry.png);

    const relation = rels.createElementNS(rels.documentElement.namespaceURI, 'Relationship');
    relation.setAttribute('Id', entry.relId);
    relation.setAttribute(
      'Type',
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'
    );
    relation.setAttribute('Target', `media/${entry.name}`);
    rels.documentElement.appendChild(relation);

    const drawing = new DOMParser().parseFromString(
      `<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${entry.docPrId}" name="${entry.label}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${entry.docPrId}" name="${entry.name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${entry.relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
      'application/xml'
    );
    paragraph.appendChild(document.importNode(drawing.documentElement, true));
  }

  const types = readZipXml(zip, '[Content_Types].xml');
  if (
    !Array.from(types.documentElement.children).some(
      type => type.getAttribute('Extension') === 'png'
    )
  ) {
    const type = types.createElementNS(types.documentElement.namespaceURI, 'Default');
    type.setAttribute('Extension', 'png');
    type.setAttribute('ContentType', 'image/png');
    types.documentElement.appendChild(type);
  }
  const serializer = new XMLSerializer();
  zip.file('word/_rels/document.xml.rels', serializer.serializeToString(rels));
  zip.file('[Content_Types].xml', serializer.serializeToString(types));
};
