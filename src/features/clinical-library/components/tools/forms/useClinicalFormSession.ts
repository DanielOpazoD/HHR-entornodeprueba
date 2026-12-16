import { useContext, useMemo } from 'react';
import { AuthContext } from '@/context/AuthContext';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { useDailyRecordBeds, useDailyRecordMeta } from '@/context/DailyRecordContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { buildClinicalFormPatientOptions } from '../../../domain/forms/clinicalFormPatient';

export const useClinicalFormSession = () => {
  const user = useContext(AuthContext)?.currentUser;
  const epoch = useSessionEpoch();
  const uid = user?.uid && user.uid !== BOOTSTRAP_PLACEHOLDER_UID ? user.uid : null;
  const sessionKey = `${uid}:${epoch}`;
  return { uid, sessionKey };
};

// Only patient-facing tools mount this reader. Internal forms stay independent of the census.
export const useClinicalFormPatients = () => {
  const beds = useDailyRecordBeds();
  const { date, activeExtraBeds } = useDailyRecordMeta();
  return useMemo(
    () => (date && beds ? buildClinicalFormPatientOptions({ date, beds, activeExtraBeds }) : []),
    [activeExtraBeds, beds, date]
  );
};
