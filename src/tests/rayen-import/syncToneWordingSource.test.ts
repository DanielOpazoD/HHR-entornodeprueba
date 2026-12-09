import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const PERSON_FACING_FAILURE =
  /no se pud|no pudo|falló|fallaron|¡|\balerta\b|\berror (?:al|de|en|desconocido)\b|failed to fetch|networkerror|load failed|\btimeout\b|\bsnapshot\b/i;

const FEATURE = path.resolve(__dirname, '../../features/rayen-import');

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });

/** String literals, template pieces and JSX text: everything a file can put in front of a person. */
const personFacingTexts = (file: string): string[] => {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const texts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isLiteralTypeNode(node))
      return;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    )
      texts.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return texts;
};

/** The administrator's technical panel shows raw values on purpose. */
const ADMIN_TECHNICAL = ['RayenSyncTechnicalMetricsPanel.tsx'];

/**
 * Dialogs opened from the box and the modules that word them. A person reads these while deciding
 * what to confirm, so the stricter wording rule applies: no «error» and no «falla/fallida» either.
 */
const DIALOGS = [
  'EquivalentBedCollisionReview.tsx',
  'NeonatalPlacementReview.tsx',
  'NeonatalSourceChanges.tsx',
  'RayenAdmissionReview.tsx',
  'RayenDayBootstrapButton.tsx',
  'RayenImportDiffReviewParts.tsx',
  'RayenImportPreviewModal.tsx',
  'RayenImportSummaryChips.tsx',
  'RayenNursingShiftProposalModal.tsx',
  'RayenPreviousDayReview.tsx',
  'RayenReportEgresoStamp.tsx',
  'RayenStaffingActivity.tsx',
  'RayenSyncCaseDetail.tsx',
  'RayenSyncHistoryModal.tsx',
  'RayenSyncHistorySections.tsx',
  'RayenSyncIssueActions.tsx',
  'RayenSyncQueueDetails.tsx',
  'RayenSyncRecoveryNotice.tsx',
  'RayenSyncSessionReportButton.tsx',
  'RayenSyncStructuralReviewDetail.tsx',
  'StaffingBoundaryExclusions.tsx',
  'localSyncPresentation.ts',
  'rayenSyncPresentation.ts',
  'rayenSyncRecoveryPresentation.ts',
];

/**
 * Only local-sync stopped sends (SAVE-01) and explicit clinician-decision sections inside preview
 * confirmation may escalate to `SYNC_TONE.action` / `SYNC_TONE_ICON.action`. Informational dialogs,
 * history views, and recoverable notices must stay at `info` or `review`.
 */
const ACTION_TONE_FILES = [
  'EquivalentBedCollisionReview.tsx',
  'NeonatalPlacementReview.tsx',
  'NeonatalSourceChanges.tsx',
  'RayenAdmissionReview.tsx',
  'RayenPreviousDayReview.tsx',
  'RayenSyncQueueDetails.tsx',
  'RayenSyncStatusLine.tsx',
];
const DIALOG_FAILURE = new RegExp(
  `${PERSON_FACING_FAILURE.source}|\\berror\\b|\\bfallas?\\b|\\bfallidas?\\b`,
  'i'
);

/**
 * Colors that are clinical, not sync tone, and stay as they are. Each one names the exact line it
 * may appear on, so a sync state on any other line is still caught.
 */
const CLINICAL_COLORS: ReadonlyArray<{ file: string; line: RegExp; reason: string }> = [
  {
    file: 'RayenImportPreviewModal.tsx',
    line: /text-red-600">\(Fallecido\)</,
    reason: 'clinical mark of a death, not a sync state',
  },
  {
    file: 'RayenNursingShiftProposalModal.tsx',
    line: /<Sun size=\{16\} className="text-amber-500"/,
    reason: 'icon of the day shift, not a sync state',
  },
];

const componentsDirectory = path.join(FEATURE, 'components');
const boxComponentFiles = (excluded: readonly string[]) =>
  sourceFiles(componentsDirectory).filter(file => !excluded.includes(path.basename(file)));

/** Diagnostic prefixes that `getRayenImportErrorMessage` removes before a person reads the text. */
const HIDDEN_DIAGNOSTIC_PREFIXES = ['Structural persist timeout: '];
const shownText = (text: string): string =>
  HIDDEN_DIAGNOSTIC_PREFIXES.reduce(
    (shown, prefix) => (shown.startsWith(prefix) ? shown.slice(prefix.length) : shown),
    text
  );

