import { exportCatalog, serializeCatalog } from '../../../scripts/moa/publish-catalog.mjs';
import {
  buildDeviceConfigMutation,
  buildRetireDeviceMutation,
  resolveRetiringDeviceLabel,
} from '@/features/census/components/device-selector/deviceSelectorMutationController';
import {
  buildExamRequestFooterFields,
  buildExamRequestFooterSection,
  buildExamRequestFormColumns,
  buildExamRequestModalShellModel,
} from '@/features/census/components/exam-request/examRequestModalController';
import {
  buildImagingClosedState,
  buildImagingDialogShellModel,
  IMAGING_DOCUMENT_OPTIONS,
  resolveImagingCanvasIntent,
  runImagingPrintAction,
} from '@/features/census/components/imaging-request/imagingRequestDialogController';
import { moaScenes } from '@/features/census/components/moa/MoaSequence';
import { parseMoaCatalog } from '@/features/census/components/moa/moaCatalog';
import {
  mergeMMRADExamLists,
  openMMRADExamListMemory,
  readRememberedMMRADExams,
} from '@/features/radiology/controllers/radiologyExamListMemory';
import type { MMRADExam, MMRADSearchResult } from '@/features/radiology/services/mmradService';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { admitSyntheticSession, replaceStoredSessionOwner } from '@/tests/utils/syntheticSession';
import type { PatientData } from '@/types/domain/patient';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('deviceSelectorMutationController', () => {
  describe('deviceSelectorMutationController', () => {
    it('builds retire mutation with updated details and filtered active devices', () => {
      const mutation = buildRetireDeviceMutation({
        retiringDevice: 'CVC',
        normalizedDevices: ['CVC', 'VVP#1'],
        deviceDetails: {
          CVC: { installationDate: '2026-01-01', note: 'seguimiento' },
          'VVP#1': { installationDate: '2026-01-02' },
        },
        removalDate: '2026-02-15',
        note: 'retiro por alta',
      });

      expect(mutation.nextDevices).toEqual(['VVP#1']);
      expect(mutation.nextDetails.CVC).toMatchObject({
        installationDate: '2026-01-01',
        removalDate: '2026-02-15',
        note: 'seguimiento\n[Retiro] retiro por alta',
      });
    });

    it('builds config mutation for pending addition and strips removalDate', () => {
      const mutation = buildDeviceConfigMutation({
        pendingAddition: 'SNG',
        editingDevice: null,
        normalizedDevices: ['CVC'],
        deviceDetails: {
          CVC: { installationDate: '2026-01-01' },
        },
        info: {
          installationDate: '2026-02-14',
          removalDate: '2026-02-15',
          note: 'activo',
        },
      });

      expect(mutation.operatedDevice).toBe('SNG');
      expect(mutation.nextDevices).toEqual(['CVC', 'SNG']);
      expect(mutation.nextDetails?.SNG).toEqual({
        installationDate: '2026-02-14',
        note: 'activo',
      });
    });

    it('builds config mutation for editing existing device without altering active list', () => {
      const mutation = buildDeviceConfigMutation({
        pendingAddition: null,
        editingDevice: 'CVC',
        normalizedDevices: ['CVC', 'VVP#1'],
        deviceDetails: {
          CVC: { installationDate: '2026-01-01' },
        },
        info: {
          installationDate: '2026-02-10',
          note: 'reconfigurado',
        },
      });

      expect(mutation.operatedDevice).toBe('CVC');
      expect(mutation.nextDevices).toBeNull();
      expect(mutation.nextDetails?.CVC).toEqual({
        installationDate: '2026-02-10',
        note: 'reconfigurado',
      });
    });

    it('does not rename a configured device over another active device', () => {
      const mutation = buildDeviceConfigMutation({
        pendingAddition: null,
        editingDevice: 'drenaje pleural izquierdo',
        nextDeviceName: 'CVC',
        normalizedDevices: ['CVC', 'drenaje pleural izquierdo'],
        deviceDetails: {
          CVC: { installationDate: '2026-02-14', note: 'central' },
          'drenaje pleural izquierdo': { installationDate: '2026-02-15' },
        },
        info: {
          installationDate: '2026-02-16',
          note: 'revisado',
        },
      });

      expect(mutation.renamedDevice).toBeNull();
      expect(mutation.nextDevices).toBeNull();
      expect(mutation.nextDetails).toEqual({
        CVC: { installationDate: '2026-02-14', note: 'central' },
        'drenaje pleural izquierdo': {
          installationDate: '2026-02-16',
          note: 'revisado',
        },
      });
    });

    it('does not add a pending custom device over another active device', () => {
      const mutation = buildDeviceConfigMutation({
        pendingAddition: 'drenaje pleural izquierdo',
        editingDevice: null,
        nextDeviceName: 'CVC',
        normalizedDevices: ['CVC'],
        deviceDetails: {
          CVC: { installationDate: '2026-02-14', note: 'central' },
        },
        info: {
          installationDate: '2026-02-16',
          note: 'nuevo',
        },
      });

      expect(mutation).toEqual({
        operatedDevice: 'drenaje pleural izquierdo',
        renamedDevice: null,
        nextDevices: null,
        nextDetails: null,
      });
    });

    it('returns noop mutation when neither pending nor editing device exists', () => {
      const mutation = buildDeviceConfigMutation({
        pendingAddition: null,
        editingDevice: null,
        normalizedDevices: ['CVC'],
        deviceDetails: {},
        info: { installationDate: '2026-02-15' },
      });

      expect(mutation).toEqual({
        operatedDevice: null,
        nextDevices: null,
        nextDetails: null,
      });
    });

    it('resolves retiring label for VVP and non-VVP devices', () => {
      expect(resolveRetiringDeviceLabel('VVP#2')).toBe('VVP #2');
      expect(resolveRetiringDeviceLabel('CVC')).toBe('CVC');
    });
  });
});

