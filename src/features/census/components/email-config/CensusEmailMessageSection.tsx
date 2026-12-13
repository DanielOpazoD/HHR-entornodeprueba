import React from 'react';
import { MessageSquare, RefreshCw } from 'lucide-react';
import { ModalSection } from '@/components/shared/BaseModal';

interface CensusEmailMessageSectionProps {
  message: string;
  onMessageChange: (message: string) => void;
  onResetMessage: () => void;
}

export const CensusEmailMessageSection: React.FC<CensusEmailMessageSectionProps> = ({
  message,
  onMessageChange,
  onResetMessage,
}) => (
  <ModalSection
    title="Mensaje"
    icon={<MessageSquare size={16} className="text-teal-700" />}
    className="flex-1 flex flex-col p-3"
  >
    <div className="flex-1 flex flex-col space-y-1.5">
      <textarea
        aria-label="Mensaje del correo"
        value={message}
        onChange={event => onMessageChange(event.target.value)}
        rows={8}
        className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-[11px] focus:outline-none focus:ring-2 focus:border-teal-600 focus:ring-teal-600/30 bg-white flex-1 min-h-[150px] lg:min-h-[210px]"
        placeholder="Escribe el mensaje aquí…"
      />
      <div className="flex justify-end pt-0.5">
        <button
          onClick={onResetMessage}
          className="flex items-center gap-1 text-[11px] text-teal-700 hover:text-teal-900 font-semibold transition-colors"
        >
          <RefreshCw size={10} /> Restablecer
        </button>
      </div>
    </div>
  </ModalSection>
);
