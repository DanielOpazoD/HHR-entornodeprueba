import React, { useState } from 'react';
import clsx from 'clsx';
import { Info, Syringe } from 'lucide-react';
import {
  DOSE_UNIT_IDS,
  MASS_UNITS,
  isUnitCompatibleWithMass,
  type DoseUnitId,
  type InfusionDilution,
  type MassUnit,
} from '../../domain/infusionCalculator';
import {
  INFUSION_PRESETS,
  INFUSION_PRESET_GROUP_LABELS,
  findInfusionPreset,
  type InfusionPreset,
  type InfusionPresetGroup,
} from '../../domain/infusionPresets';
import { parseLocalizedDecimal } from '../../domain/numberInput';
import {
  formatDilutionLabel,
  presentInfusion,
  type InfusionMode,
  type InfusionPresentation,
} from '../../controllers/infusionPresentation';
import { TONE_BADGE_CLASSES } from '../../controllers/libraryPresentation';
import { PLAUSIBLE_RANGES, plausibleValue, rangeHint } from '../../controllers/plausibleRanges';
import { NumberField, SegmentedControl, SelectField, ToolSection } from './ToolField';
import { ToolFrame, type ToolComponentProps } from './ToolFrame';

export const CUSTOM_PRESET_ID = 'custom';

const PRESET_SELECT_GROUPS = [
  ...(Object.keys(INFUSION_PRESET_GROUP_LABELS) as InfusionPresetGroup[]).map(group => ({
    label: INFUSION_PRESET_GROUP_LABELS[group],
    options: INFUSION_PRESETS.filter(preset => preset.group === group).map(preset => ({
      value: preset.id,
      label: preset.name,
    })),
  })),
  { label: 'Otra', options: [{ value: CUSTOM_PRESET_ID, label: 'Dilución personalizada' }] },
];

const firstCompatibleUnit = (mass: MassUnit): DoseUnitId =>
  DOSE_UNIT_IDS.find(unit => isUnitCompatibleWithMass(unit, mass)) ?? 'mg/h';

const resolvePreset = (presetId: string): InfusionPreset | null =>
  presetId === CUSTOM_PRESET_ID ? null : (findInfusionPreset(presetId) ?? null);

const customDilution = (
  amountText: string,
  amountUnit: MassUnit,
  volumeText: string
): InfusionDilution | null => {
  const amount = parseLocalizedDecimal(amountText);
  const volumeMl = parseLocalizedDecimal(volumeText);
  return amount !== null && volumeMl !== null ? { amount, amountUnit, volumeMl } : null;
};

const RANGE_TONE = { within: 'success', below: 'info', above: 'warning', unknown: 'info' } as const;

interface InfusionResultPanelProps {
  presentation: InfusionPresentation;
  preset: InfusionPreset | null;
}

const InfusionResultPanel: React.FC<InfusionResultPanelProps> = ({ presentation, preset }) => (
  <div className="mt-3" role="status" aria-live="polite" data-testid="infusion-result">
    {presentation.kind === 'idle' && (
      <p className="rounded-lg border border-dashed border-slate-200 px-3 py-3 text-center text-[11px] text-slate-500">
        {presentation.message}
      </p>
    )}
    {presentation.kind === 'error' && (
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-800">
        {presentation.message}
      </p>
    )}
    {presentation.kind === 'result' && (
      <div className="rounded-lg border border-medical-200 bg-medical-50 p-3">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-medical-700">
          {presentation.primaryUnit === 'mL/h' ? 'Velocidad de la bomba' : 'Dosis equivalente'}
        </p>
        <p
          data-testid="infusion-primary-value"
          className="mt-0.5 text-3xl font-bold tabular-nums leading-none text-medical-900"
        >
          {presentation.primaryValue}
          <span className="ml-1.5 text-sm font-semibold text-medical-700">
            {presentation.primaryUnit}
          </span>
        </p>
        <p className="mt-2 text-[11px] tabular-nums text-medical-900/80">
          {presentation.concentrationLabel}
        </p>
        <ul className="mt-1 space-y-0.5 text-[11px] tabular-nums text-medical-900/70">
          {presentation.equivalents.map(item => (
            <li key={item}>≈ {item}</li>
          ))}
        </ul>
        {presentation.range && (
          <p
            data-testid="infusion-range"
            data-assessment={presentation.range.assessment}
            className={clsx(
              'mt-2 rounded-md border px-2 py-1.5 text-[11px] font-semibold',
              TONE_BADGE_CLASSES[RANGE_TONE[presentation.range.assessment]]
            )}
          >
            {presentation.range.label}
            {presentation.range.note && (
              <span className="mt-0.5 block font-normal">{presentation.range.note}</span>
            )}
          </p>
        )}
      </div>
    )}
    {preset && preset.notes.length > 0 && (
      <ul className="mt-2 space-y-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600">
        {preset.notes.map(note => (
          <li key={note} className="flex items-start gap-1.5">
            <Info size={12} className="mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
            <span>{note}</span>
          </li>
        ))}
      </ul>
    )}
  </div>
);

