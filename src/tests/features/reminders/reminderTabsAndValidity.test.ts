import { describe, expect, it } from 'vitest';
import type { Reminder } from '@/types/reminders';
import {
  buildReminderFromDraft,
  validateReminderDraft,
  type ReminderDraftInput,
} from '@/features/reminders/domain/reminderValidation';
import {
  buildReminderPanels,
  buildReminderTabId,
  buildReminderTabImageFileName,
  listReminderTabImagePaths,
  REMINDER_MAIN_PANEL_ID,
  REMINDER_TABS_MAX,
} from '@/features/reminders/domain/reminderTabs';
import {
  isIndefiniteReminder,
  REMINDER_INDEFINITE_END_DATE,
} from '@/features/reminders/domain/reminderValidity';
import {
  filterVisibleReminders,
  isReminderVisible,
} from '@/features/reminders/domain/reminderVisibility';
import { ReminderSchema } from '@/features/reminders/schemas/reminderSchemas';

const buildDraft = (overrides?: Partial<ReminderDraftInput>): ReminderDraftInput => ({
  title: 'Protocolo sintético',
  message: 'Contenido principal de prueba.',
  type: 'info',
  targetRoles: ['nurse_hospital'],
  targetShifts: ['day'],
  startDate: '2026-12-31',
  endDate: '2027-01-31',
  priority: 2,
  isActive: true,
  ...overrides,
});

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

const metadata = {
  createdBy: 'admin-sintetico',
  createdByName: 'Jefatura de prueba',
  createdAt: '2026-12-31T09:00:00.000Z',
  updatedAt: '2026-12-31T09:00:00.000Z',
};

describe('vigencia indefinida', () => {
  it('reconoce sólo el centinela como vigencia indefinida', () => {
    expect(REMINDER_INDEFINITE_END_DATE).toBe('9999-12-31');
    expect(isIndefiniteReminder(REMINDER_INDEFINITE_END_DATE)).toBe(true);
    expect(isIndefiniteReminder('2027-01-31')).toBe(false);
    expect(isIndefiniteReminder('')).toBe(false);
    expect(isIndefiniteReminder(undefined)).toBe(false);
  });

  it('acepta un borrador indefinido aunque el inicio sea lejano', () => {
    expect(
      validateReminderDraft(
        buildDraft({ startDate: '2031-06-01', endDate: REMINDER_INDEFINITE_END_DATE })
      )
    ).toEqual([]);
  });

  it('sigue exigiendo el inicio en un aviso indefinido', () => {
    expect(
      validateReminderDraft(buildDraft({ startDate: '', endDate: REMINDER_INDEFINITE_END_DATE }))
    ).toEqual([{ field: 'dateRange', message: 'Debes indicar el inicio de la vigencia.' }]);
  });

  it('mantiene la validación de término cuando la vigencia no es indefinida', () => {
    expect(validateReminderDraft(buildDraft({ endDate: '' }))).toEqual([
      { field: 'dateRange', message: 'Debes indicar inicio y fin de vigencia.' },
    ]);
    expect(
      validateReminderDraft(buildDraft({ startDate: '2027-02-01', endDate: '2027-01-31' }))
    ).toEqual([
      {
        field: 'dateRange',
        message: 'La fecha de inicio no puede ser posterior a la fecha de término.',
      },
    ]);
  });

  it('muestra un aviso indefinido desde su inicio y sin fecha de corte', () => {
    const reminder = buildReminder({ endDate: REMINDER_INDEFINITE_END_DATE });
    const context = { role: 'nurse_hospital' as const, shift: 'day' as const };

    expect(isReminderVisible(reminder, { ...context, currentDate: '2026-12-30' })).toBe(false);
    expect(isReminderVisible(reminder, { ...context, currentDate: '2026-12-31' })).toBe(true);
    expect(isReminderVisible(reminder, { ...context, currentDate: '2045-07-15' })).toBe(true);
    expect(
      filterVisibleReminders([reminder, buildReminder({ id: 'rem-vencido' })], {
        ...context,
        currentDate: '2030-01-01',
      }).map(item => item.id)
    ).toEqual(['rem-sintetico']);
  });

  it('el esquema acepta el centinela como fecha de término', () => {
    expect(
      ReminderSchema.safeParse(buildReminder({ endDate: REMINDER_INDEFINITE_END_DATE })).success
    ).toBe(true);
  });
});

