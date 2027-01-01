import type { EmailStatus } from './types';

interface SaveButtonUiStateInput {
  isBusy: boolean;
  variant: 'census' | 'handoff';
}

interface SaveButtonUiState {
  label: string;
  buttonClassName: string;
  iconKind: 'loading' | 'default';
  widthClassName: string;
}

export const resolveSaveButtonUiState = ({
  isBusy,
  variant,
}: SaveButtonUiStateInput): SaveButtonUiState => {
  if (isBusy) {
    return {
      label: variant === 'handoff' ? 'Generando PDF…' : 'Descargando…',
      buttonClassName:
        variant === 'handoff'
          ? 'bg-slate-100 text-slate-400 border-slate-200'
          : 'border border-slate-200 bg-slate-50 text-slate-600',
      iconKind: 'loading',
      widthClassName: variant === 'handoff' ? 'min-w-[40px]' : 'w-[34px]',
    };
  }

  return {
    label: variant === 'handoff' ? 'Imprimir PDF' : 'Descargar Excel',
    buttonClassName:
      variant === 'handoff'
        ? 'bg-primary text-white hover:bg-primary-hover shadow-sm'
        : 'border border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50',
    iconKind: 'default',
    widthClassName: variant === 'handoff' ? 'min-w-[40px]' : 'w-[34px]',
  };
};

interface EmailButtonUiStateInput {
  status: EmailStatus;
  errorMessage?: string | null;
}

interface EmailButtonUiState {
  label: string;
  title: string;
  buttonClassName: string;
  widthClassName: string;
}

export const resolveEmailButtonUiState = ({
  status,
  errorMessage,
}: EmailButtonUiStateInput): EmailButtonUiState => {
  if (status === 'loading') {
    return {
      label: 'Enviando…',
      title: 'Enviar censo',
      buttonClassName: 'bg-primary text-white opacity-70 cursor-not-allowed',
      widthClassName: 'min-w-[116px]',
    };
  }

  if (status === 'success') {
    return {
      label: 'Enviado',
      title: 'Enviar censo',
      buttonClassName: 'bg-teal-700 text-white shadow-inner',
      widthClassName: 'min-w-[116px]',
    };
  }

  if (status === 'error') {
    return {
      label: 'Enviar censo',
      title: errorMessage || 'Ocurrió un error al enviar el correo',
      buttonClassName: 'bg-red-600 text-white hover:bg-red-700',
      widthClassName: 'min-w-[116px]',
    };
  }

  return {
    label: 'Enviar censo',
    title: 'Enviar censo',
    buttonClassName: 'bg-teal-700 text-white hover:bg-teal-800',
    widthClassName: 'min-w-[116px]',
  };
};
