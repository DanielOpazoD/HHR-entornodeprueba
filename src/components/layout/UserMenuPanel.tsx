import { Camera, LogOut, PenLine } from 'lucide-react';

interface UserMenuPanelProps {
  userLabel: string;
  userInitial: string;
  roleLabel: string;
  connectionLabel: string;
  isRemoteReady: boolean;
  isIndividualAccount: boolean;
  avatarUrl?: string | null;
  onChangePassword: () => void;
  onOpenAvatarSettings?: () => void;
  onOpenSignatureSettings?: () => void;
  onLogout: () => void;
  loggingOut?: boolean;
  close: () => void;
}

export default function UserMenuPanel({
  userLabel,
  userInitial,
  roleLabel,
  connectionLabel,
  isRemoteReady,
  isIndividualAccount,
  avatarUrl,
  onChangePassword,
  onOpenAvatarSettings,
  onOpenSignatureSettings,
  onLogout,
  loggingOut = false,
  close,
}: UserMenuPanelProps) {
  return (
    <div
      className="absolute right-0 top-full z-50 mt-1.5 w-60 origin-top-right bg-white text-slate-800 rounded-lg shadow-md border border-slate-200 overflow-hidden"
      data-testid="user-profile-menu-panel"
    >
      <div className="px-3 py-2.5 border-b border-slate-100">
        <div className="flex items-center gap-2.5">
          <div
            className="relative size-11 shrink-0 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center overflow-hidden text-sm font-semibold uppercase text-slate-500"
            data-testid="user-profile-menu-preview"
          >
            <span
              className="flex h-full w-full items-center justify-center"
              data-testid="user-profile-preview-initial-fallback"
            >
              {userInitial}
            </span>
            {avatarUrl && (
              <img
                src={avatarUrl}
                alt={`Foto de perfil de ${userLabel}`}
                className="absolute inset-0 h-full w-full rounded-full object-cover"
                loading="eager"
                decoding="async"
                draggable={false}
              />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-slate-800">{userLabel}</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-[10px] font-medium text-slate-500">{roleLabel}</span>
              <span className="flex items-center gap-1 text-[10px] font-medium text-slate-400">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${isRemoteReady ? 'bg-emerald-500' : 'bg-rose-500'}`}
                />
                {connectionLabel}
              </span>
            </div>
          </div>
        </div>
      </div>
      <div className="p-1">
        {isIndividualAccount && (
          <button
            onClick={() => {
              onChangePassword();
              close();
            }}
            className="w-full rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Cambiar mi clave
          </button>
        )}
        {onOpenAvatarSettings && (
          <button
            onClick={() => {
              onOpenAvatarSettings();
              close();
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors"
            aria-label="Cambiar foto de perfil"
          >
            <Camera size={13} className="text-slate-400" />
            Cambiar foto
          </button>
        )}
        {onOpenSignatureSettings && (
          <button
            onClick={() => {
              onOpenSignatureSettings();
              close();
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors"
          >
            <PenLine size={13} className="text-slate-400" />
            Mi firma y timbre
          </button>
        )}
        <button
          disabled={loggingOut}
          onClick={onLogout}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 rounded-md transition-colors"
        >
          <LogOut size={13} className="text-red-500" />
          {loggingOut ? 'Guardando…' : 'Cerrar sesión'}
        </button>
      </div>
    </div>
  );
}
