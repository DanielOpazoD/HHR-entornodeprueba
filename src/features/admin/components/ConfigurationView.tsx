import React, { Suspense, useRef } from 'react';
import {
  Bandage,
  Bot,
  Files,
  Puzzle,
  ShieldCheck,
  Settings2,
  SlidersHorizontal,
  Stethoscope,
  ToggleRight,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useActiveFeature } from '@/hooks/useActiveFeature';
import { useTableConfig } from '@/context/TableConfigContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { AccessRestricted } from './internal/AccessRestricted';
import { AdminTabsShell } from './internal/AdminTabsShell';
import { CensusSwitchSetting } from './CensusSwitchSetting';
import { ClinicalAIProviderRoutingPanel } from './ClinicalAIProviderRoutingPanel';
import { SettingsTableTab } from '@/features/admin/components/SettingsModalTabs';
import { TreatingPhysiciansSettings } from './TreatingPhysiciansSettings';
import {
  VitalSignsColorsSetting,
  VitalSignsVisualRangesSettings,
} from './VitalSignsVisualRangesSettings';
import { canAccessAppModuleRoute, isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { isTransferPaperworkEnabled, TransferPaperworkSettingsPanel } from '@/features/census';

export const CensusNursingScalesSetting: React.FC = () => (
  <CensusSwitchSetting
    switchKey="nursingScalesVisible"
    icon={<Bandage size={16} aria-hidden="true" />}
    title="Braden y Downton en el censo diario"
    description="Para todos los usuarios. Apagado oculta ambas escalas y el botón de escalas por reaplicar; CUDYR sigue visible."
    label="Mostrar Braden y Downton en el censo diario"
  />
);

const EloisaExtensionPolicyPanel = React.lazy(() =>
  import('./EloisaExtensionPolicyPanel').then(mod => ({
    default: mod.EloisaExtensionPolicyPanel,
  }))
);

const ActiveFeaturesPanel = React.lazy(() =>
  import('./ActiveFeaturesPanel').then(mod => ({
    default: mod.ActiveFeaturesPanel,
  }))
);

const NetworkSecurityPanel = React.lazy(() =>
  import('./NetworkSecurityPanel').then(mod => ({ default: mod.NetworkSecurityPanel }))
);

/**
 * Configuración clínica y del sistema: apariencia del censo, médicos tratantes, formularios de
 * traslado, proveedores IA y política de la extensión Eloísa.
 * Usuarios y permisos tiene ahora su propia sección principal en la barra lateral.
 */
export const ConfigurationView: React.FC = () => {
  const { role } = useAuth();
  const transferPaperworkFeatureEnabled = useActiveFeature('transferPaperwork');
  const { confirm } = useConfirmDialog();
  const { notify } = useNotification();
  const {
    config,
    exportConfig,
    importConfig,
    resetToDefaults,
    isEditMode,
    setEditMode,
    updatePageMargin,
  } = useTableConfig();
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!canAccessAppModuleRoute({ role, module: 'CONFIGURATION' })) {
    return <AccessRestricted />;
  }

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      try {
        await importConfig(file);
        notify({
          type: 'success',
          title: 'Configuración importada',
          message: 'La configuración se aplicó correctamente.',
        });
      } catch {
        notify({
          type: 'error',
          title: 'Importación inválida',
          message: 'El archivo no se pudo procesar.',
        });
      }
      event.target.value = '';
    }
  };

  const handleReset = async () => {
    const confirmed = await confirm({
      title: 'Resetear configuración de columnas',
      message: '¿Está seguro de resetear la configuración de columnas a valores por defecto?',
      confirmText: 'Resetear',
      cancelText: 'Cancelar',
      variant: 'warning',
    });
    if (confirmed) {
      resetToDefaults();
    }
  };

  return (
    <AdminTabsShell
      title="Censo y clínica"
      icon={Settings2}
      tabs={[
        {
          id: 'APPEARANCE',
          label: 'Apariencia y censo',
          icon: SlidersHorizontal,
          content: (
            <div className="space-y-4">
              <CensusNursingScalesSetting />
              <VitalSignsColorsSetting />
              <SettingsTableTab
                pageMargin={config.pageMargin}
                exportConfig={exportConfig}
                fileInputRef={fileInputRef}
                handleFileChange={handleFileChange}
                handleImportClick={handleImportClick}
                handleReset={handleReset}
                isEditMode={isEditMode}
                setEditMode={setEditMode}
                updatePageMargin={updatePageMargin}
              />
              <VitalSignsVisualRangesSettings />
            </div>
          ),
        },
        {
          id: 'PHYSICIANS',
          label: 'Médicos',
          icon: Stethoscope,
          content: <TreatingPhysiciansSettings />,
        },
        ...(isAdminAppRole(role) &&
        transferPaperworkFeatureEnabled &&
        isTransferPaperworkEnabled(undefined, role)
          ? [
              {
                id: 'TRANSFER_PAPERWORK',
                label: 'Formularios de traslado',
                icon: Files,
                content: (
                  <Suspense
                    fallback={<p className="p-4 text-xs text-slate-500">Cargando formularios…</p>}
                  >
                    <TransferPaperworkSettingsPanel />
                  </Suspense>
                ),
              },
            ]
          : []),
        {
          id: 'AI_PROVIDERS',
          label: 'IA',
          icon: Bot,
          content: <ClinicalAIProviderRoutingPanel />,
        },
        ...(isAdminAppRole(role)
          ? [
              {
                id: 'NETWORK_SECURITY',
                label: 'Seguridad',
                icon: ShieldCheck,
                content: (
                  <Suspense
                    fallback={<p className="p-4 text-xs text-slate-500">Cargando seguridad…</p>}
                  >
                    <NetworkSecurityPanel />
                  </Suspense>
                ),
              },
              {
                id: 'ACTIVE_FEATURES',
                label: 'Funciones activas',
                icon: ToggleRight,
                content: (
                  <Suspense
                    fallback={<p className="p-4 text-xs text-slate-500">Cargando módulos…</p>}
                  >
                    <ActiveFeaturesPanel />
                  </Suspense>
                ),
              },
              {
                id: 'ELOISA_EXTENSION',
                label: 'Extensión Eloísa',
                icon: Puzzle,
                content: (
                  <Suspense
                    fallback={
                      <p className="p-4 text-xs text-slate-500">Cargando política de extensión…</p>
                    }
                  >
                    <EloisaExtensionPolicyPanel />
                  </Suspense>
                ),
              },
            ]
          : []),
      ]}
    />
  );
};