describe('validación de pestañas adicionales', () => {
  it('acepta pestañas con mensaje, con imagen guardada o con imagen por subir', () => {
    const draft = buildDraft({
      mainTabLabel: 'Resumen',
      tabs: [
        { id: 't-a', title: 'Pasos', message: 'Paso uno.' },
        { id: 't-b', title: 'Afiche', message: '', imageUrl: 'https://example.com/afiche.png' },
        { id: 't-c', title: 'Flujograma', message: '   ' },
      ],
    });

    expect(validateReminderDraft(draft, { tabIdsWithPendingImage: ['t-c'] })).toEqual([]);
  });

  it('exige título en cada pestaña y lo limita a 40 caracteres', () => {
    expect(
      validateReminderDraft(buildDraft({ tabs: [{ id: 't-a', title: '  ', message: 'Texto' }] }))
    ).toEqual([{ field: 'tabs.0', message: 'La pestaña 2 necesita un título.' }]);

    expect(
      validateReminderDraft(
        buildDraft({ tabs: [{ id: 't-a', title: 'T'.repeat(41), message: 'Texto' }] })
      )
    ).toEqual([
      {
        field: 'tabs.0',
        message: 'El título de la pestaña 2 no puede superar los 40 caracteres.',
      },
    ]);
  });

  it('exige mensaje o imagen y limita el mensaje a 2000 caracteres', () => {
    expect(
      validateReminderDraft(
        buildDraft({
          tabs: [
            { id: 't-a', title: 'Pasos', message: 'Texto' },
            { id: 't-b', title: 'Vacía', message: '' },
          ],
        })
      )
    ).toEqual([{ field: 'tabs.1', message: 'La pestaña 3 necesita un mensaje o una imagen.' }]);

    expect(
      validateReminderDraft(
        buildDraft({ tabs: [{ id: 't-a', title: 'Larga', message: 'M'.repeat(2001) }] })
      )
    ).toEqual([
      {
        field: 'tabs.0',
        message: 'El mensaje de la pestaña 2 no puede superar los 2000 caracteres.',
      },
    ]);
  });

  it('rechaza más de seis pestañas, ids repetidos y un nombre largo de la primera pestaña', () => {
    const tooMany = Array.from({ length: REMINDER_TABS_MAX + 1 }, (_, index) => ({
      id: `t-${index}`,
      title: `Pestaña ${index}`,
      message: 'Texto',
    }));
    expect(validateReminderDraft(buildDraft({ tabs: tooMany }))).toEqual([
      { field: 'tabs', message: 'Un aviso admite como máximo 6 pestañas adicionales.' },
    ]);

    expect(
      validateReminderDraft(
        buildDraft({
          tabs: [
            { id: 't-a', title: 'Uno', message: 'Texto' },
            { id: 't-a', title: 'Dos', message: 'Texto' },
          ],
        })
      )
    ).toEqual([expect.objectContaining({ field: 'tabs.1' })]);

    expect(
      validateReminderDraft(
        buildDraft({
          mainTabLabel: 'N'.repeat(41),
          tabs: [{ id: 't-a', title: 'Uno', message: 'Texto' }],
        })
      )
    ).toEqual([expect.objectContaining({ field: 'mainTabLabel' })]);
  });

  it('ignora el nombre de la primera pestaña cuando no hay pestañas adicionales', () => {
    expect(validateReminderDraft(buildDraft({ mainTabLabel: 'N'.repeat(80), tabs: [] }))).toEqual(
      []
    );
  });
});

