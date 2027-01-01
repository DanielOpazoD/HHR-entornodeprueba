import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const controlsCss = fs.readFileSync('src/styles/controls.css', 'utf8');
const read = (file: string) => fs.readFileSync(file, 'utf8');

// Tabs, filters and toggles that used to mark the chosen option with hand-made dark slate.
const SELECTED_STATE_FILES = [
  'src/components/layout/MyAccountModal.tsx',
  'src/features/laboratory/components/LabTrendToolbar.tsx',
  'src/features/laboratory/components/LabViewerComparisonToolbar.tsx',
  'src/features/reminders/components/admin/ReminderFormModal.tsx',
];

describe('selected state', () => {
  it('is one look: light teal with the action text colour, never a solid fill', () => {
    const rule = controlsCss.match(/\.hhr-selected\s*\{[^}]*\}/)?.[0] ?? '';

    expect(rule).toContain('background-color: var(--color-teal-50,');
    expect(rule).toContain('color: var(--color-primary-text,');
    expect(rule).not.toContain('--accent');
    expect(rule).not.toContain('--color-primary,');
  });

  it.each(SELECTED_STATE_FILES)('%s marks the chosen option with it', file => {
    const source = read(file);

    expect(source).toContain('hhr-selected');
    // The chosen option of a conditional class: `? 'bg-slate-800 text-white'`.
    expect(source).not.toMatch(/\?\s*'[^']*bg-(?:slate-[89]|sky-6)00[^']*text-white/);
  });

  it('leaves the date strip alone: it tells today, past and future days apart by colour', () => {
    const dateStrip = read('src/components/layout/date-strip/DateStripDayButtons.tsx');

    expect(dateStrip).not.toContain('hhr-selected');
    expect(dateStrip).toContain("'bg-slate-800 text-white font-semibold border-slate-800'");
  });

  it('gives the day-restore form the app field instead of unstyled native inputs', () => {
    const form = read('src/features/admin/components/DailyRecordRestorePanel.tsx');

    const inputs = form.match(/<input\s+className="[^"]*"/g) ?? [];
    expect(inputs).toHaveLength(4);
    for (const input of inputs) expect(input).toContain('hhr-field');
  });
});