describe('examRequestModalController', () => {
  const mockPatient = {
    patientName: 'Paciente Demo',
    rut: '11.111.111-1',
    pathology: 'Neumonia',
    bedName: 'A1',
  } as PatientData;

  describe('examRequestModalController', () => {
    it('builds the shell model from patient data', () => {
      const result = buildExamRequestModalShellModel(mockPatient);

      expect(result.title).toBe('Solicitud de Laboratorio');
      expect(result.subtitle).toBe('Paciente Demo');
      expect(result.patientBedName).toBe('A1');
    });

    it('builds the exam request columns without duplicating green-tube exams', () => {
      const result = buildExamRequestFormColumns();

      expect(result).toHaveLength(3);
      expect(result[0].footerLabel).toBe('TUBO VERDE');
      expect(result[0].footerExams).toEqual(['ELECTROLITOS PLASMATICOS', 'LACTATO']);
      expect(result[1].sections[0].columns).toBe(2);
      expect(result[2].sections[1].title).toBe('Orina / Parásitos');
    });

    it('builds footer support data', () => {
      const footerSection = buildExamRequestFooterSection();
      const footerFields = buildExamRequestFooterFields();

      expect(footerSection.title).toContain('INMUNOLOGIA');
      expect(footerFields.map(field => field.label)).toEqual(['OTROS', 'MEDICO TRATANTE', 'FIRMA']);
    });
  });
});

describe('imagingRequestDialogController', () => {
  const mockPatient = {
    patientName: 'Paciente Imagen',
    rut: '11.111.111-1',
    pathology: 'Colelitiasis',
  } as PatientData;

  describe('imagingRequestDialogController', () => {
    it('builds shell data and exposes the static document catalog', () => {
      const shell = buildImagingDialogShellModel(mockPatient);

      expect(shell.title).toBe('Solicitud de Imágenes');
      expect(shell.subtitle).toBe('Paciente Imagen');
      expect(IMAGING_DOCUMENT_OPTIONS).toHaveLength(3);
    });

    it('builds the closed state and canvas intent', () => {
      const closedState = buildImagingClosedState();
      const crossIntent = resolveImagingCanvasIntent('solicitud', 'cross', { x: 10, y: 20 });
      const textIntent = resolveImagingCanvasIntent('encuesta', 'text', { x: 30, y: 40 });

      expect(closedState.marks).toEqual([]);
      expect(closedState.toolMode).toBe('cross');
      expect(crossIntent.nextMark).toEqual({ x: 10, y: 20 });
      expect(crossIntent.nextActiveText).toBeNull();
      expect(textIntent.nextMark).toBeUndefined();
      expect(textIntent.nextActiveText).toEqual({ x: 30, y: 40, text: '' });
    });

    it('routes print actions by selected document', async () => {
      const printImagingRequestForm = vi.fn();
      const printImagingEncuestaForm = vi.fn();
      const printConsentimientoForm = vi.fn();
      const marks = [{ x: 10, y: 20 }];

      await runImagingPrintAction(
        { printImagingRequestForm, printImagingEncuestaForm, printConsentimientoForm },
        'consentimiento',
        mockPatient,
        'Dr. Test',
        marks
      );

      expect(printConsentimientoForm).toHaveBeenCalledWith(mockPatient, 'Dr. Test', marks);
      expect(printImagingRequestForm).not.toHaveBeenCalled();
      expect(printImagingEncuestaForm).not.toHaveBeenCalled();
    });
  });
});

