# Runbook Operativo: Sync y Resiliencia

Guía de respuesta rápida ante IndexedDB degradado, cola atascada (outbox), `permission-denied` y conflictos de concurrencia (`ConcurrencyError`).

## Regla de oro antes de recargar o limpiar

Recargar, cerrar sesión y limpiar almacenamiento son acciones distintas; ninguna demuestra que una escritura local haya llegado a Firestore.

1. Confirmar entorno, usuario y fecha; detener ediciones nuevas y resguardar texto sin guardar.
2. Revisar el outbox en **Eloísa → Guardado local** y en `Admin > System Health` (`pendingSyncTasks`, `failedSyncTasks`, `conflictSyncTasks`, `retryingSyncTasks`, `oldestPendingAgeMs`).
3. **Si hay trabajo sin resolver o la cola no puede leerse:** conservar IndexedDB y el perfil original; no borrar almacenamiento ni cerrar sesión para "limpiar" tareas ajenas. Un `leaseUntil` vencido se reintenta, nunca se descarta.
4. **Limpieza destructiva solo con autorización explícita del responsable** cuando la cola esté legible y en cero (pendientes, procesando, reintentando, fallidas y conflictos) y los cambios estén confirmados remotamente.
5. Tras recuperar, verificar fecha, camas, altas, traslados, CMA y outbox. Que desaparezca un banner no acredita recuperación.

Umbrales accionables en `Admin > System Health` (`src/features/admin/services/systemHealthOperationalBudgets.ts`):

- `warning`: `oldestPendingAgeMs >= 5 min` (`300000`) o `retryingSyncTasks >= 1` o `pendingMutations >= 1`.
- `critical`: `oldestPendingAgeMs >= 15 min` (`900000`) o `retryingSyncTasks >= 3` o `failed/conflict > 0` o `pendingMutations >= 8`.
- `readState = unavailable`: tratar el estado de sync como `blocked` aunque los contadores muestren `0`; revisar `IndexedDB` antes de operar.

| Severidad | Criterio                                                                   | SLA sugerido                                |
| --------- | -------------------------------------------------------------------------- | ------------------------------------------- |
| `SEV-1`   | `> 3` usuarios críticos `> 30 min`, o pérdida/corrupción de datos clínicos | Respuesta `< 15 min`, mitigación `< 60 min` |
| `SEV-2`   | `1–3` usuarios con cola atascada `> 15 min` o conflictos persistentes      | Respuesta `< 60 min`, mitigación `< 4 h`    |
| `SEV-3`   | Incidente individual recuperable (retry/reload)                            | Mismo día hábil                             |

## Diagnóstico rápido tras abrir o F5

Revisar en orden antes de asumir pérdida de datos (`src/hooks/controllers/dailyRecordBootstrapController.ts`):

1. `remoteSyncStatus`: `bootstrapping` | `ready` | `local_only`.
2. `remoteSyncState.reason`: `auth_loading` | `auth_connecting` | `offline` | `runtime_unavailable` | `auth_unavailable` | `ready`.
3. `recordRuntime.availabilityState`: distinguir `temporarily_unavailable` (fallo de lectura) de `confirmed_missing` (ausencia real confirmada).
4. `bootstrapPhase`: `remote_runtime_bootstrapping` → `remote_record_bootstrapping` → `record_ready` (o `remote_record_timeout` / `confirmed_empty` / `local_only`).
5. Bloqueo al volver a pestaña inactiva: verificar evento `daily_record_clinical_inputs_block_completed` (`blockedForMs`) en telemetría local u `operational-telemetry`.

## Estados del outbox y acción segura

| Estado                              | Significado                                        | Acción                                                   |
| ----------------------------------- | -------------------------------------------------- | -------------------------------------------------------- |
| `PENDING` reciente                  | Mutación local aceptada, esperando flush.          | Esperar backoff; no limpiar caché.                       |
| `PENDING` antiguo (`>= 15 min`)     | No drenó en presupuesto.                           | Validar red/auth, recargar una vez; escalar si persiste. |
| `PROCESSING` (`leaseUntil` futuro)  | Otra pestaña/worker la tiene tomada.               | Esperar expiración o cierre natural; no reenviar manual. |
| `PROCESSING` (`leaseUntil` vencido) | Worker previo obsoleto.                            | Recargar o esperar siguiente ciclo online.               |
| `FAILED`                            | Error no recuperable automático (permisos/config). | Ir a Procedimiento 3 antes de reintentar.                |
| `CONFLICT`                          | Auto-merge no pudo resolver sin riesgo.            | Ir a Procedimiento 4 y revisar campos afectados.         |

