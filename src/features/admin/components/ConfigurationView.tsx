import React, { Suspense, useRef } from 'react';
import {
  Bot,
  Files,
  Puzzle,
  QrCode,
  Settings2,
  SlidersHorizontal,
  Stethoscope,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useTableConfig } from '@/context/TableConfigContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { AccessRestricted } from './internal/AccessRestricted';
import { AdminTabsShell } from './internal/AdminTabsShell';
import { ClinicalAIProviderRoutingPanel } from './ClinicalAIProviderRoutingPanel';
import { SettingsTableTab } from '@/features/admin/components/SettingsModalTabs';
import { TreatingPhysiciansSettings } from './TreatingPhysiciansSettings';
import { VitalSignsVisualRangesSettings } from './VitalSignsVisualRangesSettings';
import { CensusNursingScalesSetting } from './CensusNursingScalesSetting';
import { canAccessAppModuleRoute, isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { isTransferPaperworkEnabled, TransferPaperworkSettingsPanel } from '@/features/census';

const EloisaExtensionPolicyPanel = React.lazy(() =>
  import('./EloisaExtensionPolicyPanel').then(mod => ({
    default: mod.EloisaExtensionPolicyPanel,
  }))
);

interface ConfigurationViewProps {
  /** Optional embedded content for Recetas (QR/PIN), injected from app-shell to preserve feature boundaries. */
  prescriptionsConfigContent?: React.ReactNode;
}

/**
 * Configuración clínica y del sistema: apariencia del censo, médicos tratantes, formularios de
 * traslado, configuración de recetas (QR/PIN) y proveedores IA.
 * Usuarios y permisos tiene ahora su propia sección principal en la barra lateral.
 */
export const ConfigurationView: React.FC<ConfigurationViewProps> = ({
  prescriptionsConfigContent,
}) => {
  const { role } = useAuth();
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
        ...(isAdminAppRole(role) && isTransferPaperworkEnabled()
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
        ...(prescriptionsConfigContent
          ? [
              {
                id: 'PRESCRIPTIONS_CONFIG',
                label: 'Recetas (QR/PIN)',
                icon: QrCode,
                content: (
                  <Suspense
                    fallback={
                      <p className="p-4 text-xs text-slate-500">
                        Cargando configuración de recetas…
                      </p>
                    }
                  >
                    {prescriptionsConfigContent}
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
