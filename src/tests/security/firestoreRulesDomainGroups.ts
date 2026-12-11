import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { describe, it } from 'vitest';

import type { FirestoreRulesHarness } from './firestoreRulesTestHarness';

export function registerFirestoreRulesDomainGroups({
  unauth,
  authed,
  admin,
  nurse,
  doctor,
  specialist,
  specialistWithoutClaim,
  doctorWithoutClaim,
  editor,
  firestoreForUser,
  NOW_MS,
  CURRENT_RECORD_DATE,
  setupDoc,
  setupDocBypass,
}: FirestoreRulesHarness): void {
  describe('Clinical Documents Collection', () => {
    const clinicalDocumentPath = 'hospitals/H1/clinicalDocuments/doc-1';
    const buildClinicalDocumentPayload = (uid: string, email: string) => ({
      id: 'doc-1',
      documentType: 'epicrisis',
      templateId: 'epicrisis',
      title: 'Epicrisis médica',
      episodeKey: '157894824__2026-03-04',
      patientRut: '15.789.482-4',
      status: 'draft',
      isActiveEpisodeDocument: true,
      isLocked: false,
      currentVersion: 1,
      audit: {
        createdAt: new Date(NOW_MS).toISOString(),
        createdBy: { uid, email },
        updatedAt: new Date(NOW_MS).toISOString(),
      },
    });
    const clinicalDocumentPayload = buildClinicalDocumentPayload(
      'user_doctor',
      'doctor@example.com'
    );

    it('Doctors can create clinical documents with their own author uid and email and cannot forge either', async () => {
      await assertFails(
        doctor()
          .doc(clinicalDocumentPath)
          .set(buildClinicalDocumentPayload('forged_uid', 'other@example.com'))
      );
      await assertFails(
        doctor()
          .doc(clinicalDocumentPath)
          .set(buildClinicalDocumentPayload('user_doctor', 'forged@example.com'))
      );
      await assertFails(
        doctor()
          .doc(clinicalDocumentPath)
          .set({
            ...clinicalDocumentPayload,
            audit: { createdAt: new Date(NOW_MS).toISOString() },
          })
      );
      await assertSucceeds(doctor().doc(clinicalDocumentPath).set(clinicalDocumentPayload));
    });

    it('Specialists can create and update draft clinical documents with their own author uid', async () => {
      const specialistPayload = buildClinicalDocumentPayload(
        'user_specialist',
        'specialist@example.com'
      );
      await assertFails(specialist().doc(clinicalDocumentPath).set(clinicalDocumentPayload));
      await assertSucceeds(specialist().doc(clinicalDocumentPath).set(specialistPayload));
      await assertSucceeds(
        specialist()
          .doc(clinicalDocumentPath)
          .update({
            title: 'Epicrisis especialista',
            currentVersion: 2,
            'audit.updatedAt': new Date(NOW_MS + 1).toISOString(),
          })
      );
    });

    it('Specialists resolved via config/roles can create and update draft clinical documents', async () => {
      const dynamicSpecialistPayload = buildClinicalDocumentPayload(
        'user_specialist_dynamic',
        'specialist.dynamic@example.com'
      );
      await assertSucceeds(
        specialistWithoutClaim().doc(clinicalDocumentPath).set(dynamicSpecialistPayload)
      );
      await assertSucceeds(
        specialistWithoutClaim()
          .doc(clinicalDocumentPath)
          .update({
            title: 'Epicrisis especialista dinámica',
            currentVersion: 2,
            'audit.updatedAt': new Date(NOW_MS + 1).toISOString(),
          })
      );
    });

    it('Specialists cannot sign clinical documents through Firestore writes', async () => {
      await setupDoc(admin(), clinicalDocumentPath, clinicalDocumentPayload);

      await assertFails(
        specialist()
          .doc(clinicalDocumentPath)
          .update({
            status: 'signed',
            'audit.signedAt': new Date(NOW_MS + 1).toISOString(),
          })
      );
    });

    it('Specialists cannot modify a clinical document once it is signed', async () => {
      await setupDoc(admin(), clinicalDocumentPath, {
        ...clinicalDocumentPayload,
        status: 'signed',
      });

      await assertFails(
        specialist()
          .doc(clinicalDocumentPath)
          .update({
            title: 'Intento de cambio posterior a firma',
            currentVersion: 3,
            'audit.updatedAt': new Date(NOW_MS + 2).toISOString(),
          })
      );
    });

    it('Regular authenticated users cannot create clinical documents', async () => {
      await assertFails(
        authed()
          .doc(clinicalDocumentPath)
          .set(buildClinicalDocumentPayload('user_basic', 'user@example.com'))
      );
    });

    it('Nurses and editors cannot create clinical documents', async () => {
      await assertFails(
        nurse()
          .doc(clinicalDocumentPath)
          .set(buildClinicalDocumentPayload('user_nurse', 'hospitalizados@hospitalhangaroa.cl'))
      );
      await assertFails(
        editor()
          .doc(clinicalDocumentPath)
          .set(buildClinicalDocumentPayload('user_editor', 'editor@example.com'))
      );
    });

    it('Doctors resolved via config/roles can create clinical documents', async () => {
      await setupDoc(admin(), 'config/roles', {
        'daniel.opazo@hospitalhangaroa.cl': 'admin',
        'doctor.allowed@example.com': 'doctor_urgency',
      });

      await assertSucceeds(
        doctorWithoutClaim()
          .doc(clinicalDocumentPath)
          .set(
            buildClinicalDocumentPayload('user_doctor_allowed_only', 'doctor.allowed@example.com')
          )
      );
    });

    it('Doctors resolved via config/roles can update an existing draft clinical document', async () => {
      await setupDoc(admin(), 'config/roles', {
        'daniel.opazo@hospitalhangaroa.cl': 'admin',
        'doctor.allowed@example.com': 'doctor_urgency',
      });
      await setupDoc(admin(), clinicalDocumentPath, clinicalDocumentPayload);

      await assertSucceeds(
        doctorWithoutClaim()
          .doc(clinicalDocumentPath)
          .update({
            title: 'Epicrisis médica actualizada',
            currentVersion: 2,
            'audit.updatedAt': new Date(NOW_MS + 1).toISOString(),
          })
      );
    });

    it('Nurses and editors cannot update clinical documents', async () => {
      await setupDoc(admin(), clinicalDocumentPath, clinicalDocumentPayload);
      await assertFails(
        nurse()
          .doc(clinicalDocumentPath)
          .update({
            title: 'Cambio enfermería no permitido',
            currentVersion: 2,
            'audit.updatedAt': new Date(NOW_MS + 1).toISOString(),
          })
      );
      await assertFails(
        editor()
          .doc(clinicalDocumentPath)
          .update({
            title: 'Cambio editor no permitido',
            currentVersion: 2,
            'audit.updatedAt': new Date(NOW_MS + 1).toISOString(),
          })
      );
    });

    it('Delete is globally allowed only for admin and denied for non-author clinical roles', async () => {
      const otherAuthorPayload = buildClinicalDocumentPayload(
        'other_author_uid',
        'other.author@example.com'
      );
      await setupDoc(admin(), clinicalDocumentPath, otherAuthorPayload);
      await assertSucceeds(admin().doc(clinicalDocumentPath).delete());

      await setupDoc(admin(), clinicalDocumentPath, otherAuthorPayload);
      await assertFails(doctor().doc(clinicalDocumentPath).delete());

      await setupDoc(admin(), clinicalDocumentPath, otherAuthorPayload);
      await assertFails(nurse().doc(clinicalDocumentPath).delete());

      await setupDoc(admin(), clinicalDocumentPath, otherAuthorPayload);
      await assertFails(editor().doc(clinicalDocumentPath).delete());

      await setupDoc(admin(), clinicalDocumentPath, otherAuthorPayload);
      await assertFails(authed().doc(clinicalDocumentPath).delete());
    });

    it('Document authors can delete their own active unlocked clinical document', async () => {
      await setupDoc(admin(), clinicalDocumentPath, {
        ...clinicalDocumentPayload,
        isActiveEpisodeDocument: true,
        isLocked: false,
        audit: {
          ...clinicalDocumentPayload.audit,
          createdBy: {
            uid: 'user_specialist',
            email: 'specialist@example.com',
            displayName: 'Especialista Test',
            role: 'doctor_specialist',
          },
        },
      });

      await assertSucceeds(specialist().doc(clinicalDocumentPath).delete());

      await setupDoc(admin(), clinicalDocumentPath, {
        ...clinicalDocumentPayload,
        isActiveEpisodeDocument: true,
        isLocked: true,
        audit: {
          ...clinicalDocumentPayload.audit,
          createdBy: {
            uid: 'user_specialist',
            email: 'specialist@example.com',
            displayName: 'Especialista Test',
            role: 'doctor_specialist',
          },
        },
      });

      await assertFails(specialist().doc(clinicalDocumentPath).delete());

      await setupDoc(admin(), clinicalDocumentPath, {
        ...clinicalDocumentPayload,
        isActiveEpisodeDocument: true,
        isLocked: true,
        audit: {
          ...clinicalDocumentPayload.audit,
          createdBy: {
            uid: 'user_specialist',
            email: 'specialist@example.com',
            displayName: 'Especialista Test',
            role: 'doctor_specialist',
          },
        },
      });

      await assertSucceeds(admin().doc(clinicalDocumentPath).delete());
    });

    it('Document authors can delete by email when a legacy uid no longer matches', async () => {
      await setupDoc(admin(), clinicalDocumentPath, {
        ...clinicalDocumentPayload,
        isActiveEpisodeDocument: true,
        isLocked: false,
        audit: {
          ...clinicalDocumentPayload.audit,
          createdBy: {
            uid: 'legacy_specialist_uid',
            email: 'specialist@example.com',
            displayName: 'Especialista Test',
            role: 'doctor_specialist',
          },
        },
      });

      await assertSucceeds(
        firestoreForUser('rotated_specialist_uid', {
          email: 'specialist@example.com',
          role: 'doctor_specialist',
        })
          .doc(clinicalDocumentPath)
          .delete()
      );

      await setupDoc(admin(), clinicalDocumentPath, {
        ...clinicalDocumentPayload,
        isActiveEpisodeDocument: true,
        isLocked: false,
        audit: {
          ...clinicalDocumentPayload.audit,
          createdBy: {
            uid: 'legacy_specialist_uid',
            email: 'unconfigured.author@example.com',
            displayName: 'Especialista Test',
            role: 'doctor_specialist',
          },
        },
      });

      await assertFails(
        firestoreForUser('other_specialist_uid', {
          email: 'other.specialist@example.com',
          role: 'doctor_specialist',
        })
          .doc(clinicalDocumentPath)
          .delete()
      );

      await assertFails(
        firestoreForUser('viewer_with_author_email', {
          email: 'unconfigured.author@example.com',
          role: 'viewer',
        })
          .doc(clinicalDocumentPath)
          .delete()
      );
    });
  });

  describe('Clinical Attachments Collection', () => {
    const clinicalAttachmentPath = 'hospitals/H1/clinicalAttachments/att-1';
    const clinicalAttachmentPayload = {
      id: 'att-1',
      hospitalId: 'H1',
      patientRut: '15.789.482-4',
      patientRutKey: '15789482-4',
      patientName: 'Paciente Test',
      episodeKey: '157894824__2026-03-04',
      documentId: 'doc-1',
      documentType: 'epicrisis',
      storagePath: 'clinical-attachments/H1/15789482-4/157894824__2026-03-04/att-1/informe.pdf',
      downloadUrl: 'https://example.test/informe.pdf',
      originalFileName: 'informe.pdf',
      displayName: 'informe.pdf',
      contentType: 'application/pdf',
      fileKind: 'pdf',
      sizeBytes: 1024,
      status: 'active',
      createdAt: new Date(NOW_MS).toISOString(),
      createdBy: {
        uid: 'user_doctor',
        email: 'doctor@example.com',
        displayName: 'Doctor Test',
        role: 'doctor_urgency',
      },
      updatedAt: new Date(NOW_MS).toISOString(),
      updatedBy: {
        uid: 'user_doctor',
        email: 'doctor@example.com',
        displayName: 'Doctor Test',
        role: 'doctor_urgency',
      },
    };

    it('allows clinical write roles to create attachment metadata', async () => {
      await assertSucceeds(doctor().doc(clinicalAttachmentPath).set(clinicalAttachmentPayload));
      await assertSucceeds(
        specialist()
          .doc('hospitals/H1/clinicalAttachments/att-specialist')
          .set({
            ...clinicalAttachmentPayload,
            id: 'att-specialist',
          })
      );
      await assertSucceeds(
        nurse()
          .doc('hospitals/H1/clinicalAttachments/att-nurse')
          .set({
            ...clinicalAttachmentPayload,
            id: 'att-nurse',
          })
      );
      await assertSucceeds(
        editor()
          .doc('hospitals/H1/clinicalAttachments/att-editor')
          .set({
            ...clinicalAttachmentPayload,
            id: 'att-editor',
          })
      );
    });

    it('allows clinical write roles to mark attachment metadata as deleted', async () => {
      await setupDoc(admin(), clinicalAttachmentPath, clinicalAttachmentPayload);

      await assertSucceeds(
        doctor()
          .doc(clinicalAttachmentPath)
          .update({
            status: 'deleted',
            deletedAt: new Date(NOW_MS + 1).toISOString(),
            updatedAt: new Date(NOW_MS + 1).toISOString(),
          })
      );
    });

    it('keeps viewers read-only for attachment metadata', async () => {
      await setupDoc(admin(), clinicalAttachmentPath, clinicalAttachmentPayload);

      await assertSucceeds(authed().doc(clinicalAttachmentPath).get());
      await assertFails(
        authed()
          .doc('hospitals/H1/clinicalAttachments/att-viewer')
          .set({
            ...clinicalAttachmentPayload,
            id: 'att-viewer',
          })
      );
      await assertFails(
        authed()
          .doc(clinicalAttachmentPath)
          .update({
            status: 'deleted',
            updatedAt: new Date(NOW_MS + 1).toISOString(),
          })
      );
    });
  });

  describe('Export Passwords', () => {
    const exportPath = 'hospitals/H1/exportPasswords/2025-01-01';

    it('Admins can read export passwords', async () => {
      await setupDoc(admin(), exportPath, { password: 'secret' });
      await assertSucceeds(admin().doc(exportPath).get());
    });

    it('Non-admins cannot read export passwords', async () => {
      await setupDoc(admin(), exportPath, { password: 'secret' });
      await assertFails(authed().doc(exportPath).get());
      await assertFails(nurse().doc(exportPath).get());
      await assertFails(specialist().doc(exportPath).get());
    });

    it('Unauthenticated users cannot read export passwords', async () => {
      await assertFails(unauth().doc(exportPath).get());
    });

    it('Admins can write export passwords', async () => {
      await assertSucceeds(admin().doc(exportPath).set({ password: 'secret' }));
    });

    it('Non-admins cannot write export passwords', async () => {
      await assertFails(authed().doc(exportPath).set({ password: 'secret' }));
    });
  });

  describe('Wound Care Mobile Upload Sessions (retired)', () => {
    const sessionPath = 'hospitals/H1/woundCareMobileUploadSessions/session-1';

    it('Denies all client access after retiring mobile QR upload sessions', async () => {
      await setupDocBypass(sessionPath, { status: 'active', patientRut: '12.345.678-5' });
      await assertFails(admin().doc(sessionPath).get());
      await assertFails(admin().doc(sessionPath).set({ status: 'active' }));
      await assertFails(nurse().doc(sessionPath).get());
      await assertFails(authed().doc(sessionPath).get());
      await assertFails(specialist().doc(sessionPath).get());
      await assertFails(unauth().doc(sessionPath).get());
    });
  });

  describe('Global Email Recipient Lists', () => {
    const emailListPath = 'emailRecipientLists/census-default';

    it('Admins can read and write global email recipient lists', async () => {
      await assertSucceeds(
        admin()
          .doc(emailListPath)
          .set({
            name: 'Lista global',
            recipients: ['uno@hospital.cl'],
            scope: 'global',
          })
      );
      await assertSucceeds(admin().doc(emailListPath).get());
    });

    it('Nurses can read but cannot write global email recipient lists', async () => {
      await assertSucceeds(
        admin()
          .doc(emailListPath)
          .set({
            name: 'Lista global',
            recipients: ['uno@hospital.cl'],
            scope: 'global',
          })
      );
      await assertSucceeds(nurse().doc(emailListPath).get());
      await assertFails(
        nurse()
          .doc(emailListPath)
          .set({
            name: 'Lista global',
            recipients: ['externo@gmail.com'],
            scope: 'global',
          })
      );
      await assertFails(nurse().doc(emailListPath).delete());
    });

    it('Editors can read but cannot write global email recipient lists', async () => {
      await assertSucceeds(
        admin()
          .doc(emailListPath)
          .set({
            name: 'Lista global',
            recipients: ['uno@hospital.cl'],
            scope: 'global',
          })
      );
      await assertSucceeds(editor().doc(emailListPath).get());
      await assertFails(
        editor()
          .doc(emailListPath)
          .set({
            name: 'Lista global',
            recipients: ['externo@gmail.com'],
            scope: 'global',
          })
      );
    });

    it('Regular users cannot write global email recipient lists', async () => {
      await assertFails(
        authed()
          .doc(emailListPath)
          .set({
            name: 'Lista global',
            recipients: ['uno@hospital.cl'],
            scope: 'global',
          })
      );
    });

    it('Unauthenticated users cannot read global email recipient lists', async () => {
      await assertFails(unauth().doc(emailListPath).get());
    });
  });

  describe('Transfer Requests (legacy read-only)', () => {
    const transferPath = 'hospitals/H1/transferRequests/TR-1';

    it('Allows clinical staff to read historical transfer requests', async () => {
      await setupDocBypass(transferPath, { status: 'REQUESTED' });

      await assertSucceeds(nurse().doc(transferPath).get());
      await assertSucceeds(admin().doc(transferPath).get());
      await assertFails(unauth().doc(transferPath).get());
    });

    it('Blocks all client creates, updates and deletes on transfer requests (including admin)', async () => {
      await setupDocBypass(transferPath, { status: 'REQUESTED' });

      await assertFails(
        nurse().doc('hospitals/H1/transferRequests/TR-NEW').set({ status: 'pending' })
      );
      await assertFails(
        admin().doc('hospitals/H1/transferRequests/TR-NEW').set({ status: 'pending' })
      );
      await assertFails(
        authed().doc('hospitals/H1/transferRequests/TR-NEW').set({ status: 'pending' })
      );
      await assertFails(nurse().doc(transferPath).update({ status: 'COMPLETED' }));
      await assertFails(admin().doc(transferPath).update({ status: 'COMPLETED' }));
      await assertFails(nurse().doc(transferPath).delete());
      await assertFails(admin().doc(transferPath).delete());
    });
  });

  describe('Prescription PIN Lockouts (server-only)', () => {
    const lockoutPath = 'hospitals/H1/prescriptionPinLockouts/source-hash-1';

    it('Denies all client reads and writes even for admins', async () => {
      await setupDocBypass(lockoutPath, { failedAttempts: 3 });

      await assertFails(admin().doc(lockoutPath).get());
      await assertFails(nurse().doc(lockoutPath).get());
      await assertFails(unauth().doc(lockoutPath).get());
      await assertFails(admin().doc(lockoutPath).set({ failedAttempts: 0 }));
      await assertFails(admin().doc(lockoutPath).delete());
    });
  });

  describe('Patients Master Collection', () => {
    const patientRut = '12.345.678-5';
    const patientPath = `hospitals/H1/patients/${patientRut}`;

    it('Nurses can upsert valid patient master records and append hospitalizations', async () => {
      await assertSucceeds(
        nurse().doc(patientPath).set(
          {
            rut: patientRut,
            fullName: 'Paciente Sintético',
            birthDate: '1980-05-01',
            forecast: 'FONASA',
            gender: 'Femenino',
            lastClinicalEpisodeId: 'ep-sintetico-1',
            updatedAt: NOW_MS,
          },
          { merge: true }
        )
      );
      await assertSucceeds(
        nurse()
          .doc(patientPath)
          .update({
            hospitalizations: [
              {
                id: '2026-03-01-ingreso-rt',
                type: 'Ingreso',
                date: '2026-03-01',
                diagnosis: 'Dx sintético',
              },
            ],
            vitalStatus: 'Vivo',
            updatedAt: NOW_MS + 1000,
          })
      );
    });

    it('Rejects mismatched RUT, unexpected fields, and invalid types on patients/{rut}', async () => {
      await assertFails(
        nurse().doc(patientPath).set({
          rut: '99.999.999-9',
          fullName: 'RUT distinto',
          updatedAt: NOW_MS,
        })
      );
      await assertFails(
        nurse().doc(patientPath).set({
          rut: patientRut,
          fullName: 'Campo arbitrario',
          injectedField: true,
          updatedAt: NOW_MS,
        })
      );
      await assertFails(
        nurse().doc(patientPath).set({
          rut: patientRut,
          fullName: 'Hospitalizaciones inválidas',
          hospitalizations: 'not-a-list',
          updatedAt: NOW_MS,
        })
      );
      await assertFails(
        nurse().doc(patientPath).set({
          rut: patientRut,
          fullName: 'Estado vital inválido',
          vitalStatus: 'Desconocido',
          updatedAt: NOW_MS,
        })
      );
    });

    it('Restricts patient master deletion to admins and blocks unauthorized writes', async () => {
      await setupDocBypass(patientPath, {
        rut: patientRut,
        fullName: 'Paciente Sintético',
        createdAt: NOW_MS,
        updatedAt: NOW_MS,
      });

      await assertFails(authed().doc(patientPath).set({ rut: patientRut, updatedAt: NOW_MS }));
      await assertFails(nurse().doc(patientPath).delete());
      await assertSucceeds(admin().doc(patientPath).delete());
    });
  });

  describe('Backup Files', () => {
    const backupPath = 'hospitals/H1/backupFiles/file1';

    it('Only editors can create backup files', async () => {
      await assertFails(authed().doc(backupPath).set({ name: 'file.pdf' }));
      await assertSucceeds(nurse().doc(backupPath).set({ name: 'file.pdf' }));
    });

    it('Unauthenticated users cannot read backup files', async () => {
      await assertFails(unauth().doc(backupPath).get());
    });

    it('Admins can update backup files', async () => {
      await setupDoc(admin(), backupPath, { name: 'file.pdf' });
      await assertSucceeds(admin().doc(backupPath).update({ name: 'file-v2.pdf' }));
    });

    it('Non-admins cannot update backup files', async () => {
      await setupDoc(admin(), backupPath, { name: 'file.pdf' });
      await assertFails(authed().doc(backupPath).update({ name: 'file-v2.pdf' }));
    });
  });

  describe('Retired medical indications collections', () => {
    it('refuses every read and write: the feature was removed and nothing grants them', async () => {
      const templatePath = 'hospitals/H1/medicalIndicationTemplates/user_doctor/items/tpl-1';
      const recordPath = 'hospitals/H1/medicalIndicationRecords/record-1';
      for (const client of [doctor(), specialist(), nurse(), admin()]) {
        await assertFails(client.doc(templatePath).get());
        await assertFails(
          client.doc(templatePath).set({ userId: 'user_doctor', text: 'Sintético' })
        );
        await assertFails(client.doc(recordPath).get());
        await assertFails(client.doc(recordPath).set({ id: 'record-1' }));
      }
    });
  });

  describe('Analytics Specialty Reclassifications', () => {
    const reclassificationPath =
      'hospitals/H1/analyticsSpecialtyReclassifications/2026-03-05_discharge_d-1';
    const reclassificationPayload = {
      date: CURRENT_RECORD_DATE,
      movementKind: 'discharge',
      movementId: 'd-1',
      originalSpecialty: 'Oftalmología',
      reportingSpecialty: 'Cirugía',
      active: true,
      updatedAt: new Date(NOW_MS).toISOString(),
      updatedByUid: 'user_admin',
      updatedByEmail: 'admin@example.com',
    };

    it('clinical users can read official statistical specialty reclassifications', async () => {
      await setupDocBypass(reclassificationPath, reclassificationPayload);

      await assertSucceeds(nurse().doc(reclassificationPath).get());
      await assertSucceeds(specialist().doc(reclassificationPath).get());
    });

    it('clients cannot write statistical specialty reclassifications directly', async () => {
      await assertFails(admin().doc(reclassificationPath).set(reclassificationPayload));
      await assertFails(nurse().doc(reclassificationPath).set(reclassificationPayload));

      await setupDocBypass(reclassificationPath, reclassificationPayload);
      await assertFails(admin().doc(reclassificationPath).update({ reportingSpecialty: 'Otro' }));
      await assertFails(admin().doc(reclassificationPath).delete());
    });
  });

  describe('Functions Telemetry & Legacy Root Audit Logs', () => {
    const telemetryPath = 'hospitals/H1/functionsTelemetry/entry-1';
    const telemetryPayload = {
      service: 'dailyRecordWriteAuthority',
      operation: 'patchDailyRecordWithClinicalAuthority',
      status: 'success',
      timestamp: new Date(NOW_MS).toISOString(),
    };

    it('allows only admins to read functionsTelemetry and denies every client write', async () => {
      await setupDocBypass(telemetryPath, telemetryPayload);

      await assertSucceeds(admin().doc(telemetryPath).get());
      await assertFails(nurse().doc(telemetryPath).get());
      await assertFails(authed().doc(telemetryPath).get());

      for (const client of [admin(), nurse(), doctor(), editor(), authed()]) {
        await assertFails(
          client.doc('hospitals/H1/functionsTelemetry/forged-entry').set(telemetryPayload)
        );
      }
      await assertFails(admin().doc(telemetryPath).update({ status: 'failure' }));
      await assertFails(admin().doc(telemetryPath).delete());
    });

    it('denies client reads and writes to the retired root /auditLogs collection', async () => {
      await setupDocBypass('auditLogs/legacy-1', { action: 'LEGACY' });

      await assertFails(admin().doc('auditLogs/legacy-1').get());
      await assertFails(
        admin().doc('auditLogs/new-root-entry').set({
          action: 'TEST',
          userUid: 'user_admin',
          userId: 'admin@example.com',
        })
      );
    });
  });
}
