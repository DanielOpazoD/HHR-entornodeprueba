# Plan gradual de migración de Cloud Functions Gen 1 a Gen 2 (y activación de App Check)

Última actualización: 2026-12-06

## 1. Estado actual y guardrails

- **Runtime Node.js:** `functions/package.json` usa Node 22 y `firebase-functions` v7 (`^7.4.0`).
- **Errores unificados:** el 100 % de `HttpsError` ya importa desde `firebase-functions/v2/https` (verificado por `functionsV1RestrictionLint.test.ts`).
- **Compuerta descendente:** `LEGACY_FUNCTIONS_V1_FILES` en [`scripts/lib/eslint/syntaxRestrictions.mjs`](../../scripts/lib/eslint/syntaxRestrictions.mjs) impide agregar nuevos módulos `firebase-functions/v1` y exige retirar cada archivo en el mismo PR en que deja de usar v1.
- **Inventario vigente (48 funciones exportadas: 47 Gen 2 + 1 único trigger Auth Gen 1):**
  - **46 funciones Gen 2 en `southamerica-west1` (Santiago):**
    - 36 callables de usuario (Olas 1–4, sin copia Gen 1, más `nursingHandoffExtension`), incluyendo `checkUserRoleSantiago`, autoridad diaria de censo (`concurrency: 10/20`), historial CUDYR (`concurrency: 10/20`), enriquecimiento Rayen (`concurrency: 10`), checklists (`concurrency: 10`), cuentas de enfermería, recetas y escáner.
    - 9 endpoints HTTP Gen 2 en Santiago: `mmradSearchSantiago`, `mmradDicomSantiago`, `syslabProxySantiago`, `exalabProxySantiago`, `sendCensusEmailSantiago`, `sendFugaNotificationSantiago`, `clinicalAiSantiago`, `prescriptionImageProxySantiago` y `nursingHandoffHostedSantiago` (`signInWithRutSantiago`, `nursingHandoffDeviceSantiago` y `registerNursingHandoffDeviceSantiago` corren también en Santiago Gen 2).
    - 1 trigger Firestore Gen 2 en Santiago: `deliverNursingPasswordRecoverySantiago`.
    - **Cold-start optimizado:** `functions/index.js` carga solo el grupo dueño de `FUNCTION_TARGET`, `functions/lib/appContext.js` inicializa `firebase-admin/*` de forma diferida (evitando Firestore/Storage/`v1` en funciones que no los usan), y SheetJS (`xlsx`, ~7.8 MB) junto con `clinicalCie10Catalog.json` (466 KB) se cargan bajo demanda (verificado por `functionsColdStartBoundary.test.ts`).
  - **1 tarea programada Gen 2 en `southamerica-east1`:** `pruneDailyRecordHistoryV2` (Cloud Scheduler no está disponible en `southamerica-west1`).
  - **Única función restante en Gen 1 (`us-central1`):** `onUserCreated` (`functions.auth.user().onCreate`, sin equivalente asíncrono en Gen 2). Los triggers y proxies Gen 1 anteriores (`deliverNursingPasswordRecovery`, `pruneDailyRecordHistory`, `nursingHandoffHosted`, `nursingHandoffDevice`, `registerNursingHandoffDevice`, `validateWoundCareMobileUploadSession`, `uploadWoundCareMobilePhoto`) fueron retirados definitivamente.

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

