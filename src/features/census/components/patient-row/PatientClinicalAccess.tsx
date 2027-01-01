/**
 * The «Accesos» column: one rongorongo tablet per patient, always in the same place. It opens a
 * ring with the patient's four clinical topics around the clinical explorer. Each topic opens its
 * window, where the patient is read and, when the row can edit, requested. A topic the patient
 * cannot use stays in the ring, greyed out, so the ring never changes shape. A small Eloísa mark
 * at the lower right opens the episode in Eloísa, as nurses do.
 */

import React, { useCallback, useRef, useState } from 'react';

import { buildClinicalPanelKey } from '@/features/census/controllers/clinicalPanelNavigationController';
import { resolvePatientClinicalTopics } from '@/features/census/controllers/patientClinicalTopicsController';
import type { PatientClinicalAccessProps } from './patientRowContracts';
import { openClinicalExplorer } from '../clinical-explorer/clinicalExplorerStore';
import { useActiveFeature } from '@/hooks/useActiveFeature';
import {
  ClinicalAccessRadialMenu,
  type ClinicalAccessRadialItem,
} from './ClinicalAccessRadialMenu';
import {
  PatientClinicalTopicSurfaces,
  usePatientClinicalTopicSurface,
} from './PatientClinicalTopicSurfaces';
import { CLINICAL_ACCESS_ICON_SRC } from './patientClinicalAccessIcons';
import { preloadClinicalPanel } from './ClinicalPanelTrigger';
import { openClinicalPanel } from './useActiveClinicalPanel';

/** The page nurses open for a patient in Eloísa: the episode in Ficha Médico's nurse list. */
const buildEloisaNurseEncounterUrl = (episode: string): string =>
  `https://fichamedico.rayensalud.cl/dashboard/encounter-list-nurse/${encodeURIComponent(episode)}`;

export const PatientClinicalAccess: React.FC<PatientClinicalAccessProps> = ({
  patient,
  censusDate,
  isSubRow = false,
  onRequestExams,
  onRequestImaging,
  onViewClinicalDocuments,
  clinicalDocumentCount,
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  // The ring is centred on the button it opened from.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => {
    setAnchor(null);
    triggerRef.current?.focus();
  }, []);
  const topics = resolvePatientClinicalTopics(patient);
  const laboratory = !isSubRow && topics.laboratory;
  const imaging = !isSubRow && topics.imaging;
  const requestExams = isSubRow ? undefined : onRequestExams;
  const requestImaging = isSubRow ? undefined : onRequestImaging;
  const viewDocuments = isSubRow ? undefined : onViewClinicalDocuments;
  const topicSurface = usePatientClinicalTopicSurface(patient);
  const episode = patient.clinicalEpisodeId?.trim();
  const patientName = patient.patientName.trim();
  const triggerKey = isSubRow ? `${patient.bedId}-clinical-crib` : patient.bedId;

  const items: ClinicalAccessRadialItem[] = [
    {
      key: 'ficha',
      label: 'Ficha clínica',
      onOpen:
        topics.clinicalPanel && episode
          ? () => openClinicalPanel(buildClinicalPanelKey(patient.bedId, episode))
          : undefined,
    },
    {
      key: 'laboratory',
      label: 'Laboratorio',
      // Without an episode there is nothing to read, but a request still fits.
      onOpen: laboratory ? () => topicSurface.open('laboratory') : requestExams,
    },
    {
      key: 'imaging',
      label: 'Imágenes',
      onOpen: imaging ? () => topicSurface.open('imaging') : requestImaging,
    },
    {
      key: 'documents',
      label: 'Documentos',
      onOpen: viewDocuments,
      badge: clinicalDocumentCount,
    },
  ];
  const clinicalExplorerEnabled = useActiveFeature('clinicalExplorer');
  // The explorer lists main rows only, like the ficha's own entry to it.
  const explore =
    clinicalExplorerEnabled && !isSubRow && censusDate && topics.clinicalExplorer
      ? () => openClinicalExplorer({ censusDate, bedId: patient.bedId })
      : undefined;

  const hasDocuments = clinicalDocumentCount !== undefined && clinicalDocumentCount > 0;
  const documentSummary = hasDocuments
    ? ` · ${clinicalDocumentCount} ${clinicalDocumentCount === 1 ? 'documento clínico' : 'documentos clínicos'}`
    : '';

  return (
    <>
      <span
        className={
          episode ? 'relative mx-auto block h-10 w-[46px]' : 'relative mx-auto block size-10'
        }
      >
        <button
          ref={triggerRef}
          type="button"
          data-clinical-access="menu"
          data-testid={`clinical-access-${triggerKey}`}
          aria-haspopup="menu"
          aria-expanded={anchor !== null}
          aria-label={`Accesos de ${patientName}`}
          title={`${clinicalExplorerEnabled ? 'Ficha clínica, laboratorio, imágenes, documentos y explorador clínico' : 'Ficha clínica, laboratorio, imágenes y documentos'}${documentSummary}`}
          onClick={event => {
            event.stopPropagation();
            const button = event.currentTarget;
            // Warm only the code. The drawer requests its patient after selection.
            if (!anchor && topics.clinicalPanel && episode) {
              void preloadClinicalPanel().catch(() => undefined);
            }
            setAnchor(open => (open ? null : button));
          }}
          className="group relative flex size-10 items-center justify-center rounded-full transition-colors duration-200 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
        >
          <img
            src={CLINICAL_ACCESS_ICON_SRC}
            alt=""
            draggable={false}
            className="size-[30px] object-contain opacity-60 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 group-aria-expanded:opacity-100"
          />
          {hasDocuments && (
            <span
              data-testid={`clinical-access-doc-badge-${triggerKey}`}
              aria-hidden="true"
              className="pointer-events-none absolute right-0 top-0.5 inline-flex h-[13px] min-w-[13px] items-center justify-center rounded-full bg-teal-50/95 px-0.5 text-[8.5px] font-semibold leading-none tabular-nums text-teal-800/90 ring-1 ring-teal-300/75"
            >
              {clinicalDocumentCount > 9 ? '9+' : clinicalDocumentCount}
            </span>
          )}
        </button>
        {episode && (
          <a
            href={buildEloisaNurseEncounterUrl(episode)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Abrir a ${patientName} en Eloísa`}
            title="Abrir en Eloísa"
            data-testid={`clinical-access-eloisa-${triggerKey}`}
            onClick={event => event.stopPropagation()}
            className="absolute -bottom-1 -right-1.5 flex size-6 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
          >
            <img
              src="/images/logos/rayen-mark.png"
              alt=""
              aria-hidden="true"
              draggable={false}
              className="size-[19px] rounded-full bg-white p-0.5 object-contain shadow-sm ring-1 ring-teal-200 transition-colors hover:ring-teal-500"
            />
          </a>
        )}
      </span>
      {anchor && (
        <ClinicalAccessRadialMenu
          anchor={anchor}
          patientName={patientName}
          triggerKey={triggerKey}
          items={items}
          showExplore={clinicalExplorerEnabled}
          onExplore={explore}
          onClose={close}
        />
      )}
      <PatientClinicalTopicSurfaces
        patient={patient}
        triggerKey={isSubRow ? triggerKey : undefined}
        censusDate={censusDate}
        surface={topicSurface.surface}
        onClose={topicSurface.close}
        onRequestExams={requestExams}
        onRequestImaging={requestImaging}
      />
    </>
  );
};
