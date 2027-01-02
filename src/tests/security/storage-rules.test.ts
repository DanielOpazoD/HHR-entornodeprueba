import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc } from 'firebase/firestore';
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage';
import * as fs from 'fs';
import * as path from 'path';
import { afterAll, beforeAll, describe, it } from 'vitest';

if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error(
    'Storage and Firestore emulators required for storage rules suite (FIREBASE_STORAGE_EMULATOR_HOST and FIRESTORE_EMULATOR_HOST must be set). Run with npm run test:storage-rules:ci.'
  );
}

const parseStorageEmulatorHost = (): { host: string; port: number } => {
  const configured = process.env.FIREBASE_STORAGE_EMULATOR_HOST || '127.0.0.1:9199';
  const [host, portValue] = configured.split(':');
  const port = Number.parseInt(portValue, 10);
  if (!host || !Number.isFinite(port)) {
    throw new Error(`Invalid FIREBASE_STORAGE_EMULATOR_HOST: ${configured}`);
  }
  return { host, port };
};

const storagePath = 'clinical-attachments/hhr/10000117-9/100001179__2026-04-15/att_1/informe.pdf';

const uploadClinicalAttachment = (
  storage: ReturnType<ReturnType<RulesTestEnvironment['authenticatedContext']>['storage']>,
  filePath: string,
  bytes: Uint8Array,
  contentType: string
) => uploadBytes(ref(storage, filePath), new Blob([bytes], { type: contentType }), { contentType });

