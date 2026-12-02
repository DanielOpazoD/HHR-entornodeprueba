# Runbook Operativo: Sync y Resiliencia

## Objetivo

Guía rápida para soporte ante incidentes de datos/sincronización:

- IndexedDB bloqueado (modo degradado).
- Cola de sincronización atascada (outbox).
- Errores de permisos (`permission-denied`).
- Conflictos de concurrencia (`ConcurrencyError`).

## Antes de recargar o limpiar

Este es el procedimiento canónico para soporte. Recargar, cerrar sesión y borrar
almacenamiento son acciones distintas; ninguna acredita que una escritura haya llegado al remoto.

1. Confirmar entorno, usuario y fecha afectados. Detener nuevas ediciones en las pestañas
   implicadas y preservar texto aún sin guardar antes de cerrarlas o recargar. No usar logout
   o cierre de pestañas para intentar eliminar tareas de otra sesión.
2. Revisar el outbox y las señales de salud de esta sesión: pendientes, procesando,
   reintentando, fallidas, en conflicto y tareas huérfanas. Comparar los cambios afectados
   con su confirmación remota por los flujos de lectura autorizados; que el panel remoto
   muestre un censo no demuestra que todas las modificaciones locales estén confirmadas.
3. Si hay trabajo sin resolver, conservar IndexedDB y el perfil original. Usar los
   procedimientos de cola/conflictos de esta guía. No borrar tareas, datos del sitio ni
   almacenamiento desde DevTools. Un lease vencido no autoriza descartar su mutación.
4. Si no se puede leer la cola o el almacenamiento, registrar estado **desconocido** y
   escalar a ingeniería antes de recargar repetidamente o ejecutar limpieza. Preservar
   cualquier copia recuperable mediante el procedimiento autorizado por soporte; no
   inventar exportaciones por consola ni asumir que un CSV de diagnóstico respalda el outbox.
5. Solo considerar una limpieza destructiva con revisión explícita del responsable: cola
   legible y sin trabajo pendiente, fallido, en conflicto, procesando o reintentando;
   cambios afectados confirmados remotamente; contenido local no sincronizado preservado
   y restauración comprobada cuando corresponda. Si no se puede demostrar, no limpiar.
6. Tras una recuperación autorizada, verificar fecha, camas, altas, traslados, CMA y campos
   afectados, además de cola y errores. Que desaparezca un banner no acredita recuperación.

Para aislar un problema del perfil puede comprobarse el arranque en otro perfil con la
cuenta y entorno autorizados, sin nuevas escrituras clínicas. Conservar el perfil original:
la prueba no respalda ni recupera sus cambios locales. No compartir HAR, tokens ni datos
clínicos identificables en reportes técnicos externos; usar códigos y metadatos mínimos.

**Límite:** esta guía no incorpora una protección automática nueva. Las herramientas de
reset existentes pueden borrar almacenamiento; no invocarlas como comprobación diagnóstica
ni prometer que Firestore reconstruirá cambios que nunca recibió.

## Señales clave en dashboard

Si Eloísa muestra **Guardado local · por comprobar**, abrir el detalle. «No se pudo
leer la cola local» también puede indicar que falló sólo la lista de envíos, aunque
los contadores se hayan leído. No interpretarlo como cero pendientes ni usarlo para
autorizar una limpieza. El monitor vuelve a consultar mientras la pestaña está
visible y retira el aviso cuando la lectura se recupera; no reenvía ni descarta tareas
por mostrarlo. El evento `sync_queue_recent_operations_unavailable` sigue disponible
en salud operativa aunque no se pueda adjuntar la lista reciente.

Revisar `Admin > System Health` por usuario:

- `pendingMutations`
- `pendingSyncTasks`
- `failedSyncTasks`
- `conflictSyncTasks`
- `retryingSyncTasks`
- `oldestPendingAgeMs`
- Diagnóstico (causas) y `Siguiente acción` sugerida por tarjeta

