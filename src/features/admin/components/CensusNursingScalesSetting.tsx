import React from 'react';
import { Bandage } from 'lucide-react';
import { CensusSwitchSetting } from './CensusSwitchSetting';

export const CensusNursingScalesSetting: React.FC = () => (
  <CensusSwitchSetting
    switchKey="nursingScalesVisible"
    icon={<Bandage size={16} aria-hidden="true" />}
    title="Braden y Downton en el censo diario"
    description="Para todos los usuarios. Apagado oculta ambas escalas y el botón de escalas por reaplicar; CUDYR sigue visible."
    label="Mostrar Braden y Downton en el censo diario"
  />
);
