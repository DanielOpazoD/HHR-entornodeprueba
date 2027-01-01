// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ClinicalAIProviderRoutingPanel } from '@/features/admin/components/ClinicalAIProviderRoutingPanel';
import {
  createDefaultClinicalAIProviderRoutingDocument,
  type ClinicalAIProviderRoutingDocument,
} from '@/features/admin/domain/clinicalAIProviderRouting';
import {
  createAuthRender,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
import { createTestUIValue, createUIWrapper } from '@/tests/support/uiTestContext';

const setRoutingMock = vi.fn();
const saveMock = vi.fn();
const notifyMock = vi.fn();
const getStatusesMock = vi.fn();
const testProviderMock = vi.fn();
let routingMock: ClinicalAIProviderRoutingDocument;

vi.unmock('@/context/AuthContext');

const render = createAuthRender(
  createTestAuthValue({ currentUser: createTestAuthUser({ email: 'admin@hospital.cl' }) }),
  createUIWrapper(createTestUIValue({ notify: notifyMock }))
);

vi.mock('@/features/admin/hooks/useClinicalAIProviderRouting', () => ({
  useClinicalAIProviderRouting: () => ({
    routing: routingMock,
    setRouting: setRoutingMock,
    loading: false,
    saving: false,
    error: null,
    save: saveMock,
  }),
}));

vi.mock('@/features/admin/services/clinicalAIProviderStatusService', () => ({
  getClinicalAIProviderStatuses: () => getStatusesMock(),
  testClinicalAIProvider: (...args: unknown[]) => testProviderMock(...args),
}));

describe('ClinicalAIProviderRoutingPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routingMock = createDefaultClinicalAIProviderRoutingDocument();
    getStatusesMock.mockResolvedValue([
      { provider: 'gemini', configured: true, model: 'gemini-3-flash-preview' },
      { provider: 'anthropic', configured: true, model: 'claude-sonnet-4-6' },
      { provider: 'openai', configured: false, model: 'gpt-4o-mini' },
    ]);
    saveMock.mockResolvedValue(undefined);
    testProviderMock.mockResolvedValue({
      ok: true,
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      message: 'Provider test succeeded',
    });
  });

  it('lists only configured server providers without contradictory infrastructure copy', async () => {
    render(<ClinicalAIProviderRoutingPanel />);

    await waitFor(() => {
      expect(screen.getAllByRole('option', { name: 'Anthropic' })).toHaveLength(2);
    });

    expect(screen.getAllByRole('option', { name: 'Gemini' })).toHaveLength(2);
    expect(screen.getAllByRole('option', { name: 'Predeterminado del servidor' })).toHaveLength(2);
    expect(screen.queryByRole('option', { name: 'OpenAI' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Netlify/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/GCP Secret Manager/i)).not.toBeInTheDocument();
  });

  it('updates the selected provider for an action and saves the routing', async () => {
    const user = userEvent.setup();
    render(<ClinicalAIProviderRoutingPanel />);

    const [firstProviderSelect] = await screen.findAllByRole('combobox');
    await user.selectOptions(firstProviderSelect, 'anthropic');

    expect(setRoutingMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actions: expect.objectContaining({
          clinical_document_import: expect.objectContaining({
            provider: 'anthropic',
          }),
        }),
      })
    );

    await user.click(screen.getByRole('button', { name: /guardar/i }));
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Configuración IA guardada' })
    );
  });

  it('tests the selected provider without exposing API keys', async () => {
    const user = userEvent.setup();
    routingMock = {
      ...createDefaultClinicalAIProviderRoutingDocument(),
      actions: {
        ...createDefaultClinicalAIProviderRoutingDocument().actions,
        clinical_document_import: {
          enabled: true,
          provider: 'anthropic',
          model: null,
        },
      },
    };

    render(<ClinicalAIProviderRoutingPanel />);

    await screen.findAllByRole('combobox');
    const [firstTestButton] = screen.getAllByRole('button', { name: /probar/i });
    await user.click(firstTestButton);

    expect(testProviderMock).toHaveBeenCalledWith({
      action: 'clinical_document_import',
      provider: 'anthropic',
      model: null,
    });
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'success',
        title: 'Proveedor IA operativo',
      })
    );
  });
});