Umbrales operativos:

- `warning`: `oldestPendingAgeMs >= 5 min` o `retryingSyncTasks >= 1`
- `critical`: `oldestPendingAgeMs >= 15 min` o `retryingSyncTasks >= 3` o `failed/conflict > 0`
- Snapshot técnico base: `reports/operational-health.md`
- Budgets completos: `docs/RUNBOOK_OPERATIONAL_BUDGETS.md`

## Diagnostico rapido del arranque

Al volver a una pestaña inactiva, la comprobación remota se reintenta automáticamente
mientras esté visible y conectada. Para comprobar su resultado, buscar
`daily_record_clinical_inputs_block_completed` en la telemetría local o los logs de
`operational-telemetry`: se conserva una sola finalización por bloqueo, con
`blockedForMs` medido hasta que responde la lectura o confirma la suscripción.
La duración numérica sobrevive al filtro de privacidad; no genera correos ni avisos.
Las confirmaciones habituales sin bloqueo no producen esta señal.

Los eventos antiguos de inicio o fallo sin finalización no demuestran un bloqueo
todavía activo: antes se descartaban las finalizaciones exitosas. Comparar muestras
posteriores al cambio, sin confundir una lectura remota con la confirmación de una
edición pendiente. Esta señal mide la espera para habilitar edición, no el tiempo
de guardado del outbox.

Cuando el incidente ocurre "solo al abrir" o "tras F5", revisar este orden antes de asumir
pérdida real de datos:

1. `remoteSyncStatus`
   - `bootstrapping`: auth/Firebase aun no terminan de resolver.
   - `ready`: el runtime remoto ya puede leer/suscribirse.
   - `local_only`: la app quedó degradada a modo local.
2. `remoteSyncState.reason`
   - `auth_loading`: bootstrap auth todavía pendiente.
   - `auth_connecting`: hay sesión válida pero el runtime remoto aún no materializa conexión usable.
   - `offline`: degradación por red.
   - `runtime_unavailable`: auth resolvió, pero el runtime remoto/config sigue no usable.
   - `auth_unavailable`: no hay sesión reutilizable.
   - `ready`: remoto operativo.
3. `isFirebaseConnected`
   - si está en `false`, el shell no debe habilitar realtime.
4. `recordRuntime.availabilityState`
   - `resolved` o `recoverable_local`: hay registro usable.
   - `temporarily_unavailable`: falló la lectura remota; no tratarlo como "no existe".
   - `confirmed_missing`: el repositorio sí confirmó ausencia real.
5. `bootstrapPhase`
   - `remote_runtime_bootstrapping`: auth/runtime remoto aun se está rehidratando.
   - `remote_record_bootstrapping`: el runtime está listo, pero la primera lectura del día sigue pendiente.
   - `remote_record_timeout`: la primera lectura remota no resolvió dentro de la ventana esperada.
   - `confirmed_empty`: ausencia real confirmada.
   - `local_only`: degradación a IndexedDB/local.
   - `record_ready`: el registro quedó resuelto para la UI.

Referencia técnica:

- [dailyRecordBootstrapController.ts](../src/hooks/controllers/dailyRecordBootstrapController.ts)
- [useDailyRecordSyncQuery.ts](../src/hooks/useDailyRecordSyncQuery.ts)
- [useDailyRecordQuery.ts](../src/hooks/useDailyRecordQuery.ts)
- [Clinical sync simulator contract](CLINICAL_SYNC_SIMULATOR_CONTRACT.md)

## Reconstruir un día anterior sin censo

Cuando la ausencia del registro está confirmada y la fecha pertenece al censo vigente o a los
siete días clínicos anteriores, el estado vacío ofrece **Reconstruir desde Eloísa** para un día
histórico. Primero comprueba Ficha Médico y Gestión de Camas; después crea el registro de esa
fecha y abre la importación con revisión obligatoria. La vista previa usa evidencia del cierre
de ese día. No se deben copiar al pasado signos vitales u observaciones actuales ni confirmar
una cama o episodio que el informe de flujo no permita demostrar.

