// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { BaseModal } from '@/components/shared/BaseModal';
import { ReminderCard } from '@/features/reminders/components/ReminderCard';
import { ReminderLinkComposer } from '@/features/reminders/components/admin/ReminderLinkComposer';
import type { Reminder } from '@/types/reminders';

const buildReminder = (overrides?: Partial<Reminder>): Reminder => ({
  id: 'rem-sintetico',
  title: 'Protocolo sintético',
  message: 'Contenido principal de prueba.',
  type: 'info',
  targetRoles: ['nurse_hospital'],
  targetShifts: ['day'],
  startDate: '2026-12-31',
  endDate: '2027-01-31',
  priority: 2,
  isActive: true,
  createdBy: 'admin-sintetico',
  createdByName: 'Jefatura de prueba',
  createdAt: '2026-12-31T08:00:00.000Z',
  updatedAt: '2026-12-31T08:00:00.000Z',
  ...overrides,
});

const advancedReminder = buildReminder({
  imageUrl: 'https://example.com/principal.png',
  mainTabLabel: 'Resumen',
  tabs: [
    { id: 't-a', title: 'Pasos', message: 'Paso uno y paso dos.' },
    { id: 't-b', title: 'Afiche', message: '', imageUrl: 'https://example.com/afiche.png' },
  ],
});

