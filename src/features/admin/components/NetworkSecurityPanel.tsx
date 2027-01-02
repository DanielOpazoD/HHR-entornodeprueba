import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useConfirmDialog } from '@/context/UIContext';
import { Button } from '@/components/ui/base/Button';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { exchange, requireDeviceAccess } from '@/services/auth/deviceAccess';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';

const controls = [
  ['site', 'Sitio de pruebas', 'Limita la entrada al sitio a las IP permitidas.'],
  ['device', 'Llave de seguridad', 'Exige una llave aprobada al iniciar o recuperar la sesión.'],
  [
    'functions',
    'Cloud Functions',
    'Comprueba la IP en cada solicitud HTTP y llamada de la aplicación.',
  ],
  ['firestore', 'Firestore', 'Exige la pasarela para lecturas, escrituras y escuchas.'],
  [
    'storage',
    'Storage',
    'Exige la pasarela para archivos y restringe los enlaces públicos nuevos.',
  ],
] as const;

type Control = (typeof controls)[number][0];
type Policy = { flags: Record<Control, boolean>; revision: number };

export function NetworkSecurityPanel() {
  const { role, authorizedUser } = useAuth();
  if (!isAdminAppRole(role)) return null;
  if (import.meta.env.VITE_HHR_GATEWAY !== 'true' || import.meta.env.DEV)
    return (
      <p className="p-3 text-sm text-slate-600">
        La pasarela de pruebas está deshabilitada en esta versión.
      </p>
    );
  const uid = authorizedUser?.uid;
  if (!uid || defaultAuthRuntime.getCurrentUser()?.uid !== uid)
    return (
      <p className="p-3 text-sm text-slate-600">
        Vuelve a iniciar sesión para administrar el acceso.
      </p>
    );
  return <NetworkControls key={uid} uid={uid} />;
}

function NetworkControls({ uid }: { uid: string }) {
  const { confirm } = useConfirmDialog();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const user = defaultAuthRuntime.getCurrentUser();
    if (!user || user.uid !== uid) return;
    let current = true;
    void exchange<Policy>(user, { action: 'settings' }).then(
      result => {
        if (current) setPolicy(result);
      },
      () => {
        if (current) setMessage('No se pudo consultar la política. Verifica tu sesión y la red.');
      }
    );
    return () => {
      current = false;
    };
  }, [uid]);

  const update = async (control: Control, title: string, next: boolean) => {
    const user = defaultAuthRuntime.getCurrentUser();
    if (!policy || !user || user.uid !== uid || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const confirmed = await confirm({
        title: (next ? 'Activar ' : 'Desactivar ') + title,
        message: next
          ? 'El cambio afecta a todos los usuarios de pruebas. Las sesiones abiertas podrían requerir una nueva conexión.'
          : 'Se retirará esta comprobación para todos los usuarios de pruebas.',
        confirmText: next ? 'Activar' : 'Desactivar',
        cancelText: 'Cancelar',
        variant: 'warning',
      });
      if (!confirmed || defaultAuthRuntime.getCurrentUser() !== user) return;
      if (control === 'device' && next) await requireDeviceAccess(user, true);
      const result = await exchange<Policy>(user, {
        action: 'update',
        control,
        enabled: next,
        revision: policy.revision,
      });
      if (defaultAuthRuntime.getCurrentUser() !== user) return;
      setPolicy(result);
      setMessage('Cambio guardado. Recarga la aplicación para conectar las sesiones abiertas.');
    } catch (error) {
      setMessage(
        error instanceof Error && (error as { code?: string }).code?.startsWith('auth/device-')
          ? error.message
          : 'No se confirmó el cambio. Vuelve a consultar la política antes de reintentar.'
      );
      if (defaultAuthRuntime.getCurrentUser() === user) {
        try {
          setPolicy(await exchange<Policy>(user, { action: 'settings' }));
        } catch {
          setPolicy(null);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Seguridad de acceso" className="max-w-3xl space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">Acceso al entorno de pruebas</h2>
        <Button
          size="sm"
          type="button"
          disabled={busy}
          onClick={() => {
            const user = defaultAuthRuntime.getCurrentUser();
            if (!user || user.uid !== uid) return;
            setBusy(true);
            void exchange<Policy>(user, { action: 'settings' })
              .then(
                result => {
                  setPolicy(result);
                  setMessage('');
                },
                () => {
                  setPolicy(null);
                  setMessage('No se pudo consultar la política.');
                }
              )
              .finally(() => setBusy(false));
          }}
        >
          Actualizar
        </Button>
      </div>
      {policy && (
        <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          {controls.map(([control, title, description]) => (
            <label key={control} className="flex items-center justify-between gap-3 p-3">
              <span className="min-w-0">
                <span className="block text-sm font-medium text-slate-800">{title}</span>
                <span className="block text-xs text-slate-600">{description}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-xs font-semibold text-slate-700" aria-hidden="true">
                  {policy.flags[control] ? 'ON' : 'OFF'}
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={title}
                  checked={policy.flags[control]}
                  disabled={busy}
                  onChange={event => void update(control, title, event.currentTarget.checked)}
                  className="h-5 w-5 cursor-pointer accent-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-800 disabled:cursor-wait"
                />
              </span>
            </label>
          ))}
        </div>
      )}
      <p aria-live="polite" className="break-words text-xs text-slate-700">
        {message || (policy ? '' : 'Consultando política…')}
      </p>
    </section>
  );
}
