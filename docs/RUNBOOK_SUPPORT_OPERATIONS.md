# Runbook Técnico de Soporte Operacional

Pauta operativa (triage, decisión y cierre) para soporte ante incidentes de sincronización, permisos, IndexedDB y acceso RUT. Complementa [RUNBOOK_SYNC_RESILIENCE.md](./RUNBOOK_SYNC_RESILIENCE.md).

## Checklist diario y severidad

Revisar `Admin > System Health`: `failedSyncTasks > 0`, `conflictSyncTasks > 0`, `oldestPendingAgeMs > 300000` (5 min) y ausencias de `permission-denied` repetidos.

| Severidad | Criterio                                                                   | SLA sugerido                                |
| --------- | -------------------------------------------------------------------------- | ------------------------------------------- |
| `SEV-1`   | `> 3` usuarios críticos `> 30 min`, o pérdida/corrupción de datos clínicos | Respuesta `< 15 min`, mitigación `< 60 min` |
| `SEV-2`   | `1–3` usuarios con cola atascada `> 15 min` o conflictos persistentes      | Respuesta `< 60 min`, mitigación `< 4 h`    |
| `SEV-3`   | Incidente individual recuperable (retry/reload)                            | Mismo día hábil                             |

## Árbol de decisión rápido

1. **`permission-denied`** → confirmar email/rol, ruta Firestore/Storage y ruleset publicado (`firestore.rules`, `storage.rules`); corregir rol/reglas, redesplegar y reintentar. Si es fuente legacy bloqueada en sesión, no forzar reintentos manuales.
2. **`ConcurrencyError` / `conflictSyncTasks > 0`** → confirmar auto-merge (clínicos locales + administrativos remotos preservados), auditoría y `conflictSyncTasks = 0`.
3. **Banner IndexedDB degradado** → cerrar pestañas duplicadas → **Reintentar** → si persiste, aplicar regla de oro de [RUNBOOK_SYNC_RESILIENCE.md](./RUNBOOK_SYNC_RESILIENCE.md) antes de cualquier limpieza.
4. **Cola atascada (`oldestPendingAgeMs` crece)** → abrir **Eloísa → Guardado local** (usar **Ver más envíos** para lotes antiguos):
   - **«Plazo de edición cerrado»** (48 h vencidas, SAVE-04): reintentar nunca funcionará; si el dato hace falta, un `admin` lo ingresa y luego se elige **Descartar envío**.
   - **«Sesión no validada» / permisos**: verificar sesión activa; usar **Reintentar** o **Descartar envío** (previa confirmación explícita) sin borrar IndexedDB ni cerrar sesión para ocultar el indicador.
   - **Sin versión de origen (`base_required`)**: requiere revisión manual contra censo remoto antes de reemitir.

## Incidentes de acceso por RUT y región

- **Ingreso aceptado seguido de cierre inmediato:** el monitor de sesión admite todos los roles administrables; si lecturas básicas devuelven `permission-denied`, comparar el ruleset desplegado en `hhr-pruebas` contra el SHA validado antes de repetir pruebas con cuenta sintética.
- **Ruta regional (`signInWithRutSantiago`):** en `hhr-pruebas` el cliente usa `southamerica-west1` por defecto (fallback automático 1 vez a `us-central1` ante `internal`/`unavailable`/`deadline-exceeded`, registrando `rut_sign_in_region_fallback`). En el navegador un 500 de plataforma puede verse como CORS; probar preflight (sano = `204` con `Access-Control-Allow-Origin`):

```bash
curl -si -X OPTIONS -H 'Origin: https://hhr-hospitalizados.app' \
  -H 'Access-Control-Request-Method: POST' \
  https://southamerica-west1-hhr-pruebas.cloudfunctions.net/signInWithRutSantiago
```

- **Override temporal a US:** fijar `VITE_ACCOUNT_FUNCTIONS_REGION=us-central1` y reconstruir el cliente de pruebas; nunca relajar límites de rate-limit (100/IP, 10/cuenta cada 5 min) ni IAM para "arreglar" un fallo de transporte.
- **Login Google redirect/popup:** marcas `hhr_auth_bootstrap_pending_v1` (timeout 45 s) y `hhr_google_login_lock_v1` evitan rebotes; si falla `BroadcastChannel` al salir, `signOut` y limpieza de sesión continúan en best-effort conservando la cola local. Ver [RUNBOOK_AUTH_ACCESS_INCIDENTS.md](./RUNBOOK_AUTH_ACCESS_INCIDENTS.md).

## Flags de diagnóstico puntual (no dejar activas en operación)

- Consola runtime: `?logLevel=debug` (o `localStorage.setItem('hhr_log_level', 'debug')`, recargar y remover al terminar con `localStorage.removeItem('hhr_log_level')`). Niveles: `debug`, `info`, `warn`, `error`, `none`.
- Trazas repositorio: `VITE_DEBUG_REPOSITORY=true` solo en depuración local.
- Alertas `[StoragePerf]`: automáticas ante latencia alta de Storage.

## Comandos de diagnóstico técnico

```bash
npm run check:operational-runbooks
npm run typecheck
npm run check:quality
npm run test:risk:admin-health
npm run test:risk:auth
npm run test:risk:platform
npm run test:sync-load
npm run test:rules:ci
npm run test:emulator:sync:ci
npm run test:e2e:critical:ci
```

## Evidencia mínima para escalar

Email de usuario, hospital, fecha/hora, captura de `System Health`, error completo de consola (stack + code), acción que lo gatilla y estado tras los pasos del runbook (sin PHI ni credenciales).
