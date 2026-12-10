import {
  createDegradedNotice,
  type OperationalNotice,
} from '@/shared/feedback/operationalNoticePolicy';

export const STORAGE_FALLBACK_UI_DELAY_MS = 12_000;

export type StorageFallbackUiCopy = {
  title: string;
  summary: string;
  detail: string;
  primaryActionLabel: string;
  advancedActionLabel: string;
};

export const getStorageFallbackUiDelayMs = (): number => STORAGE_FALLBACK_UI_DELAY_MS;

export const shouldShowStorageFallbackUi = (isFallback: boolean): boolean => isFallback;

export const getStorageFallbackUiCopy = (): StorageFallbackUiCopy => ({
  title: 'Guardado local limitado',
  summary:
    'La app sigue funcionando. Si acabas de borrar datos del sitio, recargar una vez suele resolverlo.',
  detail:
    'Esto suele pasar cuando el navegador acaba de limpiar o bloquear temporalmente el guardado local. Normalmente basta con recargar una vez. Solo si el aviso aparece varias veces seguidas conviene reiniciar el guardado local de esta app.',
  primaryActionLabel: 'Recargar',
  advancedActionLabel: 'Reiniciar guardado local',
});

export const getStorageFallbackNotice = (): OperationalNotice => {
  const copy = getStorageFallbackUiCopy();
  return createDegradedNotice(copy.title, copy.summary);
};
