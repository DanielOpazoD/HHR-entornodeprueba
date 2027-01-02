import {
  subscribeToBridgeMessage,
  type BridgeMessage,
} from '@/services/transport/extensionRequestChannel';
import { postExtensionMessage } from '@/services/transport/postExtensionMessage';
import { useEffect } from 'react';
import type { AuthContextType } from '@/context/AuthContext';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import type { ExtensionChecklistRequest } from '@/features/clinical-library/services/checklistService';

export function useClinicalChecklistBridge(auth: AuthContextType) {
  const uid = auth.isAuthorizedSession ? auth.authorizedUser?.uid : undefined;
  useEffect(() => {
    if (!uid) return;
    let active = true;
    async function serve(data: BridgeMessage) {
      const requestId = data.requestId;
      const request = data.request as { action?: unknown; uid?: unknown } | undefined;
      if (
        typeof requestId !== 'string' ||
        requestId.length !== 36 ||
        !['templates', 'apply'].includes(String(request?.action ?? ''))
      )
        return;
      const reply = (result: object) =>
        postExtensionMessage({ type: 'HHR_CHECKLIST_RESPONSE', requestId, ...result });
      const sameUser = () => active && defaultAuthRuntime.getCurrentUser()?.uid === uid;
      try {
        await defaultAuthRuntime.ready;
        if (!sameUser() || (request?.action === 'apply' && request.uid !== uid))
          throw new Error('Cambió la sesión de HHR.');
        const { clinicalChecklist } =
          await import('@/features/clinical-library/services/checklistService');
        if (!sameUser()) throw new Error('Cambió la sesión de HHR.');
        const result = await clinicalChecklist(request as ExtensionChecklistRequest);
        if (sameUser()) reply({ data: result });
      } catch (error) {
        if (active)
          reply({
            error: error instanceof Error ? error.message : 'HHR no confirmó la operación.',
          });
      }
    }
    document.documentElement.setAttribute('data-hhr-checklists-ready', '');
    const unsubscribe = subscribeToBridgeMessage('HHR_CHECKLIST_REQUEST', data => {
      void serve(data);
    });
    return () => {
      active = false;
      document.documentElement.removeAttribute('data-hhr-checklists-ready');
      unsubscribe();
    };
  }, [uid]);
}