describe('Storage Security Rules - clinical attachments', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const rulesPath = path.resolve(__dirname, '../../../storage.rules');
    const rules = fs.readFileSync(rulesPath, 'utf8');
    const emulatorConfig = parseStorageEmulatorHost();

    testEnv = await initializeTestEnvironment({
      projectId: 'demo-hhr-storage-rules-test',
      firestore: {
        rules: fs.readFileSync(path.resolve(__dirname, '../../../firestore.rules'), 'utf8'),
      },
      storage: {
        rules,
        host: emulatorConfig.host,
        port: emulatorConfig.port,
      },
    });
  });

  afterAll(async () => {
    await testEnv?.cleanup();
  });

  it('revoca la lectura y escritura de Storage con el mismo token al retirar el equipo', async () => {
    const authTime = Math.floor(Date.now() / 1000);
    const uid = 'storage-device';
    const email = 'device@example.test';
    const storage = testEnv.authenticatedContext(uid, { email, auth_time: authTime }).storage();
    const grant = { authTime, expiresAt: Date.now() + 600000 };
    const setPolicy = (deviceSessions: Record<string, unknown>) =>
      testEnv.withSecurityRulesDisabled(async admin => {
        await setDoc(doc(admin.firestore(), 'config/individualAccounts'), {
          deviceMode: 'enforce',
          deviceSessions,
        });
      });
    await testEnv.withSecurityRulesDisabled(async admin => {
      await setDoc(doc(admin.firestore(), 'config/roles'), { [email]: 'admin' });
    });
    const path = storagePath.replace('att_1', 'att_device');
    const upload = () =>
      uploadClinicalAttachment(storage, path, new Uint8Array(32), 'application/pdf');
    try {
      await setPolicy({ [uid]: grant });
      await assertSucceeds(upload());
      await assertSucceeds(getBytes(ref(storage, path)));
      await setPolicy({});
      await assertFails(getBytes(ref(storage, path)));
      await assertFails(upload());
      await testEnv.withSecurityRulesDisabled(async admin => {
        await setDoc(doc(admin.firestore(), 'config/individualAccounts'), { deviceMode: 'off' });
      });
      await assertSucceeds(getBytes(ref(storage, path)));
      await assertFails(getBytes(ref(testEnv.unauthenticatedContext().storage(), path)));
    } finally {
      await testEnv.clearFirestore();
    }
  });

  it('bloquea el acceso directo con Storage protegido y conserva la autorización de la cuenta', async () => {
    const uid = 'storage-gateway';
    const email = 'gateway@example.test';
    const authTime = Math.floor(Date.now() / 1000);
    const token = { email, auth_time: authTime };
    const direct = testEnv.authenticatedContext(uid, token).storage();
    const proxy = testEnv
      .authenticatedContext(uid, {
        ...token,
        firebase: { sign_in_provider: 'custom' },
        hhrGateway: true,
        hhrGatewayProvider: 'google.com',
        hhrGatewayLogin: authTime,
      })
      .storage();
    const path = storagePath.replace('att_1', 'att_gateway');
    try {
      await testEnv.withSecurityRulesDisabled(async admin => {
        await setDoc(doc(admin.firestore(), 'config/roles'), { [email]: 'admin' });
        await setDoc(doc(admin.firestore(), 'config/individualAccounts'), {
          networkControls: { storage: true },
          deviceMode: 'enforce',
          deviceSessions: { [uid]: { authTime, expiresAt: Date.now() + 600000 } },
        });
      });
      await assertFails(
        uploadClinicalAttachment(direct, path, new Uint8Array(32), 'application/pdf')
      );
      await assertSucceeds(
        uploadClinicalAttachment(proxy, path, new Uint8Array(32), 'application/pdf')
      );
      await assertFails(getBytes(ref(direct, path)));
      await assertSucceeds(getBytes(ref(proxy, path)));
    } finally {
      await testEnv.clearFirestore();
    }
  });

  it('conserva propietario, lector y administrador durante OFF → ON → OFF de imágenes', async () => {
    const bucketUser = (uid: string, delegated = false) =>
      testEnv
        .authenticatedContext(uid, {
          email: uid + '@example.test',
          firebase: { sign_in_provider: delegated ? 'custom' : 'google.com' },
          ...(delegated
            ? { hhrGateway: true, hhrGatewayProvider: 'google.com', hhrGatewayLogin: 123 }
            : {}),
        })
        .storage();
    const setStorage = (storage: boolean) =>
      testEnv.withSecurityRulesDisabled(async admin => {
        await setDoc(doc(admin.firestore(), 'config/roles'), {
          'owner@example.test': 'admin',
          'reader@example.test': 'viewer',
        });
        await setDoc(doc(admin.firestore(), 'config/individualAccounts'), {
          networkControls: { storage, firestore: false },
        });
      });
    const avatar = 'user-avatars/owner/avatar';
    const banner = 'reminders/hhr/test/tab-t1-imagen.png';
    const direct = bucketUser('owner');
    const owner = bucketUser('owner', true);
    const viewer = bucketUser('reader', true);
    const upload = (storage: typeof direct, path: string) =>
      uploadBytes(ref(storage, path), new Uint8Array(24), { contentType: 'image/png' });
    try {
      await setStorage(false);
      for (const path of [avatar, banner]) await assertSucceeds(upload(direct, path));
      await setStorage(true);
      for (const path of [avatar, banner]) {
        await assertFails(getBytes(ref(direct, path)));
        await assertFails(upload(direct, path));
        await assertFails(deleteObject(ref(direct, path)));
        await assertSucceeds(getBytes(ref(owner, path)));
        await assertSucceeds(upload(owner, path));
        await assertFails(upload(viewer, path));
        await assertFails(deleteObject(ref(viewer, path)));
      }
      await assertFails(getBytes(ref(viewer, avatar)));
      await assertSucceeds(getBytes(ref(viewer, banner)));
      await assertSucceeds(deleteObject(ref(owner, banner)));
      await setStorage(false);
      await assertSucceeds(getBytes(ref(direct, avatar)));
      await assertSucceeds(deleteObject(ref(direct, avatar)));
    } finally {
      await testEnv.clearFirestore();
    }
  });

  it('evalúa el permiso de equipo y la cuenta individual dentro de dos lecturas', async () => {
    const authTime = Math.floor(Date.now() / 1000);
    const uid = 'hhrn_storage_account';
    const storage = testEnv
      .authenticatedContext(uid, {
        auth_time: authTime,
        hhrAccountVersion: 3,
        firebase: { sign_in_provider: 'password' },
      })
      .storage();
    const path = storagePath.replace('att_1', 'att_managed');
    const upload = () =>
      uploadClinicalAttachment(storage, path, new Uint8Array(32), 'application/pdf');
    try {
      await testEnv.withSecurityRulesDisabled(async admin => {
        await setDoc(doc(admin.firestore(), 'config/individualAccounts'), {
          enabled: true,
          deviceMode: 'enforce',
          deviceSessions: { [uid]: { authTime, expiresAt: Date.now() + 600000 } },
        });
        await setDoc(doc(admin.firestore(), 'hhr_account_access', uid), {
          status: 'active',
          version: 3,
          role: 'nurse_hospital',
        });
      });
      await assertSucceeds(upload());
      await assertSucceeds(getBytes(ref(storage, path)));
      await testEnv.withSecurityRulesDisabled(async admin => {
        await setDoc(doc(admin.firestore(), 'hhr_account_access', uid), {
          status: 'disabled',
          version: 3,
          role: 'nurse_hospital',
        });
      });
      await assertFails(getBytes(ref(storage, path)));
    } finally {
      await testEnv.clearFirestore();
    }
  });

  it('revokes Storage and Firestore access for the same already-authenticated token', async () => {
    const email = 'revoked@example.test';
    const context = testEnv.authenticatedContext('revoked-user', { email, role: 'nurse_hospital' });
    const storage = context.storage();
    const recordPath = 'hospitals/H1/dailyRecords/2026-01-01';
    const filePath = storagePath.replace('att_1', 'att_revocation');
    await testEnv.withSecurityRulesDisabled(async admin => {
      await setDoc(doc(admin.firestore(), 'config/roles'), { [email]: 'nurse_hospital' });
      await setDoc(doc(admin.firestore(), recordPath), { date: '2026-01-01' });
    });
    await assertSucceeds(
      uploadClinicalAttachment(storage, filePath, new Uint8Array(32), 'application/pdf')
    );
    await assertSucceeds(getBytes(ref(storage, filePath)));
    await assertSucceeds(getDoc(doc(context.firestore(), recordPath)));
    await testEnv.withSecurityRulesDisabled(async admin => {
      await setDoc(doc(admin.firestore(), 'config/roles'), { [email]: 'unauthorized' });
    });
    await assertFails(getBytes(ref(storage, filePath)));
    await assertFails(
      uploadClinicalAttachment(storage, filePath, new Uint8Array(32), 'application/pdf')
    );
    await assertFails(getDoc(doc(context.firestore(), recordPath)));

    // Deleting the user key from config/roles must also revoke immediately (never fall back to stale JWT role claim).
    await testEnv.withSecurityRulesDisabled(async admin => {
      await setDoc(doc(admin.firestore(), 'config/roles'), {});
    });
    await assertFails(getBytes(ref(storage, filePath)));
    await assertFails(
      uploadClinicalAttachment(storage, filePath, new Uint8Array(32), 'application/pdf')
    );
    await assertFails(getDoc(doc(context.firestore(), recordPath)));
  });

  it('allows clinical writers to upload allowed attachment files and clinical readers to read them', async () => {
    const nurseStorage = testEnv
      .authenticatedContext('user_nurse', { role: 'nurse_hospital' })
      .storage();
    const doctorStorage = testEnv
      .authenticatedContext('user_doctor', { role: 'doctor_urgency' })
      .storage();

    await assertSucceeds(
      uploadClinicalAttachment(nurseStorage, storagePath, new Uint8Array(1024), 'application/pdf')
    );
    await assertSucceeds(getBytes(ref(doctorStorage, storagePath)));
  });

  it('allows doctors to upload clinical attachments without opening other storage surfaces', async () => {
    const doctorStorage = testEnv
      .authenticatedContext('user_doctor', { role: 'doctor_urgency' })
      .storage();

    const doctorAttachmentPath = storagePath.replace('att_1', 'att_doctor');
    await assertSucceeds(
      uploadClinicalAttachment(
        doctorStorage,
        doctorAttachmentPath,
        new Uint8Array(1024),
        'application/pdf'
      )
    );
    await assertFails(
      uploadClinicalAttachment(
        doctorStorage,
        'censo-diario/hhr/export.pdf',
        new Uint8Array(1024),
        'application/pdf'
      )
    );
  });

  it('allows specialist doctors to upload and read clinical attachments only in attachment storage', async () => {
    const specialistStorage = testEnv
      .authenticatedContext('user_specialist', { role: 'doctor_specialist' })
      .storage();

    await assertSucceeds(
      uploadClinicalAttachment(
        specialistStorage,
        storagePath.replace('att_1/informe.pdf', 'att_specialist/informe.pdf'),
        new Uint8Array(1024),
        'application/pdf'
      )
    );
    await assertSucceeds(
      getBytes(
        ref(
          specialistStorage,
          storagePath.replace('att_1/informe.pdf', 'att_specialist/informe.pdf')
        )
      )
    );
    await assertFails(
      uploadClinicalAttachment(
        specialistStorage,
        'censo-diario/hhr/export.pdf',
        new Uint8Array(1024),
        'application/pdf'
      )
    );
  });

  it('blocks read-only roles from uploading clinical attachments', async () => {
    const viewerStorage = testEnv.authenticatedContext('user_viewer', { role: 'viewer' }).storage();

    await assertFails(
      uploadClinicalAttachment(
        viewerStorage,
        storagePath.replace('att_1', 'att_viewer'),
        new Uint8Array(1024),
        'application/pdf'
      )
    );
  });

  it('blocks unsupported content types and oversized clinical attachments', async () => {
    const nurseStorage = testEnv
      .authenticatedContext('user_nurse', { role: 'nurse_hospital' })
      .storage();

    await assertFails(
      uploadClinicalAttachment(
        nurseStorage,
        storagePath.replace('informe.pdf', 'archivo.zip'),
        new Uint8Array(1024),
        'application/zip'
      )
    );
    await assertFails(
      uploadClinicalAttachment(
        nurseStorage,
        storagePath.replace('informe.pdf', 'grande.pdf'),
        new Uint8Array(15 * 1024 * 1024),
        'application/pdf'
      )
    );
  });

  it('blocks unauthenticated reads and writes', async () => {
    const unauthStorage = testEnv.unauthenticatedContext().storage();

    await assertFails(getBytes(ref(unauthStorage, storagePath)));
    await assertFails(
      uploadClinicalAttachment(unauthStorage, storagePath, new Uint8Array(1024), 'application/pdf')
    );
  });

  it.each(['nurse_hospital', 'doctor_urgency', 'doctor_specialist', 'editor'])(
    'allows %s to create a clinical attachment while blocking in-place overwrite and deletion',
    async role => {
      const storage = testEnv.authenticatedContext(`immutable_${role}`, { role }).storage();
      const target = storagePath.replace('att_1', `immutable_${role}`);
      await assertSucceeds(
        uploadClinicalAttachment(storage, target, new Uint8Array(64), 'application/pdf')
      );
      await assertFails(
        uploadClinicalAttachment(storage, target, new Uint8Array(32), 'application/pdf')
      );
      await assertFails(deleteObject(ref(storage, target)));
    }
  );

  it('allows only admin to overwrite or delete clinical attachments', async () => {
    const nurse = testEnv
      .authenticatedContext('att_create_nurse', { role: 'nurse_hospital' })
      .storage();
    const admin = testEnv.authenticatedContext('att_admin', { role: 'admin' }).storage();
    const target = storagePath.replace('att_1', 'admin_only_delete');
    await assertSucceeds(
      uploadClinicalAttachment(nurse, target, new Uint8Array(64), 'application/pdf')
    );
    await assertFails(deleteObject(ref(nurse, target)));
    await assertSucceeds(
      uploadClinicalAttachment(admin, target, new Uint8Array(32), 'application/pdf')
    );
    await assertSucceeds(deleteObject(ref(admin, target)));
  });

  it('denies attachment deletion for viewers and unauthenticated users', async () => {
    const storage = testEnv.authenticatedContext('attachment_owner', { role: 'admin' }).storage();
    const target = storagePath.replace('att_1', 'delete_denied');
    await uploadClinicalAttachment(storage, target, new Uint8Array(64), 'application/pdf');
    await assertFails(
      deleteObject(
        ref(testEnv.authenticatedContext('read_only', { role: 'viewer' }).storage(), target)
      )
    );
    await assertFails(deleteObject(ref(testEnv.unauthenticatedContext().storage(), target)));
  });

  it('allows only the owner to read and delete an avatar', async () => {
    const owner = testEnv.authenticatedContext('avatar_owner').storage();
    const otherAdmin = testEnv.authenticatedContext('other_user', { role: 'admin' }).storage();
    const unauth = testEnv.unauthenticatedContext().storage();
    const target = 'user-avatars/avatar_owner/photo.png';
    await assertSucceeds(uploadClinicalAttachment(owner, target, new Uint8Array(64), 'image/png'));
    await assertSucceeds(getBytes(ref(owner, target)));
    await assertFails(getBytes(ref(otherAdmin, target)));
    await assertFails(getBytes(ref(unauth, target)));
    await assertFails(deleteObject(ref(otherAdmin, target)));
    await assertFails(deleteObject(ref(unauth, target)));
    await assertSucceeds(deleteObject(ref(owner, target)));
  });

  it('preserves avatar size and content restrictions', async () => {
    const owner = testEnv.authenticatedContext('avatar_limits').storage();
    await assertFails(
      uploadClinicalAttachment(
        owner,
        'user-avatars/avatar_limits/file.pdf',
        new Uint8Array(64),
        'application/pdf'
      )
    );
    await assertFails(
      uploadClinicalAttachment(
        owner,
        'user-avatars/avatar_limits/large.png',
        new Uint8Array(2 * 1024 * 1024),
        'image/png'
      )
    );
  });

  describe('personal signature and stamp', () => {
    const assetPath = (uid: string, asset: 'signature' | 'stamp' = 'signature') =>
      `user-signatures/${uid}/${asset}`;
    const ownerContext = (uid: string) => testEnv.authenticatedContext(uid).storage();

    it.each(['signature', 'stamp'] as const)(
      'lets the owner save, read, replace and delete their %s',
      async asset => {
        const owner = ownerContext(`signature_owner_${asset}`);
        const target = assetPath(`signature_owner_${asset}`, asset);
        await assertSucceeds(
          uploadClinicalAttachment(owner, target, new Uint8Array(64), 'image/png')
        );
        await assertSucceeds(getBytes(ref(owner, target)));
        await assertSucceeds(
          uploadClinicalAttachment(owner, target, new Uint8Array(500 * 1024), 'image/webp')
        );
        await assertSucceeds(deleteObject(ref(owner, target)));
      }
    );

    it.each(['signature', 'stamp'] as const)(
      'denies every other person, even an admin, and anonymous access to %s',
      async asset => {
        const ownerId = `signature_private_${asset}`;
        const target = assetPath(ownerId, asset);
        await assertSucceeds(
          uploadClinicalAttachment(ownerContext(ownerId), target, new Uint8Array(64), 'image/jpeg')
        );
        for (const storage of [
          testEnv.authenticatedContext('signature_other', { role: 'admin' }).storage(),
          testEnv.authenticatedContext('signature_nurse', { role: 'nurse_hospital' }).storage(),
          testEnv.unauthenticatedContext().storage(),
        ]) {
          await assertFails(getBytes(ref(storage, target)));
          await assertFails(
            uploadClinicalAttachment(storage, target, new Uint8Array(64), 'image/png')
          );
          await assertFails(deleteObject(ref(storage, target)));
        }
      }
    );

    it('denies other types, oversize images and other file names', async () => {
      const owner = ownerContext('signature_limits');
      for (const asset of ['signature', 'stamp'] as const) {
        const target = assetPath('signature_limits', asset);
        await assertFails(uploadClinicalAttachment(owner, target, new Uint8Array(64), 'image/gif'));
        await assertFails(
          uploadClinicalAttachment(owner, target, new Uint8Array(64), 'image/svg+xml')
        );
        await assertFails(
          uploadClinicalAttachment(owner, target, new Uint8Array(500 * 1024 + 1), 'image/png')
        );
      }
      await assertFails(
        uploadClinicalAttachment(
          owner,
          'user-signatures/signature_limits/other.png',
          new Uint8Array(64),
          'image/png'
        )
      );
    });
  });

  it('allows wound-care creation for nurse_hospital/admin, blocks overwrite/delete for non-admin, and blocks doctor_specialist reads', async () => {
    const admin = testEnv.authenticatedContext('wound_admin', { role: 'admin' }).storage();
    const nurse = testEnv.authenticatedContext('wound_nurse', { role: 'nurse_hospital' }).storage();
    const specialist = testEnv
      .authenticatedContext('wound_specialist', { role: 'doctor_specialist' })
      .storage();
    const editorStorage = testEnv
      .authenticatedContext('wound_editor', { role: 'editor' })
      .storage();
    const target = 'wound-care/hhr/test/photo.png';
    await assertFails(
      uploadClinicalAttachment(editorStorage, target, new Uint8Array(64), 'image/png')
    );
    await assertSucceeds(uploadClinicalAttachment(nurse, target, new Uint8Array(64), 'image/png'));
    await assertSucceeds(getBytes(ref(nurse, target)));
    await assertFails(getBytes(ref(specialist, target)));
    await assertFails(uploadClinicalAttachment(nurse, target, new Uint8Array(32), 'image/png'));
    await assertFails(deleteObject(ref(nurse, target)));
    await assertFails(deleteObject(ref(editorStorage, target)));
    await assertFails(
      deleteObject(
        ref(
          testEnv.authenticatedContext('wound_doctor', { role: 'doctor_urgency' }).storage(),
          target
        )
      )
    );
    await assertFails(
      deleteObject(
        ref(testEnv.authenticatedContext('wound_viewer', { role: 'viewer' }).storage(), target)
      )
    );
    await assertSucceeds(uploadClinicalAttachment(admin, target, new Uint8Array(32), 'image/png'));
    await assertSucceeds(deleteObject(ref(admin, target)));
    await assertFails(
      uploadClinicalAttachment(
        nurse,
        'wound-care/hhr/test/active.svg',
        new Uint8Array(64),
        'image/svg+xml'
      )
    );
    await assertFails(
      uploadClinicalAttachment(
        testEnv.authenticatedContext('svg_owner', { role: 'viewer' }).storage(),
        'user-avatars/svg_owner/avatar.svg',
        new Uint8Array(64),
        'image/svg+xml'
      )
    );
  });

  it('denies all client Storage access to retired cloud backup folders (censo-diario, entregas-enfermeria, cudyr-backup)', async () => {
    const targets = [
      {
        path: 'censo-diario/hhr/2026-05-01.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
      {
        path: 'entregas-enfermeria/hhr/2026-05-01-dia.pdf',
        contentType: 'application/pdf',
      },
      {
        path: 'cudyr-backup/hhr/2026-05.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    ];
    const admin = testEnv.authenticatedContext('backup_admin', { role: 'admin' }).storage();
    const nurse = testEnv
      .authenticatedContext('backup_nurse', { role: 'nurse_hospital' })
      .storage();
    const doctor = testEnv
      .authenticatedContext('backup_doctor', { role: 'doctor_urgency' })
      .storage();
    const specialist = testEnv
      .authenticatedContext('backup_specialist', { role: 'doctor_specialist' })
      .storage();
    const unauth = testEnv.unauthenticatedContext().storage();

    await testEnv.withSecurityRulesDisabled(async bypass => {
      for (const { path: target, contentType } of targets) {
        await uploadBytes(
          ref(bypass.storage(), target),
          new Blob([new Uint8Array(64)], { type: contentType }),
          { contentType }
        );
      }
    });

    for (const { path: target, contentType } of targets) {
      for (const storage of [admin, nurse, doctor, specialist, unauth]) {
        await assertFails(getBytes(ref(storage, target)));
        await assertFails(
          uploadClinicalAttachment(storage, target, new Uint8Array(64), contentType)
        );
        await assertFails(deleteObject(ref(storage, target)));
      }
    }
  });

  it('restricts reminders storage writes to admins, matching Firestore rules', async () => {
    const target = 'reminders/hhr/banner.png';
    const admin = testEnv.authenticatedContext('reminder_admin', { role: 'admin' }).storage();
    const nurse = testEnv
      .authenticatedContext('reminder_nurse', { role: 'nurse_hospital' })
      .storage();
    const doctor = testEnv
      .authenticatedContext('reminder_doctor', { role: 'doctor_urgency' })
      .storage();
    const viewer = testEnv.authenticatedContext('reminder_viewer', { role: 'viewer' }).storage();
    const unauth = testEnv.unauthenticatedContext().storage();

    await assertSucceeds(uploadClinicalAttachment(admin, target, new Uint8Array(64), 'image/png'));
    await assertFails(
      uploadClinicalAttachment(
        admin,
        'reminders/rem-1/xss.svg',
        new Uint8Array(64),
        'image/svg+xml'
      )
    );
    await assertFails(
      uploadClinicalAttachment(
        admin,
        'reminders/rem-1/huge.png',
        new Uint8Array(5 * 1024 * 1024),
        'image/png'
      )
    );
    await assertSucceeds(getBytes(ref(doctor, target)));
    await assertFails(uploadClinicalAttachment(nurse, target, new Uint8Array(64), 'image/png'));
    await assertFails(uploadClinicalAttachment(doctor, target, new Uint8Array(64), 'image/png'));
    await assertFails(uploadClinicalAttachment(viewer, target, new Uint8Array(64), 'image/png'));
    await assertFails(uploadClinicalAttachment(unauth, target, new Uint8Array(64), 'image/png'));
  });

  it('denies all client Storage access to retired prescriptions while keeping doctor_specialist out of censo-diario', async () => {
    const target = 'prescriptions/hhr/rx-1/full.jpg';
    const backupTarget = 'censo-diario/hhr/export.pdf';
    const admin = testEnv.authenticatedContext('rx_admin', { role: 'admin' }).storage();
    const nurse = testEnv.authenticatedContext('rx_nurse', { role: 'nurse_hospital' }).storage();
    const doctor = testEnv.authenticatedContext('rx_doctor', { role: 'doctor_urgency' }).storage();
    const specialist = testEnv
      .authenticatedContext('rx_specialist', { role: 'doctor_specialist' })
      .storage();
    const unauth = testEnv.unauthenticatedContext().storage();

    await testEnv.withSecurityRulesDisabled(async bypass => {
      await uploadBytes(
        ref(bypass.storage(), target),
        new Blob([new Uint8Array(64)], { type: 'image/jpeg' }),
        { contentType: 'image/jpeg' }
      );
      await uploadBytes(
        ref(bypass.storage(), backupTarget),
        new Blob([new Uint8Array(64)], { type: 'application/pdf' }),
        { contentType: 'application/pdf' }
      );
    });

    await assertFails(getBytes(ref(specialist, backupTarget)));
    for (const storage of [admin, nurse, doctor, specialist, unauth]) {
      await assertFails(getBytes(ref(storage, target)));
      await assertFails(
        uploadClinicalAttachment(storage, target, new Uint8Array(64), 'image/jpeg')
      );
      await assertFails(deleteObject(ref(storage, target)));
    }
  });
});
