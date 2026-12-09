export const CRITICAL_FIRESTORE_ACCESS_MATRIX = [
  {
    path: 'dailyRecords',
    matchPath: '/dailyRecords/{date}',
    read: 'canReadClinicalData()',
    create:
      'canEdit() && !isRayenClinicalWriteFenceActive(hospitalId) && !isSpecialtyDecisionFenceActive(hospitalId) && createsWithoutClinicalDerivedLayout() && createsWithoutServerOwnedDailyRecordMeta() && hasValidDailyRecordTopLevelShape(date)',
    update:
      'canUpdatePersistedDailyRecord() && preservesServerOwnedClinicalState(hospitalId) && preservesClinicalDerivedLayout() && preservesServerOwnedDailyRecordMeta() && hasValidDailyRecordTopLevelShape(date)',
    delete: 'isAdmin()',
  },
  {
    path: 'clinicalDerived',
    matchPath: '/hospitals/{hospitalId}/dailyRecords/{date}/clinicalDerived/{clinicalEpisodeId}',
    read: 'canReadClinicalData()',
    create: 'false',
    update: 'false',
    delete: 'false',
  },
  {
    path: 'clinicalDocuments',
    matchPath: '/clinicalDocuments/{documentId}',
    read: 'canReadClinicalData()',
    create: 'canCreateClinicalDocument()',
    update: 'canUpdateClinicalDocument()',
    delete: 'canDeleteClinicalDocument()',
  },
  {
    path: 'auditLogs',
    matchPath: '/auditLogs/{logId}',
    read: 'canReadAppendOnlyOperationalLog()',
    create: 'canCreateOwnAuditLogEntry()',
    update: 'false',
    delete: 'false',
  },
  {
    path: 'transferRequests',
    matchPath: '/transferRequests/{transferId}',
    read: 'canReadClinicalData()',
    create: 'false',
    update: 'false',
    delete: 'false',
  },
  {
    path: 'backupFiles',
    matchPath: '/backupFiles/{fileId}',
    read: 'canReadClinicalData()',
    create: 'canCreateEditableHospitalDocument()',
    update: 'canAdminMaintainHospitalDocument()',
    delete: 'canAdminMaintainHospitalDocument()',
  },
  {
    path: 'patients',
    matchPath: '/patients/{rut}',
    read: 'canReadClinicalData()',
    create: 'canEdit() && isValidPatientMasterWrite(rut)',
    update: 'canEdit() && isValidPatientMasterWrite(rut)',
    delete: 'isAdmin()',
  },
  {
    path: 'reminders',
    matchPath: '/reminders/{reminderId}',
    read: 'canReadClinicalData()',
    create: 'isAdmin()',
    update: 'isAdmin()',
    delete: 'isAdmin()',
  },
  {
    path: 'prescriptions',
    matchPath: '/prescriptions/{prescriptionId}',
    read: 'canReadClinicalData()',
    create: 'false',
    update: 'canUpdatePrescription()',
    delete: 'canEdit()',
  },
  {
    path: 'systemHealthUsers',
    matchPath: '/stats/system_health/users/{userId}',
    read: 'isAdmin()',
    create: 'canReportSystemHealth() && isValidSystemHealthWrite(userId)',
    update: 'canReportSystemHealth() && isValidSystemHealthWrite(userId)',
    delete: 'canManageSystemHealthOperations()',
  },
  {
    path: 'systemHealthResolutions',
    matchPath: '/stats/system_health/resolutions/{resolutionId}',
    read: 'isAdmin()',
    create: 'isValidSystemHealthResolutionWrite()',
    update: 'isValidSystemHealthResolutionWrite()',
    delete: 'false',
  },
  {
    path: 'emailRecipientLists',
    matchPath: '/emailRecipientLists/{listId}',
    read: 'canReadClinicalData()',
    create: 'isAdmin()',
    update: 'isAdmin()',
    delete: 'isAdmin()',
  },
  {
    path: 'configRoles',
    matchPath: '/config/roles',
    read: 'isAdmin()',
    create: 'isAdmin() && !isIndividualAccessEnabled()',
    update: 'isAdmin() && !isIndividualAccessEnabled()',
    delete: 'isAdmin() && !isIndividualAccessEnabled()',
  },
  {
    path: 'functionsTelemetry',
    matchPath: '/functionsTelemetry/{entryId}',
    read: 'canReadAppendOnlyOperationalLog()',
    create: 'false',
    update: 'false',
    delete: 'false',
  },
  {
    path: 'configPrescriptionsAccess',
    matchPath: '/config/prescriptionsAccess',
    read: 'isAdmin()',
    create: 'false',
    update: 'false',
    delete: 'false',
  },
  {
    path: 'prescriptionPinLockouts',
    matchPath: '/prescriptionPinLockouts/{sourceKey}',
    read: 'false',
    create: 'false',
    update: 'false',
    delete: 'false',
  },
];

