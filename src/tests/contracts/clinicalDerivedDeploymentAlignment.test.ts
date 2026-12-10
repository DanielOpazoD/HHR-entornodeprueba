/**
 * The rules, the index exemptions and the storage-policy operator spell the clinicalDerived
 * contract names as literals. Renaming a constant or moving another field must fail here instead
 * of silently leaving the rules guard or an exemption behind.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLINICAL_DERIVED_COLLECTION,
  CLINICAL_DERIVED_LAYOUT_FIELD,
  CLINICAL_DERIVED_MOVED_FIELDS,
} from '@/services/storage/clinicalDerivedContract';

const read = (file: string) => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
const { CLINICAL_DERIVED_PREVIOUS_FIELD } = createRequire(import.meta.url)(
  '../../../functions/lib/daily-record/clinicalDerivedStore.js'
) as { CLINICAL_DERIVED_PREVIOUS_FIELD: string };

type FieldOverride = { collectionGroup: string; fieldPath: string; indexes: unknown[] };

describe('clinicalDerived contract · deployment artifacts', () => {
  const matchPath = `/hospitals/{hospitalId}/dailyRecords/{date}/${CLINICAL_DERIVED_COLLECTION}/{clinicalEpisodeId}`;

  it('the rules guard the episode collection and the day marker by their contract names', () => {
    const rules = read('firestore.rules');
    const ruleHeader = `match ${matchPath} {`;
    const ruleStart = rules.indexOf(ruleHeader);
    expect(ruleStart).toBeGreaterThan(-1);
    const bodyStart = ruleStart + ruleHeader.length;
    const ruleBlock = rules.slice(bodyStart, rules.indexOf('}', bodyStart));
    expect(ruleBlock).toContain('allow create, update, delete: if false;');
    expect(rules).toContain(`['${CLINICAL_DERIVED_LAYOUT_FIELD}']`);
    expect(rules).toContain(`('${CLINICAL_DERIVED_LAYOUT_FIELD}' in resource.data)`);
  });

  it('every moved field is exempt from indexing in the episode collection group', () => {
    const { fieldOverrides } = JSON.parse(read('firestore.indexes.json')) as {
      fieldOverrides: FieldOverride[];
    };
    const policy = read('scripts/apply-firestore-storage-policy.mjs');
    for (const field of CLINICAL_DERIVED_MOVED_FIELDS) {
      expect(
        fieldOverrides.find(
          entry =>
            entry.collectionGroup === CLINICAL_DERIVED_COLLECTION && entry.fieldPath === field
        )
      ).toEqual({ collectionGroup: CLINICAL_DERIVED_COLLECTION, fieldPath: field, indexes: [] });
      expect(policy).toContain(`'${CLINICAL_DERIVED_COLLECTION}/${field}'`);
    }
  });

  it('the run-copy field the server writes (D11) is exempt from indexing in history', () => {
    const { fieldOverrides } = JSON.parse(read('firestore.indexes.json')) as {
      fieldOverrides: FieldOverride[];
    };
    expect(
      fieldOverrides.find(
        entry =>
          entry.collectionGroup === 'history' && entry.fieldPath === CLINICAL_DERIVED_PREVIOUS_FIELD
      )
    ).toEqual({
      collectionGroup: 'history',
      fieldPath: CLINICAL_DERIVED_PREVIOUS_FIELD,
      indexes: [],
    });
    expect(read('scripts/apply-firestore-storage-policy.mjs')).toContain(
      `'history/${CLINICAL_DERIVED_PREVIOUS_FIELD}'`
    );
  });
});
