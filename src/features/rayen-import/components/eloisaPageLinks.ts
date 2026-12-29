export const ELOISA_SOURCE_PAGES = [
  {
    key: 'fichaMedico',
    label: 'Ficha Clínica Eloísa',
    shortLabel: 'Ficha Médico',
    href: 'https://fichamedico.rayensalud.cl/dashboard/encounter-list-nurse',
  },
  {
    key: 'gestionCamas',
    label: 'Gestión de Camas Eloísa',
    shortLabel: 'Gestión de Camas',
    href: 'https://hospitalizado.rayensalud.cl/',
  },
] as const;

export const ELOISA_SOURCE_HREF = {
  fichaMedico: ELOISA_SOURCE_PAGES[0].href,
  gestionCamas: ELOISA_SOURCE_PAGES[1].href,
} as const;
