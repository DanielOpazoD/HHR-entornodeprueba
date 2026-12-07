import { useCallback, useRef, useState } from 'react';
import type { ChangeEvent, RefObject } from 'react';
import { importBookmarksFromJson } from '@/features/bookmarks/services/bookmarkService';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { useOptionalUI } from '@/context/UIContext';

interface UseBookmarkImportResult {
  fileInputRef: RefObject<HTMLInputElement | null>;
  openFilePicker: () => void;
  handleFileChange: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  isImporting: boolean;
}

export const useBookmarkImport = (): UseBookmarkImportResult => {
  const ui = useOptionalUI();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isImporting, setIsImporting] = useState(false);

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setIsImporting(true);

      try {
        const content = await file.text();
        if (typeof content !== 'string') {
          throw new Error('Invalid file content for bookmark import');
        }

        await importBookmarksFromJson(content);
        if (ui) {
          ui.success('Marcadores importados con éxito');
        } else {
          defaultBrowserWindowRuntime.alert('Marcadores importados con éxito');
        }
      } catch (_error) {
        if (ui) {
          ui.error('Error al importar marcadores');
        } else {
          defaultBrowserWindowRuntime.alert('Error al importar marcadores');
        }
      } finally {
        setIsImporting(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    },
    [ui]
  );

  return {
    fileInputRef,
    openFilePicker,
    handleFileChange,
    isImporting,
  };
};
