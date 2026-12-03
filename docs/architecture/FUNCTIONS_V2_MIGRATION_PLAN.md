# Plan gradual de migración de Cloud Functions Gen 1 a Gen 2 (y activación de App Check)

Última actualización: 2026-12-02

## 1. Estado actual y guardrails

- **Runtime Node.js:** `functions/package.json` usa Node 22 y `firebase-functions` v7 (`^7.4.0`).
- **Errores unificados:** el 100 % de `HttpsError` ya importa desde `firebase-functions/v2/https` (verificado por `functionsV1RestrictionLint.test.ts`).
- **Compuerta descendente:** `LEGACY_FUNCTIONS_V1_FILES` en [`scripts/lib/eslint/syntaxRestrictions.mjs`](../../scripts/lib/eslint/syntaxRestrictions.mjs) impide agregar nuevos módulos `firebase-functions/v1` y exige retirar cada archivo en el mismo PR en que deja de usar v1.
- **Inventario tras Ola 0 + Fase A y Fase B Santiago (Ola 1 + autoridad clínica + resolución de roles):**
  - **Ya en Gen 2 (16 exports):** `signInWithRutSantiago`, `mmradDicomSantiago`, `nursingHandoffExtension` (emulador local), los 11 callables paralelos `*Santiago` en `southamerica-west1` (`setAdminCudyrResultSantiago`, `calculateMinsalStatsSantiago`, `setMinsalSpecialtyReclassificationSantiago`, `publishSpecialtyMemorySantiago`, `configureSpecialtyPolicySantiago`, `requestSpecialtyJevSuggestionSantiago`, `archiveCudyrHistorySantiago`, `readCudyrHistorySantiago`, `saveDailyRecordWithClinicalAuthoritySantiago`, `patchDailyRecordWithClinicalAuthoritySantiago`, `applyRayenClinicalEnrichmentBatchSantiago`), más **`checkUserRoleSantiago`** y **`syncCurrentUserRoleClaimSantiago`**.
  - **Fase B completada (ruteo en clientes):** los 14 callables `*Santiago` desplegados y con `roles/run.invoker` habilitado en `hhr-pruebas` ya son el destino primario tanto desde el frontend (`src/services/firebase-runtime/santiagoCallableRouter.ts`, `authRoleLookup.ts`, `authClaimSyncService.ts`, `nursingAccountService.ts`) como desde Netlify Functions (`netlify/functions/lib/firebase-auth.ts`), todos con fallback automático y circuit breaker por endpoint hacia las réplicas Gen 1 ante fallas transitorias de disponibilidad.
  - **Restantes en Gen 1:** 42 exports desplegados en `functions/index.js` distribuidos en 19 módulos congelados en `LEGACY_FUNCTIONS_V1_FILES` (las 14 réplicas Gen 1 cubiertas por `*Santiago` permanecen activas como respaldo de rollout hasta validar el despliegue completo en producción y retirarlas en Fase C).

## 2. Reglas duras de Firebase/GCP para migrar sin corte de servicio

Firebase CLI **rechaza sobrescribir una función Gen 1 con Gen 2 bajo el mismo nombre**. Toda migración de funciones en producción (`hhr-pruebas`) sigue el patrón **Strangler** en dos deploys:

1. **Publicación paralela (PR de creación):** exportar el endpoint Gen 2 con sufijo o región destino (p. ej. `*V2` o `*Santiago` en `southamerica-west1`), manteniendo la lógica de negocio intacta y delegando el handler compartido.
2. **Fijar la cuenta de servicio heredada:** toda función Gen 2 debe declarar:
   ```js
   serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`;
   ```
   (igual que `mmradDicomSantiago` y `signInWithRutSantiago`) para conservar los permisos de Firestore/Storage/Auth sin abrir la cuenta Compute por defecto.
3. **Permiso Cloud Run Invoker (una vez por función nueva):** las funciones Gen 2 corren sobre Cloud Run y no aceptan tráfico HTTP/Callable hasta otorgar `roles/run.invoker` (ver [`.github/workflows/deploy-functions.yml`](../../.github/workflows/deploy-functions.yml)). Para habilitar los 11 callables de Fase A Santiago en `hhr-pruebas` una vez desplegados:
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
4. **Cambio de cliente y retiro (PR posterior):** migrar las llamadas del frontend (y proxies Netlify si aplica) al nombre Gen 2, validar en producción/emulador, y solo después eliminar la exportación Gen 1 con `firebase functions:delete` y quitar el archivo de `LEGACY_FUNCTIONS_V1_FILES`.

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
