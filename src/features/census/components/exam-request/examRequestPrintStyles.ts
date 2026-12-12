// Only mounted while the request is open. Keep page rules out of the persistent app stylesheet.
export const EXAM_REQUEST_PRINT_STYLES = `
  @media print {
    @page { margin: 0; }

    html, body {
      height: auto !important;
      overflow: visible !important;
    }

    body > *,
    [data-module="exam-request"] > div:first-child,
    [data-module="exam-request"] .print\\:hidden {
      display: none !important;
    }

    body > [data-printable-modal-root]:has([data-module="exam-request"]),
    [data-printable-modal-root] [data-module="exam-request"],
    [data-module="exam-request"] > .lab-body {
      display: block !important;
      visibility: visible !important;
      position: static !important;
      width: 100% !important;
      max-width: none !important;
      height: auto !important;
      min-height: 0 !important;
      max-height: none !important;
      margin: 0 !important;
      padding: 0 !important;
      border: none !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      overflow: visible !important;
      background: white !important;
      backdrop-filter: none !important;
      animation: none !important;
    }

    .exam-request-form {
      padding: 10mm;
      color: black;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
  }
`;
