import type {
  ClinicalDocumentAuditActor,
  ClinicalDocumentRecord,
  ClinicalDocumentType,
} from '@/domain/clinical-documents/entities';
import type { ClinicalAttachmentRecord } from '../contracts/clinicalAttachmentContracts';
import { resolveClinicalAttachmentFilePolicy } from '../controllers/clinicalAttachmentFilePolicy';
import {
  compressClinicalAttachmentImage,
  type ClinicalAttachmentImageCompressionResult,
} from '../controllers/clinicalAttachmentImageCompressionController';
import {
  createApplicationFailed,
  createApplicationSuccess,
  createApplicationPartial,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import {
  ClinicalAttachmentRepository,
  type createClinicalAttachmentRepository,
} from '@/features/clinical-documents/services/ClinicalAttachmentRepository';
import {
  ClinicalAttachmentNameSuggestionRequestSchema,
  ClinicalAttachmentNameSuggestionResponseSchema,
} from '@/shared/contracts/serverless';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import {
  createClinicalAiFailedOutcome,
  postClinicalAiJson,
} from '@/features/clinical-documents/services/clinicalAiHttpClient';

const ATTACHMENT_NAME_SUGGESTION_TIMEOUT_MS = 20_000;

const resolveAttachmentNameSuggestionEndpoint = (): string =>
  import.meta.env.VITE_CLINICAL_ATTACHMENT_NAME_SUGGESTION_ENDPOINT ||
  resolveSantiagoHttpEndpoint('clinicalAiSantiago', '/clinical-attachment-name');

const suggestClinicalAttachmentDisplayName = async (
  input: unknown
): Promise<ApplicationOutcome<string | null>> => {
  let request: unknown;
  try {
    request = ClinicalAttachmentNameSuggestionRequestSchema.parse(input);
  } catch (error) {
    return createClinicalAiFailedOutcome(
      error instanceof Error ? error.message : 'No se pudo sugerir un nombre con IA.'
    );
  }

  return postClinicalAiJson<string>({
    endpoint: resolveAttachmentNameSuggestionEndpoint(),
    body: request,
    timeoutMs: ATTACHMENT_NAME_SUGGESTION_TIMEOUT_MS,
    timeoutMessage: 'La sugerencia de nombre con IA tardó demasiado en responder.',
    notFoundMessage: 'El endpoint local de IA no está disponible.',
    fallbackErrorMessage: 'No se pudo sugerir un nombre con IA.',
    parseResponse: payload => {
      const parsed = ClinicalAttachmentNameSuggestionResponseSchema.parse(payload);
      if (!parsed.available) {
        return createClinicalAiFailedOutcome(parsed.message || 'La IA no está configurada.');
      }
      if (!parsed.suggestedName) {
        return createClinicalAiFailedOutcome('La IA no devolvió un nombre válido.');
      }
      return createApplicationSuccess(parsed.suggestedName);
    },
  });
};

type ClinicalAttachmentRepositoryPort = ReturnType<typeof createClinicalAttachmentRepository>;

interface ClinicalAttachmentUseCaseDependencies {
  repository?: ClinicalAttachmentRepositoryPort;
  createId?: () => string;
  getNow?: () => string;
  compressImage?: (file: File) => Promise<ClinicalAttachmentImageCompressionResult>;
}

interface UploadClinicalAttachmentUseCaseInput {
  hospitalId: string;
  patientRut: string;
  patientName?: string;
  episodeKey: string;
  admissionDate?: string;
  sourceDailyRecordDate?: string;
  bedId?: string;
  documentId?: string;
  documentType?: ClinicalDocumentType;
  sectionId?: string;
  file: File;
  displayName?: string;
  actor: ClinicalDocumentAuditActor;
  image?: ClinicalAttachmentRecord['image'];
}

interface ListClinicalAttachmentsByEpisodeInput {
  episodeKey: string;
  hospitalId: string;
}

interface ListClinicalAttachmentsByPatientInput {
  patientRut: string;
  hospitalId: string;
}

interface DeleteClinicalAttachmentUseCaseInput {
  attachmentId: string;
  hospitalId: string;
  storagePath: string;
  actor: ClinicalDocumentAuditActor;
}

interface RenameClinicalAttachmentUseCaseInput {
  attachmentId: string;
  hospitalId: string;
  displayName: string;
  actor: ClinicalDocumentAuditActor;
}

interface RegenerateClinicalAttachmentAccessUseCaseInput {
  attachmentId: string;
  hospitalId: string;
  storagePath: string;
  actor: ClinicalDocumentAuditActor;
}

interface SuggestClinicalAttachmentDisplayNameInput {
  attachment: Pick<
    ClinicalAttachmentRecord,
    | 'originalFileName'
    | 'displayName'
    | 'fileKind'
    | 'contentType'
    | 'documentType'
    | 'admissionDate'
    | 'sourceDailyRecordDate'
  >;
  document?: Pick<
    ClinicalDocumentRecord,
    'id' | 'documentType' | 'admissionDate' | 'sourceDailyRecordDate'
  > | null;
}

const defaultCreateId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `att_${Date.now()}_${Math.random().toString(36).slice(2)}`;

const defaultGetNow = (): string => new Date().toISOString();

const normalizeAttachmentDisplayName = (displayName: string): string =>
  displayName.replace(/\s+/g, ' ').trim();

export const executeUploadClinicalAttachment = async (
  input: UploadClinicalAttachmentUseCaseInput,
  dependencies: ClinicalAttachmentUseCaseDependencies = {}
): Promise<ApplicationOutcome<ClinicalAttachmentRecord | null>> => {
  const policy = resolveClinicalAttachmentFilePolicy(input.file, { source: 'file-picker' });
  if (policy.action === 'rejected') {
    return createApplicationFailed(
      null,
      [
        {
          kind: 'validation',
          message: policy.message || 'Archivo del episodio no permitido.',
          userSafeMessage: policy.message || 'Archivo del episodio no permitido.',
        },
      ],
      {
        userSafeMessage: policy.message || 'Archivo del episodio no permitido.',
      }
    );
  }

  const repository = dependencies.repository || ClinicalAttachmentRepository;
  const createId = dependencies.createId || defaultCreateId;
  const getNow = dependencies.getNow || defaultGetNow;
  const compressImage = dependencies.compressImage || compressClinicalAttachmentImage;

  try {
    let uploadFile = input.file;
    let imageMeta = input.image;

    if (policy.action === 'compress_image') {
      const compression = await compressImage(input.file);
      if (compression.status === 'failed') {
        return createApplicationFailed(
          null,
          [
            {
              kind: 'validation',
              message: compression.reason,
              userSafeMessage: compression.reason,
            },
          ],
          {
            userSafeMessage: compression.reason,
          }
        );
      }
      uploadFile = compression.file;
      if (compression.status === 'compressed') {
        imageMeta = {
          ...input.image,
          compressed: true,
          originalSizeBytes: compression.originalSizeBytes,
          compressionQuality: compression.quality,
        };
      }
    }

    const record = await repository.upload({
      ...input,
      file: uploadFile,
      image: imageMeta,
      id: createId(),
      now: getNow(),
    });
    return createApplicationSuccess(record);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'No se pudo subir el archivo.';
    return createApplicationFailed(
      null,
      [
        {
          kind: 'unknown',
          message,
          userSafeMessage: 'No se pudo subir el archivo. El documento no fue modificado.',
          retryable: true,
        },
      ],
      {
        userSafeMessage: 'No se pudo subir el archivo. El documento no fue modificado.',
        retryable: true,
      }
    );
  }
};

const attachmentListOutcome = <T>(data: T, omittedCount: number): ApplicationOutcome<T> =>
  omittedCount > 0
    ? createApplicationPartial(data, [
        {
          kind: 'validation',
          code: 'clinical-attachment-invalid-metadata',
          message: 'Se omitieron metadatos de adjuntos que no se pudieron interpretar.',
          technicalContext: { omittedCount },
        },
      ])
    : createApplicationSuccess(data);

export const executeListClinicalAttachmentsByEpisode = async (
  input: ListClinicalAttachmentsByEpisodeInput,
  dependencies: ClinicalAttachmentUseCaseDependencies = {}
): Promise<ApplicationOutcome<ClinicalAttachmentRecord[]>> => {
  const repository = dependencies.repository || ClinicalAttachmentRepository;
  try {
    const result = await repository.listByEpisode(input.episodeKey, input.hospitalId);
    return attachmentListOutcome(result.records, result.omittedCount);
  } catch (error) {
    return createApplicationFailed(
      [],
      [
        {
          kind: 'unknown',
          message: error instanceof Error ? error.message : 'No se pudieron cargar los archivos.',
          userSafeMessage: 'No se pudieron cargar los archivos del episodio.',
        },
      ]
    );
  }
};

export const executeListClinicalAttachmentsByPatient = async (
  input: ListClinicalAttachmentsByPatientInput,
  dependencies: ClinicalAttachmentUseCaseDependencies = {}
): Promise<ApplicationOutcome<ClinicalAttachmentRecord[]>> => {
  const repository = dependencies.repository || ClinicalAttachmentRepository;
  try {
    const result = await repository.listByPatient(input.patientRut, input.hospitalId);
    return attachmentListOutcome(result.records, result.omittedCount);
  } catch (error) {
    return createApplicationFailed(
      [],
      [
        {
          kind: 'unknown',
          message: error instanceof Error ? error.message : 'No se pudieron cargar los archivos.',
          userSafeMessage: 'No se pudieron cargar los archivos del paciente.',
        },
      ]
    );
  }
};

export const executeDeleteClinicalAttachment = async (
  input: DeleteClinicalAttachmentUseCaseInput,
  dependencies: ClinicalAttachmentUseCaseDependencies = {}
): Promise<ApplicationOutcome<void>> => {
  const repository = dependencies.repository || ClinicalAttachmentRepository;
  const getNow = dependencies.getNow || defaultGetNow;
  try {
    await repository.delete({
      ...input,
      now: getNow(),
    });
    return createApplicationSuccess(undefined);
  } catch (error) {
    return createApplicationFailed(undefined, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'No se pudo eliminar el archivo.',
        userSafeMessage: 'No se pudo eliminar el archivo.',
      },
    ]);
  }
};

