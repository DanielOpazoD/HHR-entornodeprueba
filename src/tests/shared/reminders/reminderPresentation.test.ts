import { describe, expect, it } from 'vitest';
import {
  formatReminderDateRange,
  formatReminderPriorityLabel,
  formatReminderReadAt,
  formatReminderShiftLabel,
} from '@/features/reminders/domain/reminderPresentation';
import {
  formatReminderLinkToken,
  insertReminderLinkIntoMessage,
  normalizeUserEnteredReminderUrl,
  parseReminderMessageSegments,
} from '@/features/reminders/domain/reminderLinks';

describe('reminderPresentation', () => {
  it('formatea fechas en dd-mm-aaaa', () => {
    expect(formatReminderDateRange('2026-03-15', '2026-03-20')).toBe('15-03-2026 a 20-03-2026');
  });

  it('muestra la vigencia indefinida sin exponer la fecha centinela', () => {
    const range = formatReminderDateRange('2026-12-31', '9999-12-31');

    expect(range).toBe('desde 31-12-2026 · indefinida');
    expect(range).not.toContain('9999');
  });

  it('construye labels de prioridad y turno consistentes', () => {
    expect(formatReminderPriorityLabel(3)).toBe('Prioridad Crítica');
    expect(formatReminderShiftLabel('night')).toBe('Noche');
  });

  it('formatea la hora de lectura con fecha y hora clara en reloj de Rapa Nui', () => {
    // 2026-12-31T16:13:26.765Z -> verano Rapa Nui (UTC-5) = 31-12-2026 · 11:13
    expect(formatReminderReadAt('2026-12-31T16:13:26.765Z')).toBe('31-12-2026 · 11:13');
    // 2026-07-15T18:05:00.000Z -> invierno Rapa Nui (UTC-6) = 15-07-2026 · 12:05
    expect(formatReminderReadAt('2026-07-15T18:05:00.000Z')).toBe('15-07-2026 · 12:05');
    expect(formatReminderReadAt('')).toBe('—');
    expect(formatReminderReadAt('texto-no-iso')).toBe('texto-no-iso');
  });
});

describe('reminderLinks', () => {
  it('convierte URLs directas y enlaces [texto](url) preservando puntuación y paréntesis balanceados', () => {
    expect(
      parseReminderMessageSegments(
        'Descargar (https://github.com/ejemplo/app.zip). Ver [Guía](https://es.wikipedia.org/wiki/Rapa_Nui_(isla)),[Portal](https://hospital.cl).'
      )
    ).toEqual([
      { type: 'text', text: 'Descargar (' },
      {
        type: 'link',
        label: 'https://github.com/ejemplo/app.zip',
        href: 'https://github.com/ejemplo/app.zip',
      },
      { type: 'text', text: '). Ver ' },
      {
        type: 'link',
        label: 'Guía',
        href: 'https://es.wikipedia.org/wiki/Rapa_Nui_(isla)',
      },
      { type: 'text', text: ',' },
      { type: 'link', label: 'Portal', href: 'https://hospital.cl/' },
      { type: 'text', text: '.' },
    ]);
  });

  it('rechaza protocolos peligrosos y normaliza dominios escritos sin https://', () => {
    expect(normalizeUserEnteredReminderUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUserEnteredReminderUrl('data:text/html,hola')).toBeNull();
    expect(normalizeUserEnteredReminderUrl('solo-texto')).toBeNull();
    expect(normalizeUserEnteredReminderUrl('github.com/ejemplo/repo')).toBe(
      'https://github.com/ejemplo/repo'
    );
    expect(
      parseReminderMessageSegments('No abrir [trampa](javascript:alert(1)) ni texto normal.')
    ).toEqual([{ type: 'text', text: 'No abrir [trampa](javascript:alert(1)) ni texto normal.' }]);
  });

  it('arma e inserta enlaces respetando selección y límite de caracteres', () => {
    const token = formatReminderLinkToken('https://example.com/guia.pdf', 'Guía [HHR]');
    expect(token).toBe('[Guía HHR](https://example.com/guia.pdf)');

    const inserted = insertReminderLinkIntoMessage({
      message: 'Revisar documento hoy.',
      selectionStart: 8,
      selectionEnd: 17,
      token: token!,
      maxLength: 2000,
    });
    expect(inserted?.nextMessage).toBe('Revisar [Guía HHR](https://example.com/guia.pdf) hoy.');

    const overflow = insertReminderLinkIntoMessage({
      message: 'abc',
      selectionStart: 3,
      selectionEnd: 3,
      token: token!,
      maxLength: 10,
    });
    expect(overflow).toBeNull();
  });

  it('procesa en tiempo lineal enlaces Markdown incompletos largos sin bloquear el render', () => {
    const longUnfinished = `[Guía](https://example.com/${'a'.repeat(1900)}`;
    const segments = parseReminderMessageSegments(longUnfinished);
    expect(segments).toEqual([
      { type: 'text', text: '[Guía](' },
      {
        type: 'link',
        label: `https://example.com/${'a'.repeat(1900)}`,
        href: `https://example.com/${'a'.repeat(1900)}`,
      },
    ]);
  });
});