Para el día calendario actual, cuando existe un censo del día inmediatamente anterior, la pantalla ofrece
**Copiar pacientes del día anterior** como única acción principal. La copia conserva sus
especialidades y otros datos de continuidad. Si se confirma la creación del día, inicia
automáticamente la sincronización con Eloísa y abre la vista previa para revisión antes de
confirmar cambios. Si la copia falla, no se inicia la importación. Si Eloísa no está disponible,
la copia queda creada y aparece un aviso para sincronizar cuando se restablezca la conexión.
La conexión de Ficha Médico y Gestión de Camas sigue visible como estado informativo.
Una copia no reemplaza la evidencia de un día histórico que aún no existe.
El nuevo día calendario puede iniciarse antes de las 08:00; esa excepción no habilita crear
fechas futuras ni copiar un día histórico fuera del flujo de reconstrucción.

Si no existe ese censo anterior, la acción principal es **Crear desde Eloísa** (o
**Reconstruir desde Eloísa** para un día histórico admitido). Primero verifica la conexión;
después crea el día vacío y abre la vista previa de importación. Si la lectura de Eloísa falla
después de crear el registro, el día puede quedar en blanco: volver a esa fecha y repetir
**Sincronizar**, revisar el historial y comprobar el resultado persistido tras recargar.
Junto al botón se informa si la extensión está comprobando la conexión, lista para sincronizar,
requiere atención o está preparando la sincronización. Si falla esa comprobación en el día
actual, aparece **Iniciar censo sin Eloísa** con una segunda confirmación explícita. Ese camino
crea un censo vacío para registro manual y no inicia una importación.
Si todavía se está comprobando el registro remoto, no permite crear otro día. La información
de Firebase y caché queda en telemetría, sin ocupar la pantalla de enfermería.
No usar una copia del día anterior para sustituir la evidencia histórica. Las fechas anteriores
al límite de siete días requieren revisión manual; el botón no aparece.

## Conexión previa de Eloísa

Antes de iniciar una sincronización o reintentar la información clínica, HHR solicita una
comprobación nueva de Ficha Médico y Gestión de Camas. Esta acción omite la caché de salud
y verifica la sesión autenticada de Gestión de Camas aunque exista un verde reciente.
La extensión debe anunciar `sync-preflight-verification` y confirmar `syncPreflight: true`;
si falta cualquiera, actualizar la extensión y recargar las pestañas implicadas.

Una comprobación inicial sin ambas fuentes disponibles bloquea el intento antes de crear
una ejecución: no suma una sincronización fallida al historial. Un error de lectura o
persistencia posterior a una comprobación exitosa conserva su clasificación de fallo.
Los sondeos pasivos mantienen su tolerancia breve a interrupciones y no habilitan por sí
solos la acción. Al recuperar la conexión, se vuelve a comprobar antes de arrancar.

La verificación de Gestión de Camas reserva una generación (`verificationEpoch`) y
revoca `lastVerifiedAt` en su registro canónico de `chrome.storage.session` antes de
sondear la fuente. Las respuestas sólo actualizan ese mismo vínculo y generación.
Así, reiniciar el proceso de la extensión conserva la necesidad de verificar; una
respuesta antigua tampoco revoca ni restablece una conexión posterior.

Cada captura vuelve a consultar encabezado y diagnóstico del episodio; sólo deduplica esas
lecturas dentro de la misma captura. El catálogo CIE-10 mantiene su caché de una hora.
Si el diagnóstico sigue sin cambiar, comprobar el diagnóstico principal que entrega la
fuente y la identidad del episodio; esta corrección no cambia la prioridad de selección
entre diagnósticos ni demuestra qué información entrega un episodio real.

## Procedimiento 1: IndexedDB bloqueado

Síntomas:

- Banner: "Resiliencia de Almacenamiento".
- Logs `IndexedDB` con fallback/mode degraded.

