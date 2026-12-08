import { describe, expect, it } from 'vitest';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';
import { resolveClinicalDocumentOutcomeError } from '@/features/clinical-documents/hooks/clinicalDocumentWorkspaceActionSupport';

describe('resolveClinicalErrorMessage', () => {
  it('replaces browser, network and Firebase SDK English error strings with Spanish fallback', () => {
    const fallback = 'No se pudo completar la acción clínica.';
    for (const raw of [
      new Error('Failed to fetch'),
      new Error('Missing or insufficient permissions.'),
      new Error('Failed to get document because the client is offline.'),
      new Error('Document exceeds the maximum allowed size of 1,048,576 bytes.'),
      new Error('FirebaseError: storage/unauthorized'),
      'PERMISSION_DENIED: caller lacks role',
    ]) {
      expect(resolveClinicalErrorMessage(raw, fallback)).toBe(fallback);
    }
  });

  it('preserves intentional clinician-facing Spanish messages', () => {
    expect(
      resolveClinicalErrorMessage(
        new Error('El archivo supera el límite permitido de 10 MB.'),
        'Fallback'
      )
    ).toBe('El archivo supera el límite permitido de 10 MB.');
    expect(
      resolveClinicalErrorMessage(new Error('Error de red al guardar descripción.'), 'Fallback')
    ).toBe('Error de red al guardar descripción.');
  });

  it('sanitizes raw technical issue messages in resolveClinicalDocumentOutcomeError', () => {
    const message = resolveClinicalDocumentOutcomeError(
      {
        status: 'failed',
        data: null,
        issues: [{ kind: 'unknown', message: 'Missing or insufficient permissions.' }],
      },
      'No se pudo guardar el documento clínico.'
    );
    expect(message).toBe('No se pudo guardar el documento clínico.');
  });
});