- `pre-outbox` (`direct_queue`): primero guarda local + tarea `PENDING`, luego intenta remoto y hace `ack` por `mutationId`. Si `direct_queue` envejece sin errores recientes, escalar a ingeniería.
- `sync_queue_stale_claim_noop`: carrera multitab recuperable; escalar solo si coincide con `oldestPendingAgeMs` crítico.
- `deleteDay`/`moveToTrash` no usa outbox transaccional: exige borrado local estricto; limpieza remota best-effort.

## Procedimientos por incidente

### 1. IndexedDB bloqueado (modo degradado)

1. Cerrar pestañas duplicadas de la app y pulsar **Reintentar** en el banner.
2. Si persiste, seguir la regla de oro antes de cualquier limpieza; si la cola es ilegible, escalar.
3. Cierre: `oldestPendingAgeMs` desciende y nuevos cambios guardan sin fallback.

### 2. Cola atascada o contaminación de sesión (`orphanedTasks > 0`)

1. Confirmar `ONLINE` y que `ownerKey` coincida con el usuario autenticado.
2. Si otro usuario ve tareas ajenas: suspender esa sesión sin exponer PHI, cambiar por el flujo autorizado y escalar si persiste (sin borrado local).
3. Clasificar el error en **Eloísa → Guardado local** (usar **Ver más envíos** para lotes antiguos):
   - **«Plazo de edición cerrado»** (48 h vencidas, SAVE-04): reintentar nunca funcionará; si el dato hace falta, un `admin` lo ingresa y luego se elige **Descartar envío**.
   - **`permission-denied`** → Procedimiento 3.
   - **`sync_daily_record_base_review` / `base_required`** → conservar la tarea local, comparar intención original vs censo remoto y volver a emitir solo cambios vigentes (no reintentar ciegamente ni sustituir la base por hora local).
   - **`ConcurrencyError`** → Procedimiento 4.

### 3. `permission-denied`

1. Confirmar email, rol efectivo y ruta afectada (Firestore `hospitals/{id}/...` o Storage `censo-diario/...`, `entregas-enfermeria/...`).
2. Contrastar contra `firestore.rules` / `storage.rules`, corregir rol o reglas y redesplegar.
3. Verificar que el reintento salga de `FAILED`.

### 4. Conflicto de concurrencia, Centro de Conflictos e incidentes del censo

1. Revisar `syncContract.changedPaths`, `mutationId`, `clientId`, `tabId` y el evento `CONFLICT_AUTO_MERGED` (`lastWriteWins === false`, `mergedPaths`, `blockedPaths`, `invariantChecks`, `snapshotRecovery`).
2. Priorizar por contexto (`src/services/repositories/conflictResolutionDomainPolicy.ts`): `clinical`, `staffing`, `movements`, `handoff`, `metadata`, `unknown`. Salud de convergencia: `healthy` | `recoverable` | `needs_review` | `unsafe` (nunca resolver `unsafe` en automático).
3. **Diagnóstico desaparecido tras mover cama:** confirmar en auditoría `PATIENT_BED_CHANGED` (`sourceBed`, `targetBed`, `diagnosis`) y `CONFLICT_AUTO_MERGED`; verificar `beds[targetBed].pathology`.
4. **Alta en observabilidad ausente en altas del día:** `PATIENT_DISCHARGED` no es fuente única; revisar `discharges[]` por `id`, `rut`, `patientName` y `movementDate`. Si un merge descartó un movimiento local nuevo, reconstruir desde `originalData` o snapshot pre-merge y dejar auditoría.
5. **Centro de Conflictos (`admin` / `nurse_hospital`):**
   - `Bloqueado por seguridad clínica`: no restaurar desde UI (borraría hechos posteriores).
   - `Requiere revisión`: restaurar **solo** si corresponde al día correcto, corrige una pérdida visible real (alta, traslado, CMA, movimiento o diagnóstico), no revive tombstones ni duplica paciente en dos camas, y queda auditado como `CONFLICT_VERSION_RESTORED`.
   - **No restaurar** solo porque exista snapshot (p. ej. si `mergedPaths` ya conserva el movimiento, si el snapshot expiró por TTL o si es una brecha de UI).