Acciones:

1. Pedir al usuario cerrar pestañas duplicadas de la app.
2. En la alerta usar `Reintentar`.
3. Si persiste, aplicar [Antes de recargar o limpiar](#antes-de-recargar-o-limpiar). Una cola ilegible exige escalar, no limpiar.
4. Verificar datos y confirmaciones tras la recuperación autorizada; el banner por sí solo no basta.

Verificación:

- `oldestPendingAgeMs` baja progresivamente.
- Nuevos cambios se guardan sin warning de fallback.

## Procedimiento 2: Cola atascada

Síntomas:

- `pendingSyncTasks` crece.
- `oldestPendingAgeMs` supera 15 min.
- `orphanedTasks` > 0 en telemetría de sync.

Acciones:

1. Confirmar conectividad (`ONLINE` en dashboard).
2. Revisar si el usuario actual heredó ownership local extraño:
   - `ownerKey` de telemetría debe corresponder al usuario autenticado.
   - `orphanedTasks > 0` indica tareas de otra sesión local no drenadas.
3. Esperar 1 ciclo de reintento (backoff).
4. Si no baja, recargar sesión del usuario.
5. Si sigue crítico, solicitar captura de consola y revisar tipo de error:
   - `permission-denied` -> ir a Procedimiento 3.
   - `sync_daily_record_base_review` -> la copia completa conserva una base que cambió
     o que ya no puede verificarse. Seguir la revisión de origen descrita a continuación.
   - Otros `ConcurrencyError` -> ir a Procedimiento 4.
   - `failed-precondition` con `base_required` -> falta una versión de origen verificable.
     El panel indica **Requiere revisión de la versión de origen** y conserva los cambios
     en el equipo. Reintentar el mismo envío no resuelve la causa y la cola lo impide.
     Conservar la tarea y revisar su intención original y el censo remoto antes de decidir
     qué cambios volver a emitir; una lectura fresca por sí sola no autoriza el pendiente.
     No limpiar almacenamiento ni sustituir su base por la hora local.

Verificación:

- `pendingSyncTasks` desciende.
- `retryingSyncTasks` retorna a 0.
- Las tareas huérfanas se atribuyen y concilian con la sesión autorizada. No exigir que desaparezcan mediante logout o borrado local.

## Procedimiento 2.2: estados del outbox y accion humana

Usar esta tabla cuando soporte vea tareas en `listRecentSyncQueueOperations` o en
`Admin > System Health`.

| Estado                                | Significado operativo                                                        | Acción segura                                                            |
| ------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PENDING` reciente                    | Mutación local aceptada y pendiente de flush remoto.                         | Esperar el backoff normal si la red está degradada. No limpiar cache.    |
| `PENDING` antiguo                     | Mutación no drenada dentro del presupuesto (`oldestPendingAgeMs >= 15 min`). | Validar red/auth, recargar una vez y escalar si no baja.                 |
| `PROCESSING` con `leaseUntil` futuro  | Otra pestaña/worker tiene la tarea reclamada.                                | No reenviar manualmente ni limpiar; esperar expiración o cierre natural. |
| `PROCESSING` con `leaseUntil` vencido | Worker anterior quedó obsoleto; la tarea puede ser reclamada de nuevo.       | Recargar la app o esperar siguiente ciclo online. Escalar si se repite.  |
| `FAILED`                              | Error no recuperable automático, usualmente permisos/configuración.          | Ir a Procedimiento 3 y corregir rol/reglas antes de pedir nuevo intento. |
| `CONFLICT`                            | La mutación local no pudo fusionarse sin riesgo de pérdida.                  | Ir a Procedimiento 4; validar campos afectados antes de resolver.        |

El contador de pendientes incluye `PENDING` y `PROCESSING` hasta su confirmación.
La antigüedad y los reintentos se conservan durante el envío. El detalle muestra
`Enviando`; un primer intento reciente mantiene la gracia de diez segundos antes
del aviso. Los envíos retirados quedan fuera del contador.

Regla de seguridad: nunca borrar tareas `PENDING`/`PROCESSING` desde soporte si no
hay confirmación explícita de que la mutación ya está reflejada en Firestore y en
la UI del usuario. Un lease vencido debe reintentarse; no es señal de descarte.

Señal avanzada: `sync_queue_stale_claim_noop` indica que un worker intentó
actualizar o cerrar una tarea que ya no tenía reclamada. Es recuperable y suele
aparecer durante carreras multitab o recuperación de leases vencidos. Si se
repite junto a `oldestPendingAgeMs` crítico, escalar con las operaciones recientes
del outbox antes de limpiar cache local.

## Apartado transversal: centro de conflictos clínicos revisables

El flujo normal sigue siendo auto-merge seguro: el usuario clínico no debe ser interrumpido cuando
la autoridad transaccional, la intención clínica y los invariantes permiten resolver. Si queda
evidencia recuperable, `admin` y `nurse_hospital` pueden abrir el centro de conflictos desde:

- censo diario;
- entrega de turno enfermería;
- entrega de turno médica.

Uso operativo:

1. Revisar módulos afectados y pacientes/camas mostrados en el centro.
2. Comparar campos resumidos antes/después.
3. Revisar el impacto anti-rollback de cada versión:
   - `Bloqueado por seguridad clínica`: no preservar desde UI; indica que el snapshot borraría
     hechos clínicos posteriores (movimientos, cama activa, tombstones o duplicados).
   - `Requiere revisión`: puede preservarse, pero el operador debe entender que ocultará contenido
     posterior no bloqueante, usualmente handoff enfermería o entrega médica.
4. Preservar una versión solo si la regla automática eligió una verdad clínica incorrecta.
5. Confirmar que observabilidad registre `CONFLICT_VERSION_RESTORED` con `reviewContext.restoreImpact`.
6. Si no hay snapshots, usar la razón del panel: TTL expirado, permiso denegado, no guardado o
   sin evidencia recuperable.

## Apartado transversal: salud de convergencia clínica

La convergencia clínica es una lectura operacional, no una nueva fuente de verdad. Compara registro
local, remoto, outbox, auditoría reciente y snapshots recuperables para responder si los datos del
censo/entregas están sanos o necesitan intervención.

Estados esperados:

- `healthy`: no hay divergencias activas.
- `recoverable`: hay trabajo pendiente que puede reintentarse sin elegir verdad clínica.
- `needs_review`: hay divergencia clínica o evidencia incompleta; revisar antes de preservar.
- `unsafe`: no se debe resolver automático, por ejemplo paciente activo duplicado.

Regla de seguridad: una acción sugerida por convergencia nunca reemplaza `authority mode`, merge por
intención clínica, invariantes post-merge ni guardrails anti-rollback del centro de conflictos.

Referencia: `docs/adr/ADR_SYNC_CONVERGENCE_HEALTH.md`.

## Procedimiento 2.3: pre-outbox y ack de escritura directa

Las escrituras críticas del censo usan flujo `pre-outbox`: primero persisten el
registro local junto a una tarea `PENDING` en una transacción IndexedDB, luego
intentan la escritura remota directa y finalmente hacen `ack` de la tarea local
por `mutationId` si Firebase confirma la operación.

Lectura operativa:

- Si la pestaña cae después de guardar localmente y antes del remoto, la tarea
  `PENDING` debe quedar disponible para flush posterior.
- Durante los primeros segundos la tarea queda retenida con `nextAttemptAt`
  futuro para que otra pestaña no la procese antes del intento remoto directo.
- Si el remoto directo confirma, la tarea correspondiente debe desaparecer del
  outbox sin pasar por `PROCESSING`.
- Si el remoto falla, la tarea ya existe; el recovery solo debe reutilizarla,
  actualizar contexto/origen y habilitar el procesamiento normal.
- Si el ack local falló pero Firebase ya aplicó la mutación, el siguiente flush
  debe reconocer `remote.meta.lastMutationId == syncContract.mutationId` como
  éxito idempotente y drenar la tarea sin reescribir.
- El servidor responde `idempotent` al mismo pedido reenviado también cuando otro equipo guardó
  otra cama después: cada campo del pedido sigue anotado en `meta.fieldWrites` con esa edición,
  la misma cuenta (`uid`) y el mismo equipo, y el valor guardado es idéntico al que trae el
  pedido. Si el pedido trae otro valor, si después se escribió cualquier campo de esa cama
  (también su paciente o su episodio), o si la anotación es de otra cuenta o equipo, decide como
  cualquier escritura.
- Si queda una tarea `direct_queue` reciente, no borrar: puede representar una
  confirmación remota pendiente o un ack local que no alcanzó a ejecutarse.

Escalar a ingeniería si aparecen tareas `direct_queue` con edad crítica y sin
errores recientes, porque puede indicar que el ack local o el trigger de recovery
no se ejecutó.

## Procedimiento 2.4: delete/moveToTrash y outbox

Decisión actual: `deleteDay`/`moveToTrash` no usa outbox transaccional.

Motivo:

- Es una operación de ciclo de vida/admin destructiva, no una mutación clínica
  offline-first como editar censo.
- La eliminación local debe ser estricta: si IndexedDB no confirma el borrado,
  la operación se bloquea.
- La limpieza remota (`moveToTrash` + `deleteRemote`) sigue siendo best-effort y
  queda registrada por soporte de lifecycle; no debe bloquear la UI local.

Reabrir esta decisión solo si aparece alguno de estos requisitos:

- borrado offline obligatorio;
- el borrado pasa a ser parte de un flujo clínico visible y frecuente;
- auditoría remota exactamente-una-vez para trash/delete;
- soporte necesita reconciliación retryable de trash remoto.

Si se reabre, implementar primero una tarea explícita tipo tombstone/delete en el
outbox, con idempotencia propia y pruebas de carrera multitab. No reutilizar
`UPDATE_DAILY_RECORD` para modelar un borrado.

## Procedimiento 2.1: contaminación entre sesiones locales

Síntomas:

- un usuario nuevo ve tareas pendientes que no generó;
- `ownerKey` no coincide con la sesión autenticada;
- `orphanedTasks` permanece > 0.

Acciones:

1. Suspender el uso de la sesión incorrecta y escalar sin exponer contenido sensible a otro usuario. Aplicar [Antes de recargar o limpiar](#antes-de-recargar-o-limpiar) para preservar trabajo.
2. Cambiar sesión mediante el flujo autorizado; no borrar outbox ni datos del sitio para eliminar tareas ajenas.
3. Reingresar con el usuario correcto y comprobar el aislamiento de sus tareas.
4. Si el problema persiste, escalar como incidente de aislamiento de sesión. Conservar el almacenamiento y aplicar [Antes de recargar o limpiar](#antes-de-recargar-o-limpiar); no ejecutar limpieza dura como prueba.

Verificación:

- el outbox vuelve a ownership del usuario actual;
- no reaparecen tareas del usuario anterior;
- `pendingSyncTasks` refleja solo actividad actual.

## Procedimiento 3: `permission-denied`

Síntomas:

- Consola: `Missing or insufficient permissions`.
- Outbox en estado `FAILED` sin recuperación automática.

Acciones:

1. Confirmar email y rol del usuario.
2. Validar colección/ruta afectada:
   - Firestore (`hospitals/{id}/...`, `stats/system_health/...`, etc.)
   - Storage (`censo-diario/...`, `entregas-enfermeria/...`)
3. Revisar reglas actuales:
   - `firestore.rules`
   - `storage.rules`
4. Corregir rol/permisos y redeploy de reglas.

Verificación:

- Nuevo intento ya no cae en `FAILED`.
- En dashboard desaparecen fallos de sync para ese usuario.

## Procedimiento 4: Conflicto de concurrencia

Síntomas:

- Error `ConcurrencyError`.
- `conflictSyncTasks > 0`.

Acciones:

1. Revisar `syncContract.changedPaths`, `mutationId`, `clientId` y `tabId` en la operación reciente.
2. Confirmar si el conflicto fue por misma ruta (`same changed path`) o por revisión remota.
3. Si fue por misma ruta clínica, comparar manualmente UI local vs Firestore antes de reintentar.
4. Si la app aplicó merge automático, verificar que campos clínicos locales se preservaron.
5. Validar que cambios administrativos remotos no se perdieron.
6. Confirmar que se encoló actualización consolidada.

Verificación:

- Registro final consistente en UI.
- `conflictSyncTasks` vuelve a 0 tras flush.

## Conflictos por contexto

Si el conflicto fue clasificado por contexto, priorizar esta revisión:

- `clinical`: validar que camas, pacientes y crib clínico preserven la última edición segura.
- `staffing`: confirmar tens/enfermeras y camas extra activas del turno.
- `movements`: revisar altas, traslados y CMA antes de reintentar.
- `handoff`: confirmar notas/responsables de entrega antes de cerrar.
- `metadata`: revisar `lastUpdated`, `schemaVersion`, `dateTimestamp` y reapertura.
- `unknown`: escalar a ingeniería con paths afectados y evidencia.

Referencia: `reports/operational-health.md` y `conflictos por contexto` allí listados.

## Diagnóstico local (desarrollo/soporte técnico)

Comandos:

```bash
npm run typecheck
npm run check:quality
npm run check:operational-runbooks
npm run report:operational-health
npm run test:emulator:sync:ci
npm run test:rules:ci
npm run test -- src/tests/integration/sync-resilience.test.ts
npm run test -- src/tests/integration/sync-ui-resilience.test.tsx
```

## Escalamiento

Escalar a ingeniería si ocurre cualquiera:

- Más de 3 usuarios críticos simultáneos por > 30 min.
- `permission-denied` en rutas previamente operativas.
- Corrupción de datos observada (campos vacíos inesperados tras sync).

Adjuntar en el ticket:

- Usuario/email, fecha/hora, hospital.
- Captura dashboard (métricas de sync).
- Error de consola completo.

### Fuente vacía versus respuesta inválida

En los canales clínicos de Eloísa, una colección explícita vacía es evidencia válida
de ausencia; una propiedad ausente o de tipo incorrecto no lo es. Dispositivos admite
también un PDF no vacío para compatibilidad. Un mensaje inválido conserva el error de
la fuente o genera uno localizado; el reintento existente se limita a esa sección.
Los canales individuales y el paquete clínico comparten los mismos normalizadores.
CUDYR aplica el mismo criterio a `items`. No convertir una respuesta inválida en una
lectura completada ni usarla para retirar información.

### Rechazos de recetas y plantillas tras actualizar reglas

Si falla una corrección de receta fotografiada, distinguir actualización de
asignación/tipo de una sustitución de imagen, ruta o autor de carga. Las primeras
requieren el actor de la sesión y la marca temporal de su comando; no reenviar
un documento completo para corregir una sola propiedad. Enfermería conserva su
eliminación manual existente. Una plantilla propia puede borrarse sin enviar un
documento posterior a la eliminación. No ampliar roles para ocultar un rechazo.

Una indicación archivada conserva el identificador del documento y la identidad
del autor autenticado. Un rol informado debe coincidir con el efectivo; la
ausencia de rol de registros antiguos sigue siendo compatible.

Las pruebas de la cola que simulan `setDoc` fijan explícitamente el transporte
legacy y restauran el entorno al terminar cada caso. El modo enforced de un build
de release no debe cambiar accidentalmente el transporte de esos fixtures. Las
suites de contrato callable y confirmación autoritativa siguen probando su ruta
propia; esto no cambia la configuración del programa ni del despliegue.
