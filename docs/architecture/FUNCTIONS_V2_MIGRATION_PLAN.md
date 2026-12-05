# Plan gradual de migración de Cloud Functions Gen 1 a Gen 2 (y activación de App Check)

Última actualización: 2026-12-05

## 1. Estado actual y guardrails

- **Runtime Node.js:** `functions/package.json` usa Node 22 y `firebase-functions` v7 (`^7.4.0`).
- **Errores unificados:** el 100 % de `HttpsError` ya importa desde `firebase-functions/v2/https` (verificado por `functionsV1RestrictionLint.test.ts`).
- **Compuerta descendente:** `LEGACY_FUNCTIONS_V1_FILES` en [`scripts/lib/eslint/syntaxRestrictions.mjs`](../../scripts/lib/eslint/syntaxRestrictions.mjs) impide agregar nuevos módulos `firebase-functions/v1` y exige retirar cada archivo en el mismo PR en que deja de usar v1.
- **Inventario tras Fase C Bloque 1 (19 funciones Gen 1 retiradas en 10 módulos; `LEGACY_FUNCTIONS_V1_FILES`: 19 → 9):**
  - **Ya solo en Gen 2 `southamerica-west1` (19 callables de Olas 1–3 sin copia Gen 1 + 2 HTTP/emulador):** `setAdminCudyrResultSantiago`, `calculateMinsalStatsSantiago`, `setMinsalSpecialtyReclassificationSantiago`, `publishSpecialtyMemorySantiago`, `configureSpecialtyPolicySantiago`, `requestSpecialtyJevSuggestionSantiago`, `previewDailyRecordRestoreSantiago`, `restoreDailyRecordSantiago`, `renderClinicalDocumentPdfFromHtmlSantiago`, `openMedicalHandoffSpreadsheetSantiago`, `clinicalChecklistsSantiago`, `validatePrescriptionAccessPinSantiago`, `listPrescriptionUploadPatientOptionsSantiago`, `listPrescriptionUploadReadonlyRecordsSantiago`, `submitPrescriptionPhotoSantiago`, `setPrescriptionAccessPinSantiago`, `submitScannedDocumentSantiago`, `listScannedDocumentsSantiago`, `confirmScannedDocumentUploadedSantiago`, además de `mmradDicomSantiago` y `nursingHandoffExtension`. Sus 11 clientes web llaman directamente a `invokeSantiagoCallable`.
  - **En transición Strangler con réplica Gen 2 `southamerica-west1` + respaldo Gen 1 (17 callables pendientes de retiro en Bloque 2 y Ola 4):**
    - **Bloque 2 (Olas 1–3 de alta criticidad clínica/auth, 8 callables):** `archiveCudyrHistorySantiago`, `readCudyrHistorySantiago`, `saveDailyRecordWithClinicalAuthoritySantiago`, `patchDailyRecordWithClinicalAuthoritySantiago`, `applyRayenClinicalEnrichmentBatchSantiago`, `checkUserRoleSantiago`, `setUserRoleSantiago`, `syncCurrentUserRoleClaimSantiago`.
    - **Ola 4 (cuentas individuales de enfermería, 9 callables en ventana de confianza de 48–72 h):** `signInWithRutSantiago`, `createNursingAccountSantiago`, `listNursingAccountsSantiago`, `manageNursingAccountSantiago`, `enableIndividualAccountsSantiago`, `activateNursingAccountSantiago`, `requestNursingPasswordRecoverySantiago`, `resetNursingPasswordSantiago`, `changeNursingPasswordSantiago`.
  - **Restantes solo en Gen 1 (8 exports no-callable, ocultos o ligados a extensión/cron):** `onUserCreated` (Auth trigger sin equivalente asíncrono Gen 2), `deliverNursingPasswordRecovery` (Firestore trigger), `pruneDailyRecordHistory` (cron diario en `southamerica-east1` verificado por CI), `nursingHandoffHosted` / `nursingHandoffDevice` / `registerNursingHandoffDevice` (proxy `netlify.toml` + extensión Chrome), y `validateWoundCareMobileUploadSession` / `uploadWoundCareMobilePhoto` (utilidad móvil actualmente oculta por flag `WOUND_CARE_MOBILE_UPLOAD`).

