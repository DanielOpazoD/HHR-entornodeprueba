import { escapeHtml } from '@/utils/htmlEscape';

export { escapeHtml };

export interface PrintableHtmlDocument {
  title: string;
  /** HTML del <body>; los estilos van en `styles` para poder declarar `@page`. */
  body: string;
  styles: string;
}

export const buildPrintableHtml = (document: PrintableHtmlDocument): string =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${escapeHtml(document.title)}</title><style>${document.styles}</style></head><body>${document.body}</body></html>`;
