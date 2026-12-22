import { Database } from 'lucide-react';
import { useLocalDatabaseReset } from '@/hooks/useLocalDatabaseReset';
import { getStorageFallbackUiCopy } from '@/services/storage/storageFallbackUiPolicy';

/** Inline recovery inside the sync disclosure. The navbar owns the fallback subscription. */
export default function StorageStatusBadge({ onClose }: { onClose: () => void }) {
  const reset = useLocalDatabaseReset();
  const copy = getStorageFallbackUiCopy();
  return (
    <div className="space-y-1">
      <p className="font-semibold text-amber-900">{copy.title}</p>
      <p>{copy.detail}</p>
      <button
        type="button"
        className="inline-flex items-center gap-1 py-1 font-medium text-red-700 hover:underline"
        onClick={() => {
          onClose();
          void reset();
        }}
      >
        <Database size={13} aria-hidden="true" />
        {copy.advancedActionLabel}
      </button>
    </div>
  );
}
