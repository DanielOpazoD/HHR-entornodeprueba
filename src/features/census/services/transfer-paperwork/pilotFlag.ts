import { isActiveFeatureEnabledForRole } from '@/shared/access/activeFeaturesPolicy';
import { getActiveFeaturesPolicySnapshot } from '@/services/storage/activeFeaturesStore';

const pilotHosts = new Set([
  'hhr-hospitalizados.app',
  'testinghhr.netlify.app',
  'hhr-entorno-prueba.netlify.app',
  'localhost',
  '127.0.0.1',
  '[::1]',
]);

export const isTransferPaperworkEnabled = (
  hostname = globalThis.location?.hostname,
  role?: string
) =>
  import.meta.env.VITE_TRANSFER_PAPERWORK_PILOT === 'true' &&
  pilotHosts.has(hostname) &&
  isActiveFeatureEnabledForRole(getActiveFeaturesPolicySnapshot(), 'transferPaperwork', role);