export const executeRenameClinicalAttachment = async (
  input: RenameClinicalAttachmentUseCaseInput,
  dependencies: ClinicalAttachmentUseCaseDependencies = {}
): Promise<ApplicationOutcome<{ id: string; displayName: string } | null>> => {
  const repository = dependencies.repository || ClinicalAttachmentRepository;
  const getNow = dependencies.getNow || defaultGetNow;
  const displayName = normalizeAttachmentDisplayName(input.displayName);

  if (!displayName) {
    return createApplicationFailed(
      null,
      [
        {
          kind: 'validation',
          message: 'El nombre del archivo no puede quedar vacio.',
          userSafeMessage: 'El nombre del archivo no puede quedar vacio.',
        },
      ],
      { userSafeMessage: 'El nombre del archivo no puede quedar vacio.' }
    );
  }

  try {
    await repository.rename({
      ...input,
      displayName,
      now: getNow(),
    });
    return createApplicationSuccess({ id: input.attachmentId, displayName });
  } catch (error) {
    return createApplicationFailed(
      null,
      [
        {
          kind: 'unknown',
          message: error instanceof Error ? error.message : 'No se pudo renombrar el archivo.',
          userSafeMessage: 'No se pudo renombrar el archivo.',
        },
      ],
      { userSafeMessage: 'No se pudo renombrar el archivo.' }
    );
  }
};

