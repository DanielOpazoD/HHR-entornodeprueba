export type DocumentScanFilterMode = 'color' | 'scanner' | 'grayscale' | 'original';

interface DocumentToneProfile {
  readonly gamma: number;
  readonly paperLift: number;
  readonly shadowBlend: number;
  readonly saturation: number;
}

export const DOCUMENT_TONE_PROFILES: Readonly<
  Record<Exclude<DocumentScanFilterMode, 'original'>, DocumentToneProfile>
> = Object.freeze({
  scanner: { gamma: 1.01, paperLift: 0.58, shadowBlend: 0.9, saturation: 0.32 },
  grayscale: { gamma: 0.96, paperLift: 0.34, shadowBlend: 0.78, saturation: 0 },
  color: { gamma: 0.94, paperLift: 0.25, shadowBlend: 0.7, saturation: 1.05 },
});