describe('moaPublisher', () => {
  let root: string;
  let scene: Record<string, unknown>;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-contract-'));
    const pixels = Buffer.alloc(1728 * 168 * 4, 255);
    pixels[3] = 0;
    await sharp(pixels, { raw: { width: 1728, height: 168, channels: 4 } })
      .png()
      .toFile(path.join(root, 'atlas.png'));
    scene = {
      id: 'test',
      title: 'Moa',
      category: 'Tests',
      status: 'approved',
      src: 'atlas.png',
      frames: 6,
      durations: [500, 500, 500, 500, 500, 500],
      cycles: 1,
      still: 0,
    };
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  async function run() {
    await fs.writeFile(path.join(root, 'scenes.json'), JSON.stringify([scene]));
    return exportCatalog(root, path.join(root, 'export'));
  }
  describe('Moa publication validation', () => {
    it('counts the trailing newline at the exact UTF-8 publication limit', () => {
      const overhead = Buffer.byteLength(JSON.stringify({ pad: '' }));
      const pad = 'x'.repeat(512 * 1024 - overhead - 1);
      expect(Buffer.byteLength(serializeCatalog({ pad }))).toBe(512 * 1024);
      expect(() => serializeCatalog({ pad: pad + 'x' })).toThrow('512 KiB');
    });
    it('exports content-addressed inert data accepted by the actual application contract', async () => {
      const catalog = parseMoaCatalog(await run());
      expect(catalog.scenes).toHaveLength(1);
      const first = catalog.scenes[0];
      expect((await fs.stat(path.join(root, 'export', 'assets', first.sha256 + '.png'))).size).toBe(
        first.bytes
      );
      expect(catalog.scenes[0]).not.toHaveProperty('src');
      expect(catalog.scenes[0]).not.toHaveProperty('status');
      expect((await run()).version).toBe(catalog.version);
    });
    it.each([
      ['id', 123],
      ['status', 'draft'],
      ['frames', 7],
      ['cycles', 20],
      ['durations', [1]],
      ['frameSize', [1024, 1024]],
      ['sha256', 'wrong'],
      ['still', 9],
    ])('rejects invalid %s before publication', async (key, value) => {
      scene[key as string] = value;
      await expect(run()).rejects.toThrow();
    });
    it('rejects a symlink that escapes the source checkout', async () => {
      await fs.symlink('/etc/hosts', path.join(root, 'outside.png'));
      scene.src = 'outside.png';
      await expect(run()).rejects.toThrow('escapes');
    });
    it('rejects an empty transparent atlas', async () => {
      await sharp({
        create: {
          width: 1728,
          height: 168,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .png()
        .toFile(path.join(root, 'atlas.png'));
      await expect(run()).rejects.toThrow('empty/opaque');
    });
  });
});

describe('moaSceneAssets', () => {
  describe('Moa illustrated scene assets', () => {
    it('provides six distinct transparent retina frames per scene within a bounded payload', async () => {
      let totalBytes = 0;
      for (const scene of moaScenes) {
        const file = `public/images/moa/moa-${scene}-v2.webp`;
        const bytes = (await fs.stat(file)).size;
        totalBytes += bytes;
        expect(bytes, scene).toBeLessThan(100_000);
        const metadata = await sharp(file).metadata();
        expect([metadata.width, metadata.height, metadata.hasAlpha], scene).toEqual([
          1728,
          168,
          true,
        ]);
        const frames = new Set<string>();
        for (let index = 0; index < 6; index++) {
          const frame = sharp(file).extract({ left: index * 288, top: 0, width: 288, height: 168 });
          const stats = await frame.clone().stats();
          const alpha = stats.channels[3];
          expect(alpha.min, `${scene}:${index} transparent margin`).toBe(0);
          expect(alpha.max, `${scene}:${index} visible artwork`).toBeGreaterThan(200);
          frames.add(
            crypto
              .createHash('sha256')
              .update(await frame.raw().toBuffer())
              .digest('hex')
          );
        }
        expect(frames.size, scene).toBe(6);
      }
      expect(totalBytes).toBeLessThan(1.2 * 1024 * 1024);
    });
  });
});

describe('radiologyExamListMemory', () => {
  // Synthetic exams only.
  const exam = (overrides: Partial<MMRADExam>): MMRADExam => ({
    nombre_examen: 'TC TORAX SINTETICO',
    fecha_examen: '01/11/2026',
    fecha_asignacion: '01/11/2026',
    mod: 'CT',
    estado: 'Informado',
    pdf_url: null,
    dicom_url: null,
    informe_html_url: null,
    portal_web_receipt_url: null,
    report: null,
    ...overrides,
  });

  const chest = exam({ informe_html_url: 'https://ris.mmrad.cl/synthetic/informe-1' });
  const abdomen = exam({
    nombre_examen: 'TC ABDOMEN SINTETICO',
    informe_html_url: 'https://ris.mmrad.cl/synthetic/informe-2',
  });
  const report = {
    title: 'Informe sintético',
    technique: null,
    antecedentesClinicos: null,
    findings: 'Sin hallazgos agudos.',
    impression: 'Normal.',
  };

  const rut = '11.111.111-1';
  const query = { rut, dateFrom: '', dateTo: '' };
  const reply = (examenes: MMRADExam[]): MMRADSearchResult => ({ rut: '11111111-1', examenes });
  // setSessionGeneration posts its signal with window.postMessage, delivered on a later task.
  const deliverSessionSignals = () => new Promise(resolve => setTimeout(resolve, 0));

  describe('mergeMMRADExamLists', () => {
    it('adds new exams and updates the fields a listed exam changed', () => {
      const changed = { ...chest, estado: 'Validado', report };
      const fresh = exam({
        nombre_examen: 'RX TORAX SINTETICO',
        mod: 'CR',
        pdf_url: 'https://ris.mmrad.cl/synthetic/rx.pdf',
      });

      expect(mergeMMRADExamLists([chest, abdomen], [changed, abdomen, fresh])).toEqual([
        changed,
        abdomen,
        fresh,
      ]);
    });

    it('keeps remembered exams a shorter or empty reply leaves out', () => {
      expect(mergeMMRADExamLists([chest, abdomen], [abdomen])).toEqual([abdomen, chest]);
      expect(mergeMMRADExamLists([chest, abdomen], [])).toEqual([chest, abdomen]);
    });

    it('keeps a remembered CT report when the reply could not fetch it', () => {
      const remembered = { ...chest, report };
      expect(mergeMMRADExamLists([remembered], [{ ...chest, estado: 'Validado' }])).toEqual([
        { ...chest, estado: 'Validado', report },
      ]);
    });

    it('replaces a pending exam once MMRAD publishes its report link, without duplicating it', () => {
      const pending = exam({ estado: 'Pendiente' });
      const reported = exam({ informe_html_url: 'https://ris.mmrad.cl/synthetic/informe-3' });
      const otherReported = exam({ informe_html_url: 'https://ris.mmrad.cl/synthetic/informe-4' });

      expect(mergeMMRADExamLists([pending], [reported])).toEqual([reported]);
      // A same-name, same-day exam that already had its own link is a different exam.
      expect(mergeMMRADExamLists([otherReported, pending], [reported])).toEqual([
        reported,
        otherReported,
      ]);
    });

    it('keeps same-key exams apart and pairs them one to one', () => {
      const first = exam({ estado: 'Pendiente' });
      const second = exam({ estado: 'En proceso' });
      expect(mergeMMRADExamLists([first, second], [second])).toEqual([second, first]);
    });
  });

  describe('session exam list memory', () => {
    let session = 0;
    const admit = (owner: string, generation = `synthetic-generation-${++session}`) => {
      localStorage.setItem(SESSION_OWNER_KEY, owner);
      setSessionGeneration(generation);
      return generation;
    };

    beforeEach(() => {
      admit('user:synthetic-A');
    });

    afterEach(() => {
      setSessionGeneration(null);
      localStorage.removeItem(SESSION_OWNER_KEY);
    });

    it('remembers one list per normalized RUT and date filters', () => {
      openMMRADExamListMemory(query).remember(reply([chest]));

      expect(readRememberedMMRADExams({ ...query, rut: '11111111-1' })?.examenes).toEqual([chest]);
      expect(readRememberedMMRADExams({ ...query, dateFrom: '2026-01-01' })).toBeUndefined();
      expect(readRememberedMMRADExams({ ...query, rut: '22.222.222-2' })).toBeUndefined();
    });

    it('merges each reply into what the session already remembers', () => {
      openMMRADExamListMemory(query).remember(reply([chest, abdomen]));
      const shown = openMMRADExamListMemory(query).remember(reply([abdomen]));

      expect(shown?.examenes).toEqual([abdomen, chest]);
      expect(readRememberedMMRADExams(query)?.examenes).toEqual([abdomen, chest]);
    });

    it('keeps the check-digit result when the exact answer arrives after it', () => {
      const memory = openMMRADExamListMemory(query);
      memory.remember({ ...reply([abdomen]), check_digit_search: 'partial' });
      const shown = memory.remember(reply([chest]));

      expect(shown?.check_digit_search).toBe('partial');
      expect(shown?.examenes).toEqual([chest, abdomen]);
    });

    it('forgets every list when the user, the session generation or the session itself changes', () => {
      openMMRADExamListMemory(query).remember(reply([chest]));
      admit('user:synthetic-B');
      expect(readRememberedMMRADExams(query)).toBeUndefined();

      openMMRADExamListMemory(query).remember(reply([chest]));
      admit('user:synthetic-B');
      expect(readRememberedMMRADExams(query)).toBeUndefined();

      openMMRADExamListMemory(query).remember(reply([chest]));
      setSessionGeneration(null);
      expect(readRememberedMMRADExams(query)).toBeUndefined();
    });

    it('forgets every list when another tab stores a different owner in this browser', () => {
      openMMRADExamListMemory(query).remember(reply([chest]));
      // Same document generation; the shared owner key alone changed.
      localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-B');
      expect(readRememberedMMRADExams(query)).toBeUndefined();
    });

    it('forgets every list and drops replies both in flight and opened after another tab replaces this tab’s admitted owner', () => {
      admitSyntheticSession('user:synthetic-A', 'admitted-generation-a');
      const inFlightMemory = openMMRADExamListMemory(query);
      inFlightMemory.remember(reply([chest]));
      expect(readRememberedMMRADExams(query)?.examenes).toEqual([chest]);

      replaceStoredSessionOwner('user:synthetic-B');
      expect(readRememberedMMRADExams(query)).toBeUndefined();
      expect(inFlightMemory.remember(reply([abdomen]))).toBeNull();

      const reopenedMemory = openMMRADExamListMemory(query);
      expect(reopenedMemory.remembered).toBeUndefined();
      expect(reopenedMemory.remember(reply([chest]))).toBeNull();
      expect(readRememberedMMRADExams(query)).toBeUndefined();
    });

    it('forgets on the session signal even if the same owner and generation come back', async () => {
      const generation = admit('user:synthetic-A');
      await deliverSessionSignals();
      openMMRADExamListMemory(query).remember(reply([chest]));

      setSessionGeneration(null);
      admit('user:synthetic-A', generation);
      await deliverSessionSignals();

      expect(readRememberedMMRADExams(query)).toBeUndefined();
    });

    it('drops a reply in flight across a logout, even if the same session comes back', async () => {
      const generation = admit('user:synthetic-A');
      await deliverSessionSignals();
      const memory = openMMRADExamListMemory(query);

      setSessionGeneration(null);
      admit('user:synthetic-A', generation);
      await deliverSessionSignals();

      expect(memory.remember(reply([chest]))).toBeNull();
      expect(readRememberedMMRADExams(query)).toBeUndefined();
    });

    it('drops a reply whose session ended while it was in flight', () => {
      const memory = openMMRADExamListMemory(query);
      admit('user:synthetic-B');

      expect(memory.remember(reply([chest]))).toBeNull();
      expect(readRememberedMMRADExams(query)).toBeUndefined();
    });

    it('never stores a reply for another patient under this RUT', () => {
      const otherPatient = { rut: '22222222-2', examenes: [chest] };
      expect(openMMRADExamListMemory(query).remember(otherPatient)).toBe(otherPatient);
      expect(readRememberedMMRADExams(query)).toBeUndefined();
    });

    it('keeps nothing without an admitted session', () => {
      setSessionGeneration(null);
      const data = reply([chest]);
      expect(openMMRADExamListMemory(query).remember(data)).toBe(data);
      admit('user:synthetic-A');
      expect(readRememberedMMRADExams(query)).toBeUndefined();
    });
  });
});