## 2. Reglas duras de Firebase/GCP para migrar sin corte de servicio

Firebase CLI **rechaza sobrescribir una función Gen 1 con Gen 2 bajo el mismo nombre**. Toda migración de funciones en producción (`hhr-pruebas`) sigue el patrón **Strangler** en dos deploys:

1. **Publicación paralela (PR de creación):** exportar el endpoint Gen 2 con sufijo o región destino (p. ej. `*V2` o `*Santiago` en `southamerica-west1`), manteniendo la lógica de negocio intacta y delegando el handler compartido.
2. **Fijar la cuenta de servicio heredada:** toda función Gen 2 debe declarar:
   ```js
   serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`;
   ```
   (igual que `mmradDicomSantiago` y `signInWithRutSantiago`) para conservar los permisos de Firestore/Storage/Auth sin abrir la cuenta Compute por defecto.
3. **Permiso Cloud Run Invoker (una vez por función nueva):** las funciones Gen 2 corren sobre Cloud Run y no aceptan tráfico HTTP/Callable hasta otorgar `roles/run.invoker` (ver [`.github/workflows/deploy-functions.yml`](../../.github/workflows/deploy-functions.yml)).
   - **Ola 1 + roles (ya habilitadas en `hhr-pruebas`):**
     ```bash
     for svc in \
       setadmincudyrresultsantiago \
       calculateminsalstatssantiago \
       setminsalspecialtyreclassificationsantiago \
       publishspecialtymemorysantiago \
       configurespecialtypolicysantiago \
       requestspecialtyjevsuggestionsantiago \
       archivecudyrhistorysantiago \
       readcudyrhistorysantiago \
       savedailyrecordwithclinicalauthoritysantiago \
       patchdailyrecordwithclinicalauthoritysantiago \
       applyrayenclinicalenrichmentbatchsantiago \
       checkuserrolesantiago \
       synccurrentuserroleclaimsantiago; do
       gcloud run services add-iam-policy-binding "$svc" \
         --project=hhr-pruebas \
         --region=southamerica-west1 \
         --member=allUsers \
         --role=roles/run.invoker
     done
     ```
   - **Ola 2/3 + Ola 4 cuentas (22 nuevos servicios tras el primer deploy):**
     ```bash
     for svc in \
       renderclinicaldocumentpdffromhtmlsantiago \
       openmedicalhandoffspreadsheetsantiago \
       clinicalchecklistssantiago \
       previewdailyrecordrestoresantiago \
       restoredailyrecordsantiago \
       setuserrolesantiago \
       validateprescriptionaccesspinsantiago \
       listprescriptionuploadpatientoptionssantiago \
       listprescriptionuploadreadonlyrecordssantiago \
       submitprescriptionphotosantiago \
       setprescriptionaccesspinsantiago \
       submitscanneddocumentsantiago \
       listscanneddocumentssantiago \
       confirmscanneddocumentuploadedsantiago \
       createnursingaccountsantiago \
       listnursingaccountssantiago \
       managenursingaccountsantiago \
       enableindividualaccountssantiago \
       activatenursingaccountsantiago \
       requestnursingpasswordrecoverysantiago \
       resetnursingpasswordsantiago \
       changenursingpasswordsantiago; do
       gcloud run services add-iam-policy-binding "$svc" \
         --project=hhr-pruebas \
         --region=southamerica-west1 \
         --member=allUsers \
         --role=roles/run.invoker
     done
     ```
4. **Cambio de cliente y retiro (Fase C — tras 48–72 h limpias en producción):** validar en logs/métricas que las pestañas y PWAs activas ya trafican por `*Santiago` sin recurrir al fallback Gen 1, y solo entonces retirar las exportaciones Gen 1 duplicadas con `scripts/config/retired-firebase-functions.json` / `firebase functions:delete`, quitar los módulos vacíos de `LEGACY_FUNCTIONS_V1_FILES` y actualizar las aserciones regionales de `deploy-functions.yml`.

## 3. Olas de migración propuestas

| Ola   | Alcance                                                                                                                                                                                                                                                 | Riesgo   | Estrategia                                                                                                                                                                                                                                                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **0** | `nursingHandoffExtension` (solo emulador `demo-hhr-handoff`)                                                                                                                                                                                            | Nulo     | **Completada.** Convertida directamente a `onCall` v2 (`request => handler(request.data)`) y retirada de `LEGACY_FUNCTIONS_V1_FILES` (20 → 19).                                                                                                                                                                          |
| **1** | Programadas y auxiliares de baja criticidad: `pruneDailyRecordHistory` (`onSchedule` v2), `specialtyPolicyFunctions`, `specialtyJevFunctions`, `minsalFunctions`, `cudyrHistoryFunctions`, `adminCudyrResultFunctions`                                  | Bajo     | Strangler en 1–2 PRs pequeños. `pruneDailyRecordHistory` pasa a `firebase-functions/v2/scheduler` (`onSchedule('30 4 * * *')`) con nueva tarea programada antes de retirar la Gen 1.                                                                                                                                     |
| **2** | Documentos, escáner, recetas y curación móvil: `clinicalDocumentPdfRenderFunctions`, `documentScannerFunctions`, `prescriptionAccessFunctions`, `woundCareMobileUploadFunctions`, `medicalHandoffSpreadsheetFunctions`, `checklists/checklistFunctions` | Medio    | Strangler conservando `memory`/`timeoutSeconds`/`concurrency` explícitos en Gen 2 (p. ej. PDF render con memoria dedicada y `concurrency: 1`).                                                                                                                                                                           |
| **3** | Autoridad clínica y entrega de turno: `dailyRecordWriteAuthorityFunctions`, `dailyRecordRestoreFunctions`, `rayenClinicalEnrichmentFunctions`, `nursingHandoffDevice`, `nursingHandoffHosted`                                                           | Alto     | Strangler con verificación obligatoria de `rules-and-emulator` y `e2e-critical`; mantener compatibilidad de `/api/entrega-turno-equipo` en `netlify.toml` hasta confirmar rollout del ZIP.                                                                                                                               |
| **4** | Identidad y acceso: `authFunctionsFactory` (`checkUserRole`, `setUserRole`, `syncCurrentUserRoleClaim`) y `accounts/accountFunctions` (`*NursingAccount`, `deliverNursingPasswordRecovery`)                                                             | Muy alto | `checkUserRole` exige coordinar `netlify/functions/lib/firebase-auth.ts` antes del corte. **`onUserCreated`** (`functions.auth.user().onCreate`) no tiene equivalente asíncrono en Gen 2: retirar una vez concluida la transición de `config/individualAccounts.enabled` en lugar de reescribirlo como blocking trigger. |

## 4. Activación gradual de Firebase App Check

El cliente (`src/services/firebase-runtime/appCheckRuntime.ts`), la entrega de configuración (`netlify/functions/firebase-config.js`) y la CSP (`netlify.toml`) ya están preparados en modo **lazy + fail-open** (0 KB cargados mientras no haya `siteKey`, y tolerante a bloqueos de red/proxy clínico).

### Pasos de activación controlada

1. **Registrar proveedor en Firebase Console (proyecto `hhr-pruebas`):**
   - Habilitar **App Check** para la app web con **reCAPTCHA v3** (o **reCAPTCHA Enterprise**).
   - Registrar los dominios autorizados (`hhr-hospitalizados.app`, dominio de pruebas Netlify y `localhost` solo con debug token).
2. **Publicar la site key en Netlify (sin enforcement todavía):**
   - Configurar `FIREBASE_APP_CHECK_SITE_KEY` (y opcionalmente `FIREBASE_APP_CHECK_PROVIDER=recaptcha-enterprise` si se usa Enterprise) en las variables de entorno de Netlify.
   - Confirmar en métricas de App Check y en los logs de auditoría de `woundCareMobileUploadFunctions` (`appCheckPresent: true`) durante al menos 48 horas que el tráfico legítimo del hospital entrega tokens válidos.
3. **Activar enforcement progresivo por superficie:**
   - Empezar por `woundCareMobileUploadFunctions` definiendo `ENFORCE_WOUND_CARE_APP_CHECK=1` en el entorno de la función (rollback inmediato volviendo a `0`).
   - **Nunca activar enforcement de App Check** sobre `checkUserRole` (invocada server-to-server desde Netlify Functions sin navegador) ni sobre endpoints consumidos por extensiones Chrome (`nursingHandoff*`, `clinicalChecklists`) sin un proveedor de atestación compatible.
