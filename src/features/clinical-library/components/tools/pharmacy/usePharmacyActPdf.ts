import { useEffect, useRef, useState } from 'react';
import type { PharmacyActDraft } from '../../../domain/pharmacy/pharmacyTypes';
import { validatePharmacyDraft } from '../../../domain/pharmacy/pharmacyDraft';
import { generatePharmacyActPdf } from '../../../services/pharmacyActPdf';
import { printLibraryDocument } from '../../../services/libraryDocumentActions';
import { downloadBlob } from '@/utils/downloadBlob';
import { useLatestRef } from '@/hooks/useLatestRef';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';
import { usePreparedPdf, type PreparedPdf } from '../usePreparedPdf';

export type PharmacyPdfGenerator = (draft: PharmacyActDraft) => Promise<Uint8Array>;

export const usePharmacyActPdf = (
  draft: PharmacyActDraft,
  onNotice: (notice: string) => void,
  generate: PharmacyPdfGenerator = generatePharmacyActPdf
) => {
  const [busy, setBusy] = useState(false);
  const fingerprint = JSON.stringify(draft);
  const latest = useLatestRef(fingerprint);
  const generating = useRef(false);
  const mounted = useRef(true);
  const { currentPdf, getPrepared, publish } = usePreparedPdf(fingerprint);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const prepare = async (): Promise<PreparedPdf | null> => {
    if (!mounted.current || generating.current || latest.current !== fingerprint) return null;
    const cached = getPrepared();
    if (cached) return cached;
    if (validatePharmacyDraft(draft).length) return null;
    generating.current = true;
    setBusy(true);
    onNotice('');
    try {
      const snapshot: PharmacyActDraft = {
        ...draft,
        professional: { ...draft.professional },
        lines: draft.lines.map(line => ({ ...line })),
      };
      const bytes = await generate(snapshot);
      if (!mounted.current) return null;
      if (latest.current !== fingerprint) {
        onNotice('Los datos cambiaron. Genera nuevamente la vista previa.');
        return null;
      }
      return publish(bytes);
    } catch (error) {
      if (mounted.current)
        onNotice(resolveClinicalErrorMessage(error, 'No se pudo preparar el PDF.'));
      return null;
    } finally {
      generating.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return {
    busy,
    currentPdf,
    prepare,
    download: async (): Promise<void> => {
      const result = await prepare();
      if (!result) return;
      try {
        if (!mounted.current || latest.current !== result.revision) return;
        downloadBlob(
          result.blob,
          `acta-${draft.kind === 'return' ? 'devolucion-farmacos' : 'entrega-eliminados'}-${draft.date}.pdf`
        );
      } catch {
        onNotice('No se pudo descargar el PDF. Vuelve a intentarlo.');
      }
    },
    print: async (): Promise<void> => {
      const result = await prepare();
      if (mounted.current && result && latest.current === result.revision) {
        printLibraryDocument(result.url);
      }
    },
  };
};
