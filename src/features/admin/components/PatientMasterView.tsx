import React from 'react';
import { PatientDatabaseManager } from './internal/PatientDatabaseManager';

export const PatientMasterView: React.FC = () => {
  return (
    <div className="space-y-3 font-sans pb-8">
      <p className="text-xs text-slate-500">
        Catálogo compartido de pacientes para autocompletado, análisis histórico y resolución de
        inconsistencias de identidad.
      </p>
      <PatientDatabaseManager />
    </div>
  );
};