const OPERATIONS = ['read', 'create', 'update', 'delete'];

function findMatchingBrace(source, openBraceIndex) {
  let depth = 0;

  for (let index = openBraceIndex; index < source.length; index += 1) {
    const char = source[index];

    if (char === '{') {
      depth += 1;
    }

    if (char === '}') {
      depth -= 1;

      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

function extractMatchBlock(rules, matchPath) {
  const matchToken = `match ${matchPath}`;
  const matchIndex = rules.indexOf(matchToken);

  if (matchIndex < 0) {
    return null;
  }

  const openBraceIndex = rules.indexOf('{', matchIndex + matchToken.length);
  if (openBraceIndex < 0) {
    return null;
  }

  const closeBraceIndex = findMatchingBrace(rules, openBraceIndex);
  if (closeBraceIndex < 0) {
    return null;
  }

  return rules.slice(openBraceIndex + 1, closeBraceIndex);
}

function collectAllowRules(block) {
  const access = {};
  const allowPattern = /allow\s+([^:]+):\s*if\s+([^;]+);/;
  let depth = 0;

  for (const line of block.split('\n')) {
    const trimmedLine = line.trim();
    const match = depth === 0 ? allowPattern.exec(trimmedLine) : null;

    if (match != null) {
      const operations = match[1].split(',').map(operation => operation.trim());
      const condition = match[2].trim();

      for (const operation of operations.flatMap(operation =>
        operation === 'write' ? ['create', 'update', 'delete'] : [operation]
      )) {
        access[operation] = condition;
      }
    }

    depth += (line.match(/{/g) ?? []).length;
    depth -= (line.match(/}/g) ?? []).length;
  }

  return access;
}

export function buildFirestoreRulesCriticalAccessMatrix(rules) {
  return CRITICAL_FIRESTORE_ACCESS_MATRIX.map(({ path, matchPath }) => {
    const block = extractMatchBlock(rules, matchPath);
    const access = block == null ? {} : collectAllowRules(block);

    return {
      path,
      read: access.read ?? null,
      create: access.create ?? null,
      update: access.update ?? null,
      delete: access.delete ?? null,
    };
  }).filter(entry => OPERATIONS.some(operation => entry[operation] !== null));
}

export function findCriticalAccessMatrixDrift(rules) {
  const actualByPath = new Map(
    buildFirestoreRulesCriticalAccessMatrix(rules).map(entry => [entry.path, entry])
  );
  const issues = [];

  for (const expected of CRITICAL_FIRESTORE_ACCESS_MATRIX) {
    const actual = actualByPath.get(expected.path);

    if (actual == null) {
      issues.push(`${expected.path} expected match ${expected.matchPath} but it was not found`);
      continue;
    }

    for (const operation of OPERATIONS) {
      if (actual[operation] !== expected[operation]) {
        issues.push(
          `${expected.path} ${operation} expected ${expected[operation]} but found ${actual[operation]}`
        );
      }
    }
  }

  return issues;
}
