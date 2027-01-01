import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Users } from 'lucide-react';
import {
  deleteUserHealthSnapshot,
  reopenSystemHealthIncident,
  resolveSystemHealthIncident,
  subscribeToSystemHealth,
  subscribeToSystemHealthIncidentResolutions,
  type SystemHealthIncidentResolutionState,
  type UserHealthStatus,
} from '@/services/admin/healthService';
import { useAuth } from '@/context/AuthContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { downloadBlob } from '@/utils/downloadBlob';
import { SystemHealthIncidentDetailPanel } from './SystemHealthIncidentDetailPanel';
import { SystemHealthIncidentQueue } from './SystemHealthIncidentQueue';
import { SystemHealthSyncConvergencePanel } from './SystemHealthSyncConvergencePanel';
import { SystemHealthTriageToolbar } from './SystemHealthTriageToolbar';
import { buildSystemHealthSyncConvergencePanelModel } from './systemHealthSyncConvergenceModel';
import { useLatestRef } from '@/hooks/useLatestRef';
import {
  buildSystemHealthTriageModel,
  exportSystemHealthIncidentsCsv,
  shiftSystemHealthSelectedDate,
  type SystemHealthDateRange,
  type SystemHealthEventTypeFilter,
  type SystemHealthIncidentRow,
  type SystemHealthSeverityFilter,
} from './systemHealthIncidentUtils';
import {
  buildReopenedIncidentResolution,
  buildResolvedIncidentResolution,
} from './systemHealthResolutionState';
import {
  runClearSystemHealthUserWindowAction,
  runResolveVisibleSystemHealthIncidentsAction,
} from './systemHealthUserWindowActions';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { canUseAdminMaintenanceActions } from '@/shared/access/operationalAccessPolicy';

const isDocumentVisible = () =>
  typeof document === 'undefined' || document.visibilityState === 'visible';

/**
 * Releases live Firestore subscriptions while the tab is hidden and re-subscribes on return.
 */