/** Domain modules whose texts reach the box: capture causes, staffing review, local base check. */
const DOMAIN_FEEDING_BOX = [
  'rayenSnapshotErrorClassification.ts',
  'collectNursingStaffingProposal.ts',
  'rayenStructuralPersistenceBase.ts',
];
/**
 * Domain modules whose texts a person reads in the dialogs: the census review of the history, and
 * the conflict reasons the preview lists as they come («Cambios que requieren revisión», the
 * historical reconstruction list) and the history keeps as each case's «Motivo».
 */
const DOMAIN_FEEDING_DIALOGS = [
  'rayenStructuralIssueExplanation.ts',
  'reconcileCensus.ts',
  'applyEgresoReport.ts',
  'egresoReportEligibility.ts',
  'historicalReconstructionConflicts.ts',
  'historicalSnapshotReconstruction.ts',
  'historicalStatisticalDischargeRecovery.ts',
];

describe('sync box source wording', () => {
  it('names only files that exist in the dialog and exclusion lists', () => {
    const names = readdirSync(componentsDirectory);
    for (const file of [...DIALOGS, ...ADMIN_TECHNICAL, ...CLINICAL_COLORS.map(c => c.file)])
      expect(names, file).toContain(file);
  });

  it('keeps breakdown words and raw technical phrases out of every text the box and its hooks write', () => {
    const files = [
      ...sourceFiles(path.join(FEATURE, 'hooks')),
      ...DOMAIN_FEEDING_BOX.map(file => path.join(FEATURE, 'domain', file)),
      ...boxComponentFiles([...DIALOGS, ...ADMIN_TECHNICAL]),
    ];
    expect(files.length).toBeGreaterThan(60);
    const offending = files.flatMap(file =>
      personFacingTexts(file)
        .filter(text => PERSON_FACING_FAILURE.test(shownText(text)))
        .map(text => `${path.relative(FEATURE, file)}: ${text}`)
    );
    expect(offending).toEqual([]);
  });

  it('words every dialog without breakdown words, «error» or «falla»', () => {
    const files = [
      ...DIALOGS.map(file => path.join(componentsDirectory, file)),
      ...DOMAIN_FEEDING_DIALOGS.map(file => path.join(FEATURE, 'domain', file)),
    ];
    const offending = files.flatMap(file =>
      personFacingTexts(file)
        .filter(text => DIALOG_FAILURE.test(text))
        .map(text => `${path.relative(FEATURE, file)}: ${text}`)
    );
    expect(offending).toEqual([]);
  });

  it('leaves no loose alarm color classes in any box component or dialog', () => {
    const alarmColor = /\b[a-z:-]*(?:red|rose|amber|orange|yellow)-\d{2,3}\b/;
    const offending = boxComponentFiles([]).flatMap(file =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, index) => {
          // Only the clinical token itself is excused; the rest of its line is still inspected.
          const withoutClinicalTokens = CLINICAL_COLORS.filter(
            exception => exception.file === path.basename(file)
          ).reduce(
            (rest, exception) => rest.replace(new RegExp(exception.line.source, 'g'), ''),
            line
          );
          const found = withoutClinicalTokens.match(alarmColor)?.[0];
          return found ? [`${path.basename(file)}:${index + 1}: ${found} (use syncTone.ts)`] : [];
        })
    );
    expect(offending).toEqual([]);
  });

  it('keeps each clinical color exception in use, so a stale one cannot hide a sync color', () => {
    for (const exception of CLINICAL_COLORS) {
      const lines = readFileSync(path.join(componentsDirectory, exception.file), 'utf8').split(
        '\n'
      );
      expect(
        lines.some(line => exception.line.test(line)),
        exception.reason
      ).toBe(true);
    }
  });

  it('restricts SYNC_TONE.action to stopped local sends and explicit preview decision prompts', () => {
    const actionToken = /\bSYNC_TONE(?:_ICON)?\.action\b/;
    const filesUsingAction = boxComponentFiles([])
      .filter(file => actionToken.test(readFileSync(file, 'utf8')))
      .map(file => path.basename(file))
      .sort();
    expect(filesUsingAction).toEqual([...ACTION_TONE_FILES].sort());
  });
});
