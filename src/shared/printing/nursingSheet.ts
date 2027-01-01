import { buildPrintableHtml, escapeHtml, type PrintableHtmlDocument } from './printableHtml';

const STYLES = `
@page { size: letter portrait; margin: 10mm; }
* { box-sizing: border-box; }
body { margin: 0; color: black; background: white; font: 10pt/1.2 Arial, sans-serif;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sheet { width: 100%; }
.sheet + .sheet { break-before: page; }
header { display: flex; align-items: center; gap: 3.5mm; height: 18mm;
  border-bottom: .55mm solid currentColor; padding-bottom: 2.5mm; }
header img { width: 16mm; height: 12mm; object-fit: contain; }
.brand, .label { font-weight: bold; font-size: 7.5pt;
  text-transform: uppercase; letter-spacing: .08em; }
h1 { margin: 1.2mm 0 0; font-size: 17pt; line-height: 1.05; letter-spacing: -.025em; }
.tag { margin-left: auto; font-size: 15pt; font-weight: bold; }
h2 { font-size: 10pt; margin: 0; }
table { width: calc(100% - .4mm); table-layout: fixed; border-collapse: collapse; }
th, td { padding: 0 1mm; border: .2mm solid currentColor; overflow-wrap: anywhere; }
th { font-size: 8.5pt; }
tr > :last-child { border-right-width: .55mm; }
tr { break-inside: avoid; }
.label { display: block; margin-bottom: 1mm; }
.value { font-weight: bold; overflow-wrap: anywhere; }
@media screen {
  html { background: #eee; }
  .sheet { background: white; width: 215.9mm; min-height: 279.4mm; margin: 0 auto 3mm;
    padding: 10mm; box-shadow: 0 1px 5px #0002; }
  @supports (zoom: calc(1px / 1px)) {
    body { zoom: min(1, calc((100vw - 4px) / 215.9mm)); }
  }
}
`;

export const sheetHeader = (title: string, tag: string) => `
  <header>
    <img src="/images/logos/logo_HHR.png" alt="Hospital Hanga Roa">
    <div><div class="brand">Hospital Hanga Roa · Hospitalizados</div>
      <h1>${escapeHtml(title)}</h1></div>
    <div class="tag">${escapeHtml(tag)}</div>
  </header>`;

export const nursingSheetHtml = ({ title, body, styles }: PrintableHtmlDocument) =>
  buildPrintableHtml({ title, body, styles: STYLES + styles });
