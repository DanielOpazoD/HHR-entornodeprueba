import { useEffect, useState } from 'react';
import { subscribeVisibleMinute } from '@/hooks/subscribeVisibleMinute';
import { resolveCurrentClinicalDay } from '@/utils/clinicalDayUtils';

export const useClinicalToday = (): string => {
  const [clinicalToday, setClinicalToday] = useState(() => resolveCurrentClinicalDay());
  useEffect(() => subscribeVisibleMinute(() => setClinicalToday(resolveCurrentClinicalDay())), []);
  return clinicalToday;
};
