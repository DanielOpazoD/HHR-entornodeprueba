/**
 * Security bounds & shared-contract verification for the prescription backup
 * Cloud Functions (`functions/lib/prescriptions/`).
 *
 * Prescription types, assignment scopes and retention days are now shared from
 * `src/domain/prescriptions/prescriptionConstants.ts` via
 * `functions/lib/generated/sharedDailyRecordContracts.cjs`.
 */

import { describe, expect, it } from 'vitest';
import fs from 'fs';
import { createRequire } from 'node:module';
import path from 'path';

import {
  PRESCRIPTION_ASSIGNMENT_SCOPES,
  PRESCRIPTION_RETENTION_DAYS,
  PRESCRIPTION_TYPES,
} from '@/domain/prescriptions/prescriptionConstants';

const requireFromHere = createRequire(import.meta.url);
const sharedContracts = requireFromHere(
  '../../../functions/lib/generated/sharedDailyRecordContracts.cjs'
) as {
  PRESCRIPTION_TYPES: readonly string[];
  PRESCRIPTION_ASSIGNMENT_SCOPES: readonly string[];
  PRESCRIPTION_RETENTION_DAYS: number;
};
const { computeExpiresAt } = requireFromHere(
  '../../../functions/lib/prescriptions/prescriptionAccessFunctions.js'
) as {
  computeExpiresAt: (prescriptionType: string, createdAtIso: string) => string;
};

const readProjectFile = (relativePath: string): string => {
  const absolutePath = path.resolve(__dirname, '../../../', relativePath);
  return fs.readFileSync(absolutePath, 'utf8');
};

const accessFunctionsSource = readProjectFile(
  'functions/lib/prescriptions/prescriptionAccessFunctions.js'
);
const pinAuthSource = readProjectFile('functions/lib/prescriptions/prescriptionPinAuth.js');

describe('Prescription shared contract and security bounds', () => {
  it('shares prescription types, scopes and retention days directly from domain constants', () => {
    expect(sharedContracts.PRESCRIPTION_TYPES).toEqual(PRESCRIPTION_TYPES);
    expect(sharedContracts.PRESCRIPTION_ASSIGNMENT_SCOPES).toEqual(PRESCRIPTION_ASSIGNMENT_SCOPES);
    expect(sharedContracts.PRESCRIPTION_RETENTION_DAYS).toBe(PRESCRIPTION_RETENTION_DAYS);
    expect(accessFunctionsSource).toContain(
      "require('../generated/sharedDailyRecordContracts.cjs')"
    );
  });

  it('computes the 30-day monthly backup review window from the shared constant', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const createdAtIso = '2026-05-04T12:00:00.000Z';
    const expectedIso = new Date(
      Date.parse(createdAtIso) + PRESCRIPTION_RETENTION_DAYS * DAY_MS
    ).toISOString();

    for (const type of PRESCRIPTION_TYPES) {
      expect(computeExpiresAt(type, createdAtIso)).toBe(expectedIso);
    }
    expect(computeExpiresAt('legacy_unknown', createdAtIso)).toBe(expectedIso);
  });

  it('enforces 6–12 character PIN bounds and policy v2 rotation on the Cloud Function', () => {
    expect(pinAuthSource).toMatch(/MIN_PIN_LENGTH\s*=\s*6\b/);
    expect(pinAuthSource).toMatch(/MIN_NEW_PIN_LENGTH\s*=\s*6\b/);
    expect(pinAuthSource).toMatch(/MAX_PIN_LENGTH\s*=\s*12\b/);
    expect(pinAuthSource).toMatch(/PIN_POLICY_VERSION\s*=\s*2\b/);
  });

  it('caps each base64 image blob at 4 MB on the Cloud Function', () => {
    expect(accessFunctionsSource).toMatch(/MAX_BASE64_BYTES\s*=\s*4\s*\*\s*1024\s*\*\s*1024/);
  });

  it('uses per-source lockout (5 attempts → 15 min), global circuit-breaker (25 → 15 min) and 24h TTL', () => {
    expect(pinAuthSource).toMatch(/MAX_PIN_FAILED_ATTEMPTS\s*=\s*5\b/);
    expect(pinAuthSource).toMatch(/PIN_LOCKOUT_MINUTES\s*=\s*15\b/);
    expect(pinAuthSource).toMatch(/MAX_GLOBAL_PIN_FAILED_ATTEMPTS\s*=\s*25\b/);
    expect(pinAuthSource).toMatch(/GLOBAL_PIN_LOCKOUT_MINUTES\s*=\s*15\b/);
    expect(pinAuthSource).toMatch(/PIN_LOCKOUT_TTL_MS\s*=\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/);
  });
});