describe('ReminderCard', () => {
  it('muestra un aviso simple sin barra de pestañas y con la imagen completa', () => {
    render(<ReminderCard reminder={buildReminder({ imageUrl: 'https://example.com/a.png' })} />);

    expect(screen.getByRole('heading', { name: 'Protocolo sintético' })).toBeInTheDocument();
    expect(screen.getByText('Contenido principal de prueba.')).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();

    const image = screen.getByRole('img', { name: 'Protocolo sintético' });
    expect(image).toHaveAttribute('src', 'https://example.com/a.png');
    expect(image).toHaveClass('object-contain', 'max-h-[60vh]', 'max-w-full');
    expect(image).not.toHaveClass('object-cover');
    expect(screen.getByText('Vigencia 31-12-2026 a 31-01-2027')).toBeInTheDocument();
  });

  it('muestra la vigencia indefinida sin la fecha centinela', () => {
    const { container } = render(
      <ReminderCard reminder={buildReminder({ endDate: '9999-12-31' })} />
    );

    expect(screen.getByText('Vigencia desde 31-12-2026 · indefinida')).toBeInTheDocument();
    expect(container.textContent).not.toContain('9999');
  });

  it('presenta las pestañas con roles ARIA y cambia el panel activo', () => {
    render(<ReminderCard reminder={advancedReminder} />);

    const tablist = screen.getByRole('tablist', { name: 'Secciones del aviso' });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent)).toEqual(['Resumen', 'Pasos', 'Afiche']);
    expect(tabs.map(tab => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1, -1]);

    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('aria-labelledby', tabs[0].id);
    expect(tabs[0]).toHaveAttribute('aria-controls', panel.id);
    expect(within(panel).getByText('Contenido principal de prueba.')).toBeInTheDocument();
    expect(within(panel).getByRole('img', { name: 'Protocolo sintético' })).toHaveAttribute(
      'src',
      'https://example.com/principal.png'
    );

    fireEvent.click(tabs[1]);

    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tabs[1].id);
    expect(screen.getByText('Paso uno y paso dos.')).toBeInTheDocument();
    expect(screen.queryByText('Contenido principal de prueba.')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('recorre las pestañas con flechas, Inicio y Fin', () => {
    render(<ReminderCard reminder={advancedReminder} />);
    const tabs = screen.getAllByRole('tab');
    tabs[0].focus();

    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[1]).toHaveFocus();

    fireEvent.keyDown(tabs[1], { key: 'ArrowRight' });
    expect(tabs[2]).toHaveFocus();
    expect(screen.getByRole('img', { name: 'Protocolo sintético — Afiche' })).toHaveAttribute(
      'src',
      'https://example.com/afiche.png'
    );

    fireEvent.keyDown(tabs[2], { key: 'ArrowRight' });
    expect(tabs[0]).toHaveFocus();
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(tabs[0], { key: 'ArrowLeft' });
    expect(tabs[2]).toHaveFocus();

    fireEvent.keyDown(tabs[2], { key: 'Home' });
    expect(tabs[0]).toHaveFocus();

    fireEvent.keyDown(tabs[0], { key: 'End' });
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true');
  });

  it('vuelve al contenido principal si la pestaña activa desaparece del aviso', () => {
    const { rerender } = render(<ReminderCard reminder={advancedReminder} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Afiche' }));

    rerender(
      <ReminderCard reminder={{ ...advancedReminder, tabs: [advancedReminder.tabs![0]] }} />
    );

    expect(screen.getByRole('tab', { name: 'Resumen' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Contenido principal de prueba.')).toBeInTheDocument();
  });

  it('marca como visto el aviso completo desde cualquier pestaña', () => {
    const onMarkAsRead = vi.fn();
    render(<ReminderCard reminder={advancedReminder} unread onMarkAsRead={onMarkAsRead} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Pasos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Visto' }));

    expect(onMarkAsRead).toHaveBeenCalledWith('rem-sintetico');
  });

  it('usa "General" como nombre de la primera pestaña cuando no se definió', () => {
    render(<ReminderCard reminder={{ ...advancedReminder, mainTabLabel: undefined }} />);

    expect(screen.getAllByRole('tab')[0]).toHaveTextContent('General');
  });

  it('convierte URLs directas y enlaces [texto](url) en hipervínculos seguros en aviso simple y pestañas', () => {
    render(
      <ReminderCard
        reminder={buildReminder({
          message:
            'Descargar extensión: https://example.com/eloisa.zip y ver [Guía oficial](https://example.com/guia).',
          tabs: [
            {
              id: 't-links',
              title: 'Enlaces',
              message:
                'Abrir [Soporte](https://example.com/soporte) sin activar [inseguro](javascript:alert(1)).',
            },
          ],
        })}
      />
    );

    const directLink = screen.getByRole('link', { name: 'https://example.com/eloisa.zip' });
    expect(directLink).toHaveAttribute('href', 'https://example.com/eloisa.zip');
    expect(directLink).toHaveAttribute('target', '_blank');
    expect(directLink).toHaveAttribute('rel', 'noopener noreferrer');

    const labeledLink = screen.getByRole('link', { name: 'Guía oficial' });
    expect(labeledLink).toHaveAttribute('href', 'https://example.com/guia');

    fireEvent.click(screen.getByRole('tab', { name: 'Enlaces' }));
    expect(screen.getByRole('link', { name: 'Soporte' })).toHaveAttribute(
      'href',
      'https://example.com/soporte'
    );
    expect(screen.queryByRole('link', { name: 'inseguro' })).not.toBeInTheDocument();
  });
});

describe('visor de imagen del aviso', () => {
  const openViewer = () => {
    const trigger = screen.getByRole('button', { name: 'Ampliar imagen: Protocolo sintético' });
    trigger.focus();
    fireEvent.click(trigger);
    return trigger;
  };

  it('abre ajustado a la ventana y alterna a tamaño real', () => {
    render(<ReminderCard reminder={buildReminder({ imageUrl: 'https://example.com/a.png' })} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    openViewer();

    const dialog = screen.getByRole('dialog', { name: 'Imagen ampliada: Protocolo sintético' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const fitButton = within(dialog).getByRole('button', { name: 'Ajustar a ventana' });
    const actualButton = within(dialog).getByRole('button', { name: 'Tamaño real' });
    expect(fitButton).toHaveAttribute('aria-pressed', 'true');
    expect(actualButton).toHaveAttribute('aria-pressed', 'false');

    const fitImage = within(dialog).getByRole('img', { name: 'Protocolo sintético' });
    expect(fitImage).toHaveAttribute('src', 'https://example.com/a.png');
    expect(fitImage).toHaveClass('object-contain');
    expect(within(dialog).getByTestId('reminder-image-viewer-stage')).toHaveClass(
      'overflow-hidden'
    );

    fireEvent.click(actualButton);

    expect(actualButton).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByRole('img', { name: 'Protocolo sintético' })).toHaveClass(
      'max-w-none'
    );
    expect(within(dialog).getByTestId('reminder-image-viewer-stage')).toHaveClass('overflow-auto');

    fireEvent.click(fitButton);
    expect(fitButton).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByTestId('reminder-image-viewer-stage')).toHaveClass(
      'overflow-hidden'
    );
  });

  it('enfoca Cerrar al abrir y devuelve el foco a la imagen al cerrar', () => {
    render(<ReminderCard reminder={buildReminder({ imageUrl: 'https://example.com/a.png' })} />);
    const trigger = openViewer();

    const closeButton = within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar' });
    expect(closeButton).toHaveFocus();

    fireEvent.click(closeButton);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('cierra con Escape y con clic en el fondo, pero no con clic en la imagen', () => {
    render(<ReminderCard reminder={buildReminder({ imageUrl: 'https://example.com/a.png' })} />);

    openViewer();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('img'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('reminder-image-viewer-stage'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    openViewer();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('dentro de un modal, Escape cierra sólo el visor', () => {
    const onCloseModal = vi.fn();
    render(
      <BaseModal isOpen onClose={onCloseModal} title="Avisos y recordatorios">
        <ReminderCard reminder={buildReminder({ imageUrl: 'https://example.com/a.png' })} />
      </BaseModal>
    );

    openViewer();
    expect(screen.getAllByRole('dialog')).toHaveLength(2);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Avisos y recordatorios' })).toBeInTheDocument();
    expect(onCloseModal).not.toHaveBeenCalled();

    openViewer();
    fireEvent.click(screen.getByTestId('reminder-image-viewer-stage'));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(onCloseModal).not.toHaveBeenCalled();
  });

  it('amplía la imagen de la pestaña activa', () => {
    render(<ReminderCard reminder={advancedReminder} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Afiche' }));

    fireEvent.click(
      screen.getByRole('button', { name: 'Ampliar imagen: Protocolo sintético — Afiche' })
    );

    const dialog = screen.getByRole('dialog', {
      name: 'Imagen ampliada: Protocolo sintético — Afiche',
    });
    expect(within(dialog).getByRole('img')).toHaveAttribute(
      'src',
      'https://example.com/afiche.png'
    );
  });

  it('al pulsar Escape dentro del compositor de enlaces dentro de BaseModal sólo cierra el compositor', () => {
    const onCloseModal = vi.fn();
    const Wrapper = () => {
      const ref = React.useRef<HTMLTextAreaElement>(null);
      const [message, setMessage] = React.useState('Hola');
      return (
        <BaseModal isOpen onClose={onCloseModal} title="Nuevo aviso">
          <ReminderLinkComposer message={message} textareaRef={ref} onChangeMessage={setMessage} />
          <textarea ref={ref} value={message} onChange={e => setMessage(e.target.value)} />
        </BaseModal>
      );
    };
    render(<Wrapper />);
    fireEvent.click(screen.getByRole('button', { name: 'Agregar enlace' }));
    const urlInput = screen.getByLabelText('URL del enlace');
    urlInput.focus();
    fireEvent.keyDown(urlInput, { key: 'Escape' });

    expect(screen.queryByLabelText('URL del enlace')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Nuevo aviso' })).toBeInTheDocument();
    expect(onCloseModal).not.toHaveBeenCalled();
  });
});
