// HHR can consult Eloísa and open a chart. Only Eloísa may initiate clinical writes.
// New commands must be reviewed here and in the extension's worker independently.
const allowed = new Set([
  'HHR_RAYEN_EXTENSION_HEALTH_REQUEST',
  'HHR_RAYEN_EXTENSION_POLICY_SYNC',
  // eslint-disable-next-line no-restricted-syntax -- Outbound permission only. Session observers use onSessionChange.
  'HHR_RAYEN_SESSION_CHANGED',
  'HHR_RAYEN_CONNECTION_REPAIR_REQUEST',
  'HHR_RAYEN_GC_CONNECT_REQUEST',
  'HHR_RAYEN_OPEN_ENCOUNTER_REQUEST',
  'HHR_RAYEN_REQUEST_SYNC_BUNDLE',
  'HHR_RAYEN_CANCEL_SYNC_BUNDLE',
  'HHR_RAYEN_EGRESO_LOOKUP_REQUEST',
  'HHR_RAYEN_DEVICE_REPORT_REQUEST',
  'HHR_RAYEN_SCALES_REPORT_REQUEST',
  'HHR_RAYEN_HISTORY_SCALES_REQUEST',
  'HHR_RAYEN_FLUID_BALANCE_REQUEST',
  'HHR_RAYEN_CUDYR_CATEGORIES_REQUEST',
  'HHR_RAYEN_MONTHLY_CUDYR_REPORT_REQUEST',
  'HHR_RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST',
  'HHR_RAYEN_CLINICAL_PANEL_REQUEST',
  'HHR_RAYEN_PATIENT_FLOW_REQUEST',
  'HHR_RAYEN_PATIENT_DOCUMENT_OPEN_REQUEST',
  'HHR_RAYEN_STATISTICAL_DISCHARGE_DOWNLOAD_REQUEST',
  'HHR_RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_REQUEST',
  'HHR_RAYEN_AUDIT_DOCUMENTS_REQUEST',
  'HHR_RAYEN_AUDIT_DOCUMENTS_CANCEL',
  'HHR_RAYEN_SYSLAB_STATUS_REQUEST',
  'HHR_RAYEN_SYSLAB_LOGIN_OPEN_REQUEST',
  'HHR_RAYEN_SYSLAB_SEARCH_REQUEST',
  'HHR_RAYEN_SYSLAB_DETAILS_REQUEST',
  'HHR_RAYEN_SYSLAB_PDF_REQUEST',
  'HHR_RAYEN_SYSLAB_PDF_BUNDLE_REQUEST',
  'HHR_EXALAB_CONNECT_REQUEST',
  'HHR_EXALAB_AUTO_CONNECT',
  'HHR_EXALAB_FORGET',
  'HHR_EXALAB_SESSION_STATUS',
  'HHR_CHECKLIST_RESPONSE',
  'HHR_NURSING_HANDOFF_LINK_RESULT',
]);
const operations = new Map([
  [
    'HHR_RAYEN_CLINICAL_ACTION_REQUEST',
    ['prescription', 'list', 'detail', 'attachment', 'urgency', 'dau'],
  ],
  ['HHR_RAYEN_EPICRISIS_DOWNLOAD_REQUEST', ['list', 'download']],
]);

export function postExtensionMessage(message: Record<string, unknown> & { type: string }) {
  const { type, operation } = message;
  const permitted =
    operation === undefined
      ? allowed.has(type)
      : typeof operation === 'string' && operations.get(type)?.includes(operation);
  if (!permitted || 'action' in message) throw new Error('HHR solo puede consultar Eloísa.');
  window.postMessage(message, window.location.origin);
}