export const executeRegenerateClinicalAttachmentAccess = async (
  input: RegenerateClinicalAttachmentAccessUseCaseInput,
  dependencies: ClinicalAttachmentUseCaseDependencies = {}
): Promise<ApplicationOutcome<{ id: string; downloadUrl: string } | null>> => {
  const repository = dependencies.repository || ClinicalAttachmentRepository;
  const getNow = dependencies.getNow || defaultGetNow;

  try {
    const downloadUrl = await repository.regenerateAccess({
      ...input,
      now: getNow(),
    });
    return createApplicationSuccess({ id: input.attachmentId, downloadUrl });
  } catch (error) {
    return createApplicationFailed(
      null,
      [
        {
          kind: 'unknown',
          message:
            error instanceof Error ? error.message : 'No se pudo regenerar el acceso al archivo.',
          userSafeMessage: 'No se pudo regenerar el acceso al archivo.',
          retryable: true,
        },
      ],
      { userSafeMessage: 'No se pudo regenerar el acceso al archivo.', retryable: true }
    );
  }
};

export const executeSuggestClinicalAttachmentDisplayName = async (
  input: SuggestClinicalAttachmentDisplayNameInput
): Promise<ApplicationOutcome<string | null>> => {
  return suggestClinicalAttachmentDisplayName(input);
};
