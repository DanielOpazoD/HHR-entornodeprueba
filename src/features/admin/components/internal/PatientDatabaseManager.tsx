import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import { Search, UploadCloud, AlertTriangle } from 'lucide-react';
import { PatientMasterRepository } from '@/services/repositories/PatientMasterRepository';
import type { MasterPatient } from '@/types/domain/patientMaster';
import { usePatientAnalysis } from '@/features/admin/hooks/usePatientAnalysis';
import { PatientExplorer } from './PatientExplorer';
import { SyncPanel } from './SyncPanel';
import { ConflictPanel } from './ConflictPanel';
import { PatientDetailModal } from './PatientDetailModal';
import clsx from 'clsx';

type Cursor = QueryDocumentSnapshot<DocumentData> | null;

export const PatientDatabaseManager: React.FC = () => (
  <PatientDatabaseSession key={useSessionEpoch()} />
);

const PatientDatabaseSession = () => {
  const [activeTab, setActiveTab] = useState<'EXPLORER' | 'SYNC' | 'CONFLICTS'>('EXPLORER');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedPatient, setSelectedPatient] = useState<MasterPatient | null>(null);
  const [masterIndex, setMasterIndex] = useState<MasterPatient[]>([]);
  const [isLoadingIndex, setIsLoadingIndex] = useState(true);
  const [lastDoc, setLastDoc] = useState<Cursor>(null);
  const [indexFailed, setIndexFailed] = useState(false);
  const retryCursor = useRef<Cursor>(null);
  const requestId = useRef(0);

  const {
    isAnalyzing,
    isMigrating,
    isHarmonizing,
    historyError,
    isStale,
    analysis,
    migrationResult,
    runAnalysis,
    runMigration,
    resolveConflict,
  } = usePatientAnalysis();

  const readIndex = useCallback(async (term: string, after: Cursor = null) => {
    const id = ++requestId.current;
    retryCursor.current = after;
    setIsLoadingIndex(true);
    setIndexFailed(false);
    try {
      if (term) {
        const results = await PatientMasterRepository.searchPatients(term);
        if (id === requestId.current) setMasterIndex(results);
        return;
      }
      const page = await PatientMasterRepository.getPatientsPaginated(30, after ?? undefined);
      if (id !== requestId.current) return;
      setLastDoc(page.lastDoc);
      setMasterIndex(previous => {
        if (!after) return page.patients;
        const known = new Set(previous.map(p => p.rut));
        return [...previous, ...page.patients.filter(p => !known.has(p.rut))];
      });
    } catch {
      if (id === requestId.current) setIndexFailed(true);
    } finally {
      if (id === requestId.current) setIsLoadingIndex(false);
    }
  }, []);

  const term = searchTerm.trim();
  const retireRead = useCallback(() => {
    requestId.current++;
  }, []);
  useEffect(() => {
    if (term && term.length < 3) return;
    const timer = window.setTimeout(() => void readIndex(term), term ? 300 : 0);
    return () => {
      window.clearTimeout(timer);
      retireRead();
    };
  }, [readIndex, retireRead, term]);

  const handleSearch = (value: string) => {
    setSearchTerm(value);
    const next = value.trim();
    if (next === term) return;
    retireRead();
    setIndexFailed(false);
    setIsLoadingIndex(!next || next.length >= 3);
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden mb-6">
      <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 self-start sm:self-center">
          <button
            onClick={() => setActiveTab('EXPLORER')}
            className={clsx(
              'px-4 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2',
              activeTab === 'EXPLORER'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-slate-500 hover:text-slate-700'
            )}
          >
            <Search size={14} /> Explorar
          </button>
          <button
            onClick={() => setActiveTab('SYNC')}
            className={clsx(
              'px-4 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2',
              activeTab === 'SYNC'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-slate-500 hover:text-slate-700'
            )}
          >
            <UploadCloud size={14} /> Sincronización
          </button>
          <button
            onClick={() => setActiveTab('CONFLICTS')}
            className={clsx(
              'px-4 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2',
              activeTab === 'CONFLICTS'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-slate-500 hover:text-slate-700'
            )}
          >
            <AlertTriangle
              size={14}
              className={
                analysis?.conflicts && analysis.conflicts.length > 0 ? 'text-amber-500' : ''
              }
            />
            Conflictos{' '}
            {analysis?.conflicts && analysis.conflicts.length > 0
              ? `(${analysis.conflicts.length})`
              : ''}
          </button>
        </div>
      </div>

      <div className="p-6">
        {activeTab === 'EXPLORER' && (
          <PatientExplorer
            patients={masterIndex}
            queryFailed={indexFailed}
            onRetry={() => readIndex(term, retryCursor.current)}
            searchTerm={searchTerm}
            setSearchTerm={handleSearch}
            isLoading={isLoadingIndex}
            onSelectPatient={setSelectedPatient}
            hasMore={!!lastDoc && !term}
            onLoadMore={() => readIndex('', lastDoc)}
          />
        )}

        {activeTab !== 'EXPLORER' && (historyError || isStale) && (
          <p role="alert" className="mb-3 text-sm text-amber-800">
            {historyError
              ? 'No se pudo confirmar todo el historial. Revisa la conexión.'
              : 'El censo cambió desde el inicio del análisis.'}{' '}
            Vuelve a analizar el historial antes de sincronizar.
            {activeTab === 'CONFLICTS' && (
              <button className="ml-2 underline" onClick={() => setActiveTab('SYNC')}>
                Ir al análisis
              </button>
            )}
          </p>
        )}
        {activeTab === 'SYNC' && (
          <SyncPanel
            analysis={analysis}
            isAnalyzing={isAnalyzing}
            isMigrating={isMigrating}
            blocked={isHarmonizing || historyError || isStale}
            migrationResult={migrationResult}
            onRunAnalysis={runAnalysis}
            onRunMigration={runMigration}
          />
        )}

        {activeTab === 'CONFLICTS' && !isStale && !historyError && !isMigrating && (
          <ConflictPanel
            conflicts={analysis?.conflicts || []}
            onResolve={resolveConflict}
            isHarmonizing={isHarmonizing}
          />
        )}
      </div>

      {selectedPatient && (
        <PatientDetailModal patient={selectedPatient} onClose={() => setSelectedPatient(null)} />
      )}
    </div>
  );
};