export const InfusionCalculatorTool: React.FC<ToolComponentProps> = ({
  onBack,
  onClose,
  backLabel,
  closeLabel,
}) => {
  const [presetId, setPresetId] = useState<string>(INFUSION_PRESETS[0]?.id ?? CUSTOM_PRESET_ID);
  const [dilutionIndex, setDilutionIndex] = useState(0);
  const [customAmount, setCustomAmount] = useState('');
  const [customMassUnit, setCustomMassUnit] = useState<MassUnit>('mg');
  const [customVolume, setCustomVolume] = useState('250');
  const [weight, setWeight] = useState('');
  const [mode, setMode] = useState<InfusionMode>('dose');
  const [doseText, setDoseText] = useState('');
  const [rateText, setRateText] = useState('');
  const [unit, setUnit] = useState<DoseUnitId>(INFUSION_PRESETS[0]?.defaultUnit ?? 'mg/h');

  const preset = resolvePreset(presetId);
  const presetDilution = preset ? (preset.dilutions[dilutionIndex] ?? preset.dilutions[0]) : null;
  const massUnit: MassUnit = presetDilution ? presetDilution.amountUnit : customMassUnit;
  const allowedUnits: ReadonlyArray<DoseUnitId> = preset
    ? preset.allowedUnits
    : DOSE_UNIT_IDS.filter(candidate => isUnitCompatibleWithMass(candidate, massUnit));
  const dilution: InfusionDilution | null = presetDilution
    ? presetDilution
    : customDilution(customAmount, customMassUnit, customVolume);

  const weightInput = plausibleValue(weight, PLAUSIBLE_RANGES.weightKg);
  const presentation = presentInfusion({
    mode,
    unit,
    weightKg: weightInput.value,
    dilution,
    doseText,
    rateText,
    preset,
  });

  const selectPreset = (nextId: string): void => {
    setPresetId(nextId);
    setDilutionIndex(0);
    const nextPreset = resolvePreset(nextId);
    setUnit(nextPreset ? nextPreset.defaultUnit : firstCompatibleUnit(customMassUnit));
  };

  const selectCustomMassUnit = (nextMass: MassUnit): void => {
    setCustomMassUnit(nextMass);
    if (!isUnitCompatibleWithMass(unit, nextMass)) setUnit(firstCompatibleUnit(nextMass));
  };

  return (
    <ToolFrame
      title="Dilución y velocidad de infusión"
      icon={<Syringe size={16} aria-hidden="true" />}
      onBack={onBack}
      onClose={onClose}
      backLabel={backLabel}
      closeLabel={closeLabel}
      testId="library-tool-infusion"
    >
      <ToolSection title="Fármaco y dilución">
        <SelectField
          id="infusion-preset"
          label="Fármaco"
          value={presetId}
          onChange={selectPreset}
          groups={PRESET_SELECT_GROUPS}
        />
        <div className="mt-2">
          {preset ? (
            <SelectField
              id="infusion-dilution"
              label="Dilución"
              value={String(dilutionIndex)}
              onChange={value => setDilutionIndex(Number(value))}
              options={preset.dilutions.map((item, index) => ({
                value: String(index),
                label: formatDilutionLabel(item),
              }))}
            />
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <NumberField
                id="infusion-custom-amount"
                label="Cantidad"
                value={customAmount}
                onChange={setCustomAmount}
                placeholder="4"
              />
              <SelectField
                id="infusion-custom-unit"
                label="Unidad"
                value={customMassUnit}
                onChange={selectCustomMassUnit}
                options={MASS_UNITS.map(item => ({ value: item, label: item }))}
              />
              <NumberField
                id="infusion-custom-volume"
                label="Volumen"
                unit="mL"
                value={customVolume}
                onChange={setCustomVolume}
                placeholder="250"
              />
            </div>
          )}
        </div>
      </ToolSection>

      <ToolSection title="Paciente y dosis">
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            id="infusion-weight"
            label="Peso"
            unit="kg"
            value={weight}
            onChange={setWeight}
            placeholder="70"
            invalid={weightInput.invalid}
            hint={rangeHint(weightInput, PLAUSIBLE_RANGES.weightKg)}
          />
          <SegmentedControl
            label="Modo de cálculo"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'dose', label: 'Dosis → mL/h' },
              { value: 'rate', label: 'mL/h → Dosis' },
            ]}
          />
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {mode === 'dose' ? (
            <NumberField
              id="infusion-dose"
              label="Dosis indicada"
              value={doseText}
              onChange={setDoseText}
              placeholder="0,1"
            />
          ) : (
            <NumberField
              id="infusion-rate"
              label="Velocidad de la bomba"
              unit="mL/h"
              value={rateText}
              onChange={setRateText}
              placeholder="10"
            />
          )}
          <SelectField
            id="infusion-unit"
            label="Unidad de dosis"
            value={unit}
            onChange={setUnit}
            options={allowedUnits.map(item => ({ value: item, label: item }))}
          />
        </div>
      </ToolSection>

      <InfusionResultPanel presentation={presentation} preset={preset} />
    </ToolFrame>
  );
};