6. **Tombstones de movimientos (`discharges`, `transfers`, `cma`):** un movimiento con `deletedAt` (`deletedBy`, `deletedReason`) permanece en el snapshot pero no aparece activo ni cuenta en exportaciones/MINSAL y prevalece frente a colas antiguas. Sin `clinicalEpisodeId`, el episodio se identifica por `rut + admissionDate/firstSeenDate [+ admissionTime]`.

### 5. Autoridad de servidor, frescura de pestañas inactivas y `revision_mismatch`

Con `settings/rayenImportPolicy` (`schemaVersion: 2`) activo en producción, las reglas rechazan escrituras directas sobre la creación del día, `beds` y `bedTypeOverrides` (frontera irreversible sin rollback por cliente). Todos los guardados completos, reenvíos de cola y parches de camas pasan por `saveDailyRecordWithClinicalAuthoritySantiago` / `patchDailyRecordWithClinicalAuthoritySantiago` (`southamerica-west1`, `mode: 'enforced'`).

- **Pestañas inactivas:** al volver tras inactividad, los campos y acciones clínicas se bloquean hasta confirmar frescura remota (query/refresh, snapshot realtime sin `hasPendingWrites` o escritura aceptada); lectura, historial y documentos siguen disponibles. Revisar `daily_record_resume_refresh_started`, `daily_record_resume_refresh_completed` (`blockedForMs`, target p95 `< 3 s`), `daily_record_clinical_patch_blocked_until_fresh` y `daily_record_resume_refresh_failed`.
- **Contrato de revisión (`syncContract`):** cada escritura clínica envía `expectedVersion`, `baseRevision`, `recordRevision`, `mutationId`, `clientId`, `tabId` y `changedPaths`. Un rechazo `revision_mismatch` es esperado cuando otro usuario modificó Firestore; no tratarlo como fallo de red ni forzar sobreescritura sin contrastar contra remoto.
- **Señales a vigilar en `functionsTelemetry` (`service = dailyRecordWriteAuthority`):** aumento de `permission-denied` (roles/claims), `failed-precondition` (duplicados o episodios cerrados activos) o `degenerateFallbackEpisodeKeys > 0`. La telemetría nunca registra PHI (ni RUT, nombre, diagnóstico ni notas).

### 6. Reconstruir un día vacío o sin censo

- Día actual con censo previo: usar **Copiar pacientes del día anterior** (dispara vista previa Eloísa si está disponible).
- Día histórico confirmado ausente (dentro de ventana admitida): usar **Reconstruir desde Eloísa** con revisión obligatoria (nunca copiar signos vitales actuales al pasado).
- Preflight Eloísa: requiere extensión anunciando `sync-preflight-verification` y `syncPreflight: true`; si falla, actualizar extensión y recargar pestañas.

## Flags de diagnóstico puntual (no dejar activas en operación)

- Consola runtime: `?logLevel=debug` (o `localStorage.setItem('hhr_log_level', 'debug')`; limpiar al terminar con `localStorage.removeItem('hhr_log_level')`). Niveles: `debug`, `info`, `warn`, `error`, `none`.
- Trazas repositorio local: `VITE_DEBUG_REPOSITORY=true`.
- Taxonomía operativa canónica (`src/shared/observability/operationalRuntimeState.ts`): `retryable`, `recoverable`, `degraded`, `blocked`, `unauthorized`.

## Verificación local y escalamiento

```bash
npm run typecheck
npm run check:quality
npm run check:repo-hygiene
npm run test:emulator:sync:ci
npm run test:rules:ci
```

Escalar a ingeniería ante `> 3` usuarios críticos `> 30 min`, `permission-denied` en rutas previamente válidas o pérdida/corrupción de campos; adjuntar usuario/email, hospital, fecha/hora, captura de `System Health`, error completo de consola (stack + code) y acción que lo gatilla (sin PHI ni tokens).
