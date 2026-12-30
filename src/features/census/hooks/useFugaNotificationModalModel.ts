import { useMemo, useRef, useState } from 'react';

import { useAuth } from '@/context/AuthContext';
import { useDailyRecordStaff } from '@/context/DailyRecordContext';
import { useUI } from '@/context/UIContext';
import { resolveShiftNurseSignature } from '@/services/staff/dailyRecordStaffing';
import { sendFugaNotification } from '@/features/census/services/fugaNotificationService';
import {
  buildDefaultFugaAutomaticMessage,
  resolveFugaRecipients,
  validateFugaNotificationRequest,
} from '@/features/census/domain/fugaNotificationPolicy';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import type { DischargeData } from '@/types/domain/movements';
import type { FugaSessionInvalidationReason } from '@/features/census/components/fugaNotificationHostStore';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { canManageFugaNotification } from '@/shared/access/operationalAccessPolicy';

interface UseFugaNotificationModalModelParams {
  isOpen: boolean;
  onClose: () => void;
  dischargeItem: DischargeData;
  recordDate: string;
  nursesSignatureOverride?: string;
  invalidationReason?: FugaSessionInvalidationReason;
}

export const useFugaNotificationModalModel = ({
  isOpen,
  onClose,
  dischargeItem,
  recordDate,
  nursesSignatureOverride,
  invalidationReason = null,
}: UseFugaNotificationModalModelParams) => {
  const { role } = useAuth();
  const staffRecord = useDailyRecordStaff();
  const { confirm } = useUI();
  const nursesSignature = useMemo(
    () =>
      nursesSignatureOverride !== undefined
        ? nursesSignatureOverride
        : resolveShiftNurseSignature(staffRecord || undefined, 'night'),
    [nursesSignatureOverride, staffRecord]
  );
  const specialty = String(dischargeItem.specialty || '');
  const isAdminUser = canManageFugaNotification(role);
  const [manualRecipients, setManualRecipients] = useState('');
  const [testMode, setTestMode] = useState(false);
  const [testRecipient, setTestRecipient] = useState('');
  const [note, setNote] = useState('');
  const [generatedBaseMessage, setGeneratedBaseMessage] = useState('');
  const [automaticMessage, setAutomaticMessage] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sendInFlightRef = useRef(false);

  const latestGeneratedMessage = useMemo(
    () =>
      buildDefaultFugaAutomaticMessage({
        patientName: dischargeItem.patientName,
        rut: dischargeItem.rut,
        diagnosis: dischargeItem.diagnosis,
        bedName: dischargeItem.bedName,
        specialty,
        recordDateLabel: formatDateDDMMYYYY(dischargeItem.movementDate || recordDate),
        time: dischargeItem.time,
      }),
    [
      dischargeItem.bedName,
      dischargeItem.diagnosis,
      dischargeItem.movementDate,
      dischargeItem.patientName,
      dischargeItem.rut,
      dischargeItem.time,
      recordDate,
      specialty,
    ]
  );

  // Key full draft reset on stable open/episode identity so background Firestore refreshes
  // never wipe user edits while the modal is open or minimized.
  const sessionChanged = useChangedOnRender([isOpen, dischargeItem.id]);
  if (sessionChanged && isOpen) {
    setGeneratedBaseMessage(latestGeneratedMessage);
    setAutomaticMessage(latestGeneratedMessage);
    setManualRecipients('');
    setTestMode(false);
    setTestRecipient('');
    setNote('');
    setError(null);
  } else if (
    isOpen &&
    latestGeneratedMessage !== generatedBaseMessage &&
    automaticMessage === generatedBaseMessage
  ) {
    // Source fields changed (e.g. corrected departure time) while untouched: keep generated text fresh.
    setGeneratedBaseMessage(latestGeneratedMessage);
    setAutomaticMessage(latestGeneratedMessage);
  }

  const hasStaleSourceUpdate =
    isOpen &&
    latestGeneratedMessage !== generatedBaseMessage &&
    automaticMessage !== generatedBaseMessage;

  const applyLatestAutomaticMessage = () => {
    setGeneratedBaseMessage(latestGeneratedMessage);
    setAutomaticMessage(latestGeneratedMessage);
  };

  const isDirty =
    automaticMessage !== generatedBaseMessage ||
    Boolean(manualRecipients.trim() || note.trim() || testMode || testRecipient.trim());

  const resolvedRecipients = useMemo(
    () =>
      resolveFugaRecipients({
        specialty,
        manualRecipientsInput: manualRecipients,
        testMode: isAdminUser ? testMode : false,
        testRecipient,
      }),
    [isAdminUser, manualRecipients, specialty, testMode, testRecipient]
  );

  const validation = useMemo(
    () =>
      validateFugaNotificationRequest({
        automaticMessage,
        resolvedRecipients,
        requireAutomaticRecipients: false,
      }),
    [automaticMessage, resolvedRecipients]
  );

  const handleSend = async () => {
    if (sendInFlightRef.current || isSending) return;
    setError(null);

    if (invalidationReason) {
      setError(
        invalidationReason === 'deleted'
          ? 'Este egreso fue eliminado del censo. No se puede enviar la notificación de fuga.'
          : 'Este egreso ya no está clasificado como Fuga. No se puede enviar la notificación.'
      );
      return;
    }

    if (!validation.isValid) {
      setError(validation.error || 'No se pudo validar la notificación.');
      return;
    }

    sendInFlightRef.current = true;
    try {
      const isConfirmed = await confirm({
        title: 'Confirmar envío de fuga',
        message: `Se enviará la notificación a: ${resolvedRecipients.displayLabel}${resolvedRecipients.mode === 'test' ? ' (modo prueba)' : ''}.`,
        confirmText: 'Enviar',
        cancelText: 'Cancelar',
        variant: 'info',
      });

      if (!isConfirmed) {
        return;
      }

      setIsSending(true);

      await sendFugaNotification({
        patientName: dischargeItem.patientName,
        rut: dischargeItem.rut,
        diagnosis: dischargeItem.diagnosis,
        bedName: dischargeItem.bedName,
        specialty,
        recordDate: dischargeItem.movementDate || recordDate,
        time: dischargeItem.time,
        nursesSignature,
        automaticMessage: automaticMessage.trim(),
        note: note.trim() || undefined,
        recipients:
          resolvedRecipients.mode === 'automatic' ? undefined : resolvedRecipients.recipients,
        testMode: resolvedRecipients.mode === 'test',
        testRecipient:
          resolvedRecipients.mode === 'test' ? resolvedRecipients.recipients[0] : undefined,
      });

      onClose();
      setManualRecipients('');
      setNote('');
      setTestMode(false);
      setTestRecipient('');
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : 'No se pudo enviar el correo.'
      );
    } finally {
      sendInFlightRef.current = false;
      setIsSending(false);
    }
  };

  return {
    isAdminUser,
    specialty,
    manualRecipients,
    testMode,
    testRecipient,
    note,
    automaticMessage,
    hasStaleSourceUpdate,
    isDirty,
    isSending,
    error,
    resolvedRecipients,
    isPsychiatry: resolvedRecipients.usesAutomaticPsychiatryRecipients,
    hasInvalidEmails: validation.hasInvalidEmails,
    setManualRecipients,
    setTestMode,
    setTestRecipient,
    setNote,
    setAutomaticMessage,
    applyLatestAutomaticMessage,
    handleSend,
  };
};