| Ola   | Alcance                                                                                                                                                                                                                                                 | Riesgo   | Estrategia                                                                                                                                                                                                                                                                                                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0** | `nursingHandoffExtension` (solo emulador `demo-hhr-handoff`)                                                                                                                                                                                            | Nulo     | **Completada.** Convertida directamente a `onCall` v2 (`request => handler(request.data)`) y retirada de `LEGACY_FUNCTIONS_V1_FILES` (20 → 19).                                                                                                                                                                                                                                     |
| **1** | Programadas y auxiliares de baja criticidad: `pruneDailyRecordHistory` (`onSchedule` v2), `specialtyPolicyFunctions`, `specialtyJevFunctions`, `minsalFunctions`, `cudyrHistoryFunctions`, `adminCudyrResultFunctions`                                  | Bajo     | Strangler en 1–2 PRs pequeños. `pruneDailyRecordHistory` pasa a `firebase-functions/v2/scheduler` (`onSchedule('30 4 * * *')`) con nueva tarea programada antes de retirar la Gen 1.                                                                                                                                                                                                |
| **2** | Documentos, escáner, recetas y curación móvil: `clinicalDocumentPdfRenderFunctions`, `documentScannerFunctions`, `prescriptionAccessFunctions`, `woundCareMobileUploadFunctions`, `medicalHandoffSpreadsheetFunctions`, `checklists/checklistFunctions` | Medio    | Strangler conservando `memory`/`timeoutSeconds`/`concurrency` explícitos en Gen 2 (p. ej. PDF render con memoria dedicada y `concurrency: 1`).                                                                                                                                                                                                                                      |
| **3** | Autoridad clínica y entrega de turno: `dailyRecordWriteAuthorityFunctions`, `dailyRecordRestoreFunctions`, `rayenClinicalEnrichmentFunctions`, `nursingHandoffDevice`, `nursingHandoffHosted`                                                           | Alto     | Strangler con verificación obligatoria de `rules-and-emulator` y `e2e-critical`; mantener compatibilidad de `/api/entrega-turno-equipo` en `netlify.toml` hasta confirmar rollout del ZIP.                                                                                                                                                                                          |
| **4** | Identidad y acceso: `authFunctionsFactory` (`checkUserRoleSantiago`, `setUserRoleSantiago`, `syncCurrentUserRoleClaimSantiago`) y `accounts/accountFunctions` (`*NursingAccountSantiago`, `deliverNursingPasswordRecoverySantiago`)                     | Muy alto | **Completada** (salvo `onUserCreated`). **`onUserCreated`** (`functions.auth.user().onCreate`) no tiene equivalente asíncrono en Gen 2: retirar una vez concluida la transición de `config/individualAccounts.enabled` (o cuando se confirme retiro definitivo, ya que `firestore.rules`, `storage.rules` y `syncCurrentUserRoleClaimSantiago` ya cubren el primer ingreso Google). |

## 4. Activación gradual de Firebase App Check

El cliente (`src/services/firebase-runtime/appCheckRuntime.ts`), la entrega de configuración (`netlify/functions/firebase-config.js`) y la CSP (`netlify.toml`) ya están preparados en modo **lazy + fail-open** (0 KB cargados mientras no haya `siteKey`, y tolerante a bloqueos de red/proxy clínico).

### Pasos de activación controlada

1. **Registrar proveedor en Firebase Console (proyecto `hhr-pruebas`):**
   - Habilitar **App Check** para la app web con **reCAPTCHA v3** (o **reCAPTCHA Enterprise**).
   - Registrar los dominios autorizados (`hhr-hospitalizados.app`, dominio de pruebas Netlify y `localhost` solo con debug token).
2. **Publicar la site key en Netlify (sin enforcement todavía):**
   - Configurar `FIREBASE_APP_CHECK_SITE_KEY` (y opcionalmente `FIREBASE_APP_CHECK_PROVIDER=recaptcha-enterprise` si se usa Enterprise) en las variables de entorno de Netlify.
   - Confirmar en métricas de App Check durante 2–4 semanas que el tráfico legítimo del hospital entrega tokens válidos.
3. **Activar enforcement progresivo por superficie:**
   - Empezar por las superficies web compatibles desde Firebase Console (App Check → Enforcement), manteniendo rollback inmediato.
   - **Nunca activar enforcement de App Check** sobre `checkUserRoleSantiago` (invocada server-to-server desde Netlify Functions sin navegador) ni sobre endpoints consumidos por extensiones Chrome (`nursingHandoff*`, `clinicalChecklistsSantiago`) sin un proveedor de atestación compatible.