export const useVisibleSubscription = (subscribe: () => () => void): void => {
  const [visible, setVisible] = useState(isDocumentVisible);
  const subscribeRef = useLatestRef(subscribe);

  useEffect(() => {
    const sync = () => setVisible(isDocumentVisible());
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  useEffect(() => {
    if (!visible) return;
    return subscribeRef.current();
  }, [subscribeRef, visible]);
};

const todayInputValue = () => getTodayISO();

export const SystemHealthDashboard = () => {
  const { currentUser, role } = useAuth();
  const { confirm } = useConfirmDialog();
  const { success, error } = useNotification();
  const [stats, setStats] = useState<UserHealthStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [dateRange, setDateRange] = useState<SystemHealthDateRange>('last24h');
  const [selectedDate, setSelectedDate] = useState(todayInputValue);
  const [severity, setSeverity] = useState<SystemHealthSeverityFilter>('all');
  const [eventType, setEventType] = useState<SystemHealthEventTypeFilter>('all');
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [selectedResolutionKey, setSelectedResolutionKey] = useState<string | null>(null);
  const [deletingUid, setDeletingUid] = useState<string | null>(null);
  const [resolutionState, setResolutionState] = useState<SystemHealthIncidentResolutionState>({});

  useVisibleSubscription(() =>
    subscribeToSystemHealth(data => {
      setStats(data);
      setLoading(false);
    })
  );

  useVisibleSubscription(() => subscribeToSystemHealthIncidentResolutions(setResolutionState));

  const triageModel = useMemo(
    () =>
      buildSystemHealthTriageModel(stats, {
        selectedUid,
        resolutionState,
        filters: {
          searchTerm,
          dateRange,
          selectedDate,
          severity,
          eventType,
        },
      }),
    [dateRange, eventType, resolutionState, searchTerm, selectedDate, selectedUid, severity, stats]
  );
  const { filteredUsers, selectedUser, selectedIncidents, incidentQueue } = triageModel;
  const syncConvergenceModel = useMemo(
    () => buildSystemHealthSyncConvergencePanelModel(filteredUsers),
    [filteredUsers]
  );
  const canManageSystemHealthOperations = canUseAdminMaintenanceActions(role);

  const formatOperationError = (operationError: unknown): string =>
    operationError instanceof Error && operationError.message.trim()
      ? operationError.message
      : 'Intenta nuevamente en unos instantes.';

  const notifyAdminOnlyAction = () => {
    error('Acción restringida', 'Requiere perfil administrador.');
  };

  const orderedSelectedIncidents = useMemo(() => {
    if (!selectedResolutionKey) return selectedIncidents;
    return [...selectedIncidents].sort((a, b) => {
      if (a.resolutionKey === selectedResolutionKey) return -1;
      if (b.resolutionKey === selectedResolutionKey) return 1;
      return 0;
    });
  }, [selectedIncidents, selectedResolutionKey]);

  // A selection that the filters hide moves to the first visible user or incident.
  if (useChangedOnRender([filteredUsers, selectedUid])) {
    if (!selectedUid && filteredUsers[0]) {
      setSelectedUid(filteredUsers[0].uid);
    } else if (selectedUid && !filteredUsers.some(user => user.uid === selectedUid)) {
      setSelectedUid(filteredUsers[0]?.uid || null);
      setSelectedResolutionKey(null);
    }
  }

  if (useChangedOnRender([filteredUsers, incidentQueue, selectedResolutionKey])) {
    if (!selectedResolutionKey && incidentQueue[0]) {
      setSelectedResolutionKey(incidentQueue[0].resolutionKey);
      setSelectedUid(incidentQueue[0].userUid);
    } else if (
      selectedResolutionKey &&
      !incidentQueue.some(incident => incident.resolutionKey === selectedResolutionKey)
    ) {
      setSelectedResolutionKey(incidentQueue[0]?.resolutionKey || null);
      setSelectedUid(incidentQueue[0]?.userUid || filteredUsers[0]?.uid || null);
    }
  }

  const handleDeleteSnapshot = async (user: UserHealthStatus) => {
    if (!canManageSystemHealthOperations) {
      notifyAdminOnlyAction();
      return;
    }

    const confirmed = await confirm({
      title: 'Borrar registro de salud',
      message: `Se eliminará el registro operativo de ${user.displayName}. Si el usuario sigue activo, volverá a reportar en el próximo ciclo.`,
      confirmText: 'Borrar',
      cancelText: 'Cancelar',
      variant: 'danger',
    });

    if (!confirmed) return;

    setDeletingUid(user.uid);
    try {
      await deleteUserHealthSnapshot(user.uid);
      success('Registro de salud borrado', user.email);
      if (selectedUid === user.uid) {
        setSelectedUid(null);
        setSelectedResolutionKey(null);
      }
    } catch (deleteError) {
      error('No se pudo borrar el registro de salud', formatOperationError(deleteError));
    } finally {
      setDeletingUid(null);
    }
  };

  const handleClearUserWindow = async (
    user: UserHealthStatus,
    incidents: SystemHealthIncidentRow[]
  ) => {
    if (!canManageSystemHealthOperations) {
      notifyAdminOnlyAction();
      return;
    }

    await runClearSystemHealthUserWindowAction({
      user,
      incidents,
      actor: buildResolutionActor(),
      confirm,
      resolveIncident: resolveSystemHealthIncident,
      deleteSnapshot: deleteUserHealthSnapshot,
      setDeletingUid,
      setResolutionState,
      onClearSelection: () => {
        if (selectedUid === user.uid) {
          setSelectedUid(null);
          setSelectedResolutionKey(null);
        }
      },
      onSuccess: clearedUser => success('Usuario limpiado desde ahora', clearedUser.email),
      onError: clearError =>
        error('No se pudo limpiar el usuario', formatOperationError(clearError)),
    });
  };

  const buildResolutionActor = () => ({
    uid: currentUser?.uid,
    email: currentUser?.email,
    displayName: currentUser?.displayName,
  });

  const handleResolveIncident = async (resolutionKey: string, note?: string) => {
    if (!canManageSystemHealthOperations) {
      notifyAdminOnlyAction();
      return;
    }

    const resolvedAt = new Date().toISOString();
    const actor = buildResolutionActor();
    let previousResolutionState: SystemHealthIncidentResolutionState | null = null;
    setResolutionState(current => {
      previousResolutionState = current;
      return {
        ...current,
        [resolutionKey]: buildResolvedIncidentResolution({
          resolutionKey,
          previous: current,
          resolvedAt,
          actor,
          note,
        }),
      };
    });

    try {
      await resolveSystemHealthIncident({
        resolutionKey,
        resolvedAt,
        actor,
        note,
      });
      success('Incidente marcado como resuelto', resolutionKey);
    } catch (resolveError) {
      if (previousResolutionState) {
        setResolutionState(previousResolutionState);
      }
      error('No se pudo resolver el incidente', formatOperationError(resolveError));
    }
  };

  const handleReopenIncident = async (resolutionKey: string) => {
    if (!canManageSystemHealthOperations) {
      notifyAdminOnlyAction();
      return;
    }

    const reopenedAt = new Date().toISOString();
    const actor = buildResolutionActor();
    let previousResolutionState: SystemHealthIncidentResolutionState | null = null;
    setResolutionState(current => {
      previousResolutionState = current;
      return {
        ...current,
        [resolutionKey]: buildReopenedIncidentResolution({
          resolutionKey,
          previous: current,
          reopenedAt,
          actor,
        }),
      };
    });

    try {
      await reopenSystemHealthIncident({
        resolutionKey,
        reopenedAt,
        actor,
      });
      success('Incidente reabierto', resolutionKey);
    } catch (reopenError) {
      if (previousResolutionState) {
        setResolutionState(previousResolutionState);
      }
      error('No se pudo reabrir el incidente', formatOperationError(reopenError));
    }
  };

  const handleResolveVisibleIncidents = async () => {
    if (!canManageSystemHealthOperations) {
      notifyAdminOnlyAction();
      return;
    }

    await runResolveVisibleSystemHealthIncidentsAction({
      incidents: incidentQueue,
      actor: buildResolutionActor(),
      resolveIncident: resolveSystemHealthIncident,
      setResolutionState,
      onSuccess: count => success('Incidentes visibles marcados como resueltos', String(count)),
      onError: resolveError =>
        error(
          'No se pudieron resolver los incidentes visibles',
          formatOperationError(resolveError)
        ),
    });
  };

  const handleExportCsv = () => {
    const csv = exportSystemHealthIncidentsCsv(incidentQueue);
    downloadBlob(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      `salud-usuarios-${selectedDate}.csv`
    );
  };

  return (
    <div className="space-y-4">
      <SystemHealthTriageToolbar
        searchTerm={searchTerm}
        dateRange={dateRange}
        selectedDate={selectedDate}
        severity={severity}
        eventType={eventType}
        onSearchTermChange={setSearchTerm}
        onDateRangeChange={setDateRange}
        onSelectedDateChange={setSelectedDate}
        onSeverityChange={setSeverity}
        onEventTypeChange={setEventType}
        onShiftDate={deltaDays =>
          setSelectedDate(currentDate => shiftSystemHealthSelectedDate(currentDate, deltaDays))
        }
      />

      {loading ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-white py-16">
          <RefreshCw className="mb-3 animate-spin text-teal-600" size={24} />
          <p className="text-xs font-medium text-slate-500">Cargando estado de equipos…</p>
        </div>
      ) : filteredUsers.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-10 text-slate-500">
          <Users size={28} className="mb-2.5 text-slate-300" />
          <p className="text-sm font-medium">No hay datos de salud disponibles.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <SystemHealthSyncConvergencePanel model={syncConvergenceModel} />

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_410px]">
            <SystemHealthIncidentQueue
              incidents={incidentQueue}
              selectedResolutionKey={selectedResolutionKey}
              onSelectIncident={incident => {
                setSelectedUid(incident.userUid);
                setSelectedResolutionKey(incident.resolutionKey);
              }}
              onExportCsv={handleExportCsv}
              onResolveVisibleIncidents={handleResolveVisibleIncidents}
              canManageSystemHealthOperations={canManageSystemHealthOperations}
            />

            <div className="xl:sticky xl:top-20 xl:self-start">
              <SystemHealthIncidentDetailPanel
                user={selectedUser}
                incidents={orderedSelectedIncidents}
                onDeleteSnapshot={handleDeleteSnapshot}
                onClearUserWindow={handleClearUserWindow}
                onResolveIncident={handleResolveIncident}
                onReopenIncident={handleReopenIncident}
                deleting={deletingUid === selectedUser?.uid}
                canManageSystemHealthOperations={canManageSystemHealthOperations}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