describe('buildReminderFromDraft con pestañas', () => {
  it('no agrega claves de pestañas a un aviso simple', () => {
    const reminder = buildReminderFromDraft(
      'rem-nuevo',
      buildDraft({ tabs: [], mainTabLabel: 'Resumen' }),
      metadata
    );

    expect('tabs' in reminder).toBe(false);
    expect('mainTabLabel' in reminder).toBe(false);
  });

  it('recorta textos, respeta el orden y conserva la imagen guardada de cada pestaña', () => {
    const previous = buildReminder({
      tabs: [
        {
          id: 't-a',
          title: 'Afiche',
          message: '',
          imageUrl: 'https://example.com/afiche.png',
          imagePath: 'reminders/hhr/rem-sintetico/tab-t-a-afiche.png',
        },
      ],
    });
    const reminder = buildReminderFromDraft(
      'rem-sintetico',
      buildDraft({
        mainTabLabel: '  Resumen  ',
        tabs: [
          { id: 't-b', title: '  Pasos  ', message: '  Paso uno.  ' },
          // La URL del borrador no se usa: manda la imagen ya guardada de la misma pestaña.
          { id: 't-a', title: 'Afiche', message: '', imageUrl: 'https://example.com/otra.png' },
        ],
      }),
      metadata,
      previous
    );

    expect(reminder.mainTabLabel).toBe('Resumen');
    expect(reminder.tabs).toEqual([
      { id: 't-b', title: 'Pasos', message: 'Paso uno.' },
      {
        id: 't-a',
        title: 'Afiche',
        message: '',
        imageUrl: 'https://example.com/afiche.png',
        imagePath: 'reminders/hhr/rem-sintetico/tab-t-a-afiche.png',
      },
    ]);
    expect(ReminderSchema.safeParse(reminder).success).toBe(true);
  });

  it('omite mainTabLabel vacío aunque haya pestañas', () => {
    const reminder = buildReminderFromDraft(
      'rem-nuevo',
      buildDraft({ mainTabLabel: '   ', tabs: [{ id: 't-a', title: 'Pasos', message: 'Uno' }] }),
      metadata
    );

    expect(reminder.tabs).toHaveLength(1);
    expect('mainTabLabel' in reminder).toBe(false);
  });
});

describe('esquema y utilidades de pestañas', () => {
  it('lee avisos antiguos sin pestañas y avisos avanzados con pestañas', () => {
    const legacy = ReminderSchema.safeParse(buildReminder());
    expect(legacy.success).toBe(true);
    expect(legacy.success && 'tabs' in legacy.data).toBe(false);

    const advanced = ReminderSchema.safeParse(
      buildReminder({
        mainTabLabel: 'Resumen',
        tabs: [{ id: 't-a', title: 'Sólo imagen pendiente', message: '' }],
      })
    );
    expect(advanced.success).toBe(true);
  });

  it('rechaza pestañas fuera de los límites', () => {
    const tab = { id: 't-a', title: 'Pasos', message: 'Texto' };
    expect(
      ReminderSchema.safeParse(buildReminder({ tabs: [{ ...tab, title: 'T'.repeat(41) }] })).success
    ).toBe(false);
    expect(
      ReminderSchema.safeParse(buildReminder({ tabs: [{ ...tab, message: 'M'.repeat(2001) }] }))
        .success
    ).toBe(false);
    expect(
      ReminderSchema.safeParse(
        buildReminder({
          tabs: Array.from({ length: 7 }, (_, index) => ({ ...tab, id: `t-${index}` })),
        })
      ).success
    ).toBe(false);
  });

  it('arma los paneles con el contenido principal primero', () => {
    const panels = buildReminderPanels(
      buildReminder({
        imageUrl: 'https://example.com/principal.png',
        tabs: [{ id: 't-a', title: 'Pasos', message: 'Paso uno.' }],
      })
    );

    expect(panels.map(panel => [panel.id, panel.label])).toEqual([
      [REMINDER_MAIN_PANEL_ID, 'General'],
      ['t-a', 'Pasos'],
    ]);
    expect(panels[0].imageUrl).toBe('https://example.com/principal.png');
    expect(panels[1].imageAlt).toBe('Protocolo sintético — Pasos');
    expect(buildReminderPanels(buildReminder({ mainTabLabel: ' Resumen ' }))[0].label).toBe(
      'Resumen'
    );
  });

  it('genera ids y nombres de archivo propios de cada pestaña', () => {
    const first = buildReminderTabId();
    const second = buildReminderTabId();
    expect(first).toMatch(/^t[a-z0-9]+$/);
    expect(first).not.toBe(second);
    expect(buildReminderTabImageFileName('t-a', 'afiche.png')).toBe('tab-t-a-afiche.png');
    expect(buildReminderTabImageFileName('t-b', 'afiche.png')).not.toBe(
      buildReminderTabImageFileName('t-a', 'afiche.png')
    );
  });

  it('lista sólo las rutas de imagen existentes', () => {
    expect(listReminderTabImagePaths(undefined)).toEqual([]);
    expect(
      listReminderTabImagePaths([
        { id: 't-a', title: 'Uno', message: 'Texto' },
        {
          id: 't-b',
          title: 'Dos',
          message: '',
          imageUrl: 'https://example.com/b.png',
          imagePath: 'reminders/b.png',
        },
      ])
    ).toEqual(['reminders/b.png']);
  });
});
