# Bundle Risk Ledger

Estado: activo
Owner: architecture
Última actualización: 2026-11-27

## Scope

Este ledger gobierna los chunks que hoy explican el warning de tamaño de Vite o quedan cerca de sus presupuestos. No cambia comportamiento clínico; documenta por qué el release no queda bloqueado y qué señal debe disparar el siguiente recorte.

## Current surfaces

| Surface                     | Owner                             | Threshold                           | Current signal                                                                                                                                     | Release posture                                                          | Guardrail                                                                                    |
| --------------------------- | --------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `vendor-firebase-functions` | firebase-runtime/functions        | 30,000 bytes precached chunk budget | ~12 KB, precargado desde 2026-10-25 para evitar imports dinámicos fallidos retenidos; rechaza offline antes de llamar                              | Keep isolated and precached under its dedicated ceiling                  | `check:bundle-budget`, `check:chunk-graph`, `chunkingPolicy.test`, `pwaPrecachePolicy.test`  |
| `vendor-heic2any`           | prescriptions/runtime             | 1,450,000 bytes chunk budget        | ~1,320 KB, async only for HEIC/HEIF prescription photos                                                                                            | Not a release blocker while it stays out of precache and below threshold | `chunkingPolicy.test`, `pwaPrecachePolicy.test`, `check:bundle-budget`                       |
| `vendor-pdfjs`              | clinical-documents/PDF runtime    | 520,000 bytes chunk budget          | ~455 KB, async PDF.js text/import runtime                                                                                                          | Not a release blocker while excluded from PWA install-time precache      | `chunkingPolicy.test`, `pwaPrecachePolicy.test`, `check:bundle-budget`                       |
| `pdfjs-worker`              | clinical-documents/PDF runtime    | 2,500,000 bytes async worker budget | ~2,303 KB, async PDF.js worker                                                                                                                     | Not a release blocker while excluded from PWA install-time precache      | `pwaPrecachePolicy.test`, `check:runtime-asset-margin`                                       |
| `vendor-pdf-lib`            | clinical-documents/PDF generation | 430,000 bytes chunk budget          | ~382 KB, near warning band but still below ceiling                                                                                                 | Not a release blocker while PDF generation remains on-demand             | `bundleBudgetConfig.test`, `check:bundle-budget`, `check:runtime-asset-margin`               |
| `app-bootstrap`             | app-shell/bootstrap               | 230,000 bytes startup chunk budget  | Agregado 2026-11-26 (205 KB tras aislar núcleo de `AuthContext` y limpiar exports internos del censo)                                              | Not a release blocker while pre-login imports stay clean                 | `chunkingPolicy.test`, `bundleBudgetConfig.test`, `check:bundle-budget`, `check:chunk-graph` |
| `app-authenticated-shell`   | app-shell/census runtime          | 255,000 bytes startup chunk budget  | Bajado 2026-12-02 (217,6 KB medidos tras cortar fugas estáticas de `ConcurrencyError`, `integrityGuard` y `loadDailyRecordOutbox`; ~14,7 % margen) | Not a release blocker while startup imports remain guarded               | `chunkingPolicy.test`, `check:bundle-budget`, `check:runtime-asset-margin`                   |

## Trigger policy

- Treat a hard budget failure as blocking for the PR that introduced it.
- Treat a near-limit warning as release-visible debt, not a blocker, when the runtime is async or still below the startup ceiling.
- Do not raise a threshold unless the ledger explains the owner, measured baseline and rollback path.
- Keep optional HEIC/PDF runtimes and the PDF.js worker out of install-time precache so offline install size does not grow silently.
- Run `npm run check:runtime-asset-margin` after production build when a runtime asset approaches its warning band.

## Next recommended PR

Open a focused follow-up PR for one of these, not both:

1. Reduce `app-authenticated-shell` by moving one more secondary authenticated concern behind a lazy boundary.
2. Separate PDF generation/viewer dependencies more finely so `vendor-pdf-lib`, `vendor-pdf-core` and `vendor-pdfjs` can be reasoned about by workflow instead of as one PDF family.

The next PR should include `npm run build`, `npm run check:bundle-budget`, `npm run check:chunk-graph`, `npm run check:runtime-asset-margin` and one targeted build/static test proving the dependency no longer belongs to the startup path.

## PR #469: confirmed-cache ordering (2026-09-22)

Owner: app-shell/census runtime. The cache confirmation and read-precedence helpers protect a
server-confirmed synchronization attempt from an older query/subscription result. They run in
normal daily-record writes and reads; deferring them would add a network dependency after a
successful server write. Keep this correctness boundary synchronous in the loaded runtime.

Measured CI baseline: main `bfecb6c3`, run
[35670740492](https://github.com/DanielOpazoD/HHR-entornodeprueba/actions/runs/35670740492),
reports 622.38 kB decimal (gzip 179.94–179.95 kB). PR head `56951e36`, preview run
[35744026312](https://github.com/DanielOpazoD/HHR-entornodeprueba/actions/runs/35744026312),
reports 624.47 kB (gzip 180.38 kB). The increase is approximately 2.09 kB raw / 0.44 kB gzip;
the prior ceiling was already within approximately 620 bytes of main.

Raise only this ceiling from 623,000 to 625,000 bytes (+0.32%). Keep warning bands, all other
chunk/entry/precache limits, and exclusions unchanged. Startup performance checks in both
development and production passed on the same PR head; they measure startup, not end-to-end
Eloísa synchronization time. Re-run bundle and preview checks on the final head.

Rollback: revert the cache-ordering change and this allowance together if its behavior fails
acceptance; restore 623,000 bytes. Do not remove correctness guards merely to fit the old
ceiling. Any further growth needs its own evidence or a scoped reduction of an optional
startup dependency. The existing near-limit warning remains visible.

## PR #481: episode-aware specialty pilot (2026-09-23)

Owner: app-shell/census runtime. The pilot remains disabled by default. Jev's
network client and specialty intent controller load only on demand; the shared
episode metadata and validation stay on the census write path so old clients
cannot erase a signed decision. The production build after these splits measured
`app-authenticated-shell` at 626,136 bytes, 1,136 bytes over the prior ceiling.
Allow only +2,000 bytes (625,000 → 627,000; +0.32%) for this correctness
boundary. Do not change the entry, Firebase, precache, or async chunk budgets.

The authenticated shell remains near its hard limit; next census feature work
must measure and preferably defer an optional dependency. Roll back this
allowance with the specialty pilot if that pilot fails acceptance; retain the
server-side provenance guard until its replacement is independently verified.

## Censo: inicio y menú de especialidades (2026-09-24)

Owner: app-shell/census runtime. The compact specialty menu now appears beside
the census summary instead of loading with the deferred patient table. The Jev
window and rule editor remain lazy; moving the entry control to the header adds
a small synchronous UI cost. With the same local lockfile and build command,
`origin/main` 11d1ea6a measured `app-authenticated-shell` at 626,182 bytes;
this branch measured 628,453 bytes (+2,271 bytes, 0.36%).

Raise only this startup chunk ceiling from 627,000 to 630,000 bytes (+0.48%).
The remaining margin is 1,547 bytes on the measured build; entry, precache and
other chunk limits remain unchanged. Keep the size warning visible and run
`build`, `check:bundle-budget` and startup performance checks before release.
Rollback: move the specialty entry back behind the deferred census table and
restore the 627,000-byte ceiling if the header change regresses startup.

## RN y recuperación del archivo CUDYR (2026-10-10)

Owner: census/sync. The patient, census and movement contracts share immutable string Zod
validators to avoid duplicating the same validator in the authenticated shell.
No accepted values or validation behavior change. Server-verified CUDYR archive
recovery and shared report facts stay available as on-demand assets and are
excluded from install-time precache, like their online-only report and sync owners.
Offline clinical writes and their durable outbox remain cached. All byte ceilings
remain unchanged. Validate with schema tests, `pwaPrecachePolicy`, `build`,
`check:bundle-budget`, `check:chunk-graph` and preview/runtime performance checks.
Rollback: restore the two precache entries and the repeated field constructors;
archive payloads and Firebase records require no migration.

## Moa opcional y barra azul (2026-10-11)

Owner: app-shell/navbar. Las secuencias comparten la identidad y el renderer. La barra
usa un degradado compartido con el preboot; ya no solicita el paisaje.
El activador es un retrato SVG estático. Moa comienza oculto. Sus dieciocho escenas
tienen seis fotogramas ilustrados cada una en PNG con transparencia y resolución
doble; se solicita el saludo común para el reposo y la escena seleccionada, con un máximo de 300 KB por atlas
y 4 MiB para el conjunto. El módulo decorativo se descarga al activarlo. Su JS, CSS y atlas quedan
fuera del precache; el censo y el activador siguen disponibles si falla la descarga.
No se excluyen dependencias clínicas, no se amplían límites y no se añaden librerías
ni cachés. La primera activación requiere acceso al módulo, incluido el caso offline.

La X y Escape cierran Moa; la pestaña oculta pausa el movimiento y el movimiento
reducido muestra escenas estáticas. El reposo no tiene animaciones recurrentes.
Comprobar `pwaPrecachePolicy`, `check:bundle-budget`, `check:chunk-graph`,
`check:runtime-asset-margin` y las pruebas de gestos, teclado, recarga y fallo de chunk.
Rollback: revertir componentes, estilos y las dos exclusiones de Moa en Vite y el
inventario de presupuesto. No hay migración de información clínica.

## PR #892: durable queue wakeup

Using the same local Node 22.22.2 toolchain, lockfile and environment, base
`b0262b91e` measures 630,000 bytes and the synchronous wakeup implementation
measures 630,254 bytes (0.041% growth). Its timer resumes eligible durable writes
after session admission without a new edit or network event. Raise only the
authenticated shell ceiling to 630,400 bytes; all other budgets stay unchanged.
The prior ceiling had no headroom. Splitting this small runtime adds loading
complexity without a useful reduction; keep the existing engine and retry policy.
Guardrails: session-readiness and timer tests, lease/quarantine tests, critical
E2E recovery, bundle budget and preview smoke. Rollback: revert PR #892; persisted
outbox entries remain intact. This allowance is not headroom for new UI features.

## Fase 1a P4a: higiene de escritura en días divididos

Con el mismo toolchain local (Node 24.14.1, mismo lockfile), `main` en `257900995` mide
628.935 bytes y la higiene de escritura de días divididos mide 631.549 bytes (+0,42 %). La
higiene impide que un cliente vuelva a escribir en un día dividido copias locales de
`clinicalSyncCheckpoint` y `vitalSignsHistory`, o que cree un día con el marcador
(`docs/DESIGN_DAILY_RECORD_PHASE1_CLINICAL_DERIVED.md`, D9). La usan el auto-merge de conflictos,
que es síncrono y vive en este chunk, el guardado directo y la publicación de la cola; por eso no
puede quedar detrás de un import dinámico. La guarda de importación, que solo usan la importación
JSON y la restauración de respaldos, ya se separó a su propio módulo (−220 bytes). Se sube solo
este techo a 632.000 bytes; los demás presupuestos no cambian. Riesgo: un poco más de carga
inicial, sin dependencias ni lecturas nuevas. Guardas: pruebas de higiene, conflictos, cola,
restauración e importación, presupuesto de bundle y grafo de chunks. Rollback: revertir la PR; en
días sin marcador el comportamiento es idéntico. Este margen no es espacio para funciones nuevas
de interfaz.

## Historical sync diagnostic context (2026-10-18)

Owner: census synchronization. The authenticated shell measured 630,690 bytes
with the bounded optional diagnostic schema, compared with 630,254 bytes at
the preceding baseline. Preserve that schema at the daily-record validation
boundary so persisted incident identities survive reload. The report and its
expanded UI remain behind their existing lazy boundary. Set only this ceiling
to 631,000 bytes (600 bytes above the previous ceiling); other budgets stay fixed.
Risk: a small startup payload increase, without dependencies or additional reads.
Guardrails: schema roundtrip, episode isolation, bundle budget, chunk graph,
preview bootstrap and critical coverage. Rollback: revert this PR; optional
diagnostic fields remain backward compatible and clinical values are unchanged.

## PR #1010: validación offline con Zod 4 corregido

Owner: platform y arquitectura. Zod 4.6.7 corrige
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
El validador compartido debe seguir disponible sin conexión para leer y guardar
censos y respaldos. Se conserva en el precache; no cambia la clasificación de
chunks ni se excluyen archivos clínicos.

Comparación local secuencial con Node 22.22.2, Vite 6.4.4, modo production y
`VITE_E2E_MODE=true` (sin dotenv), sobre `main` `329df64ab` y el candidato
`0f3181337` con los adaptadores de Zod 4:

| Artefacto            |    Zod 3 / main | Zod 4 / candidato |
| -------------------- | --------------: | ----------------: |
| vendor-zod           |    55.634 bytes |      94.434 bytes |
| Precarga total       | 4.949.726 bytes |   4.988.601 bytes |
| Archivos precargados |             239 |               239 |

La diferencia total es 38.875 bytes (0,785 %), de los cuales 38.800 corresponden
al validador. El CI de `65db89c` mostró 4.871,7 KiB frente al límite de
4.836 KiB. Los imports de namespace ya eliminan exports no usados. Adoptar la API funcional Mini exigiría reescribir
los validadores clínicos; queda fuera de esta corrección de dependencias.

Se permite sólo 40 KiB adicionales en precache: de 4.952.064 a 4.993.024 bytes.
Zod tiene además un techo dedicado de 96.000 bytes, conservando los demás
límites de chunks, arranque, assets y Functions. Este margen cubre la corrección
de seguridad y no reserva espacio para nuevas funciones. El aumento afecta
la descarga e instalación offline; no acredita mayor consumo sostenido ni una
mejora de latencia.

Gates: compatibilidad de esquemas/defaults, `check:bundle-budget`,
`check:chunk-graph`, `check:runtime-asset-margin`, preview bootstrap y los E2E
críticos. Rollback: revertir dependencias, adaptadores y este margen juntos; el
regreso a las versiones vulnerables vuelve a bloquear la auditoría y no debe
presentarse como un cierre válido.

## PR #1024: exportación Word de formularios bajo demanda

El CI de `b37a9f0` midió 4.878,2 KiB de precache frente al límite de 4.876 KiB.
`clinicalFormDocx` ocupa 4,50 kB en ese build y sólo se carga desde el editor
de formularios opcional, ya excluido. Su plantilla Word vive en `docs/`, también
fuera del precache. Se excluye ese chunk con el mismo patrón en Vite y el control
de presupuesto. Se alinean además las exclusiones existentes de descargas,
verificación de arrastre e informes CUDYR en la configuración del control;
el control sigue sumando los archivos del manifest generado, sin restar exclusiones.

Se conservan los límites, el outbox, el censo, los calculadores y la carátula
de traslado disponibles sin conexión. La prueba `pwaGeneratedManifest` genera
un manifest con Workbox sobre assets sintéticos y compara su pertenencia con
la contabilidad del presupuesto. El total definitivo corresponde al build de CI.
Rollback: restaurar ambas entradas de `clinicalFormDocx`; no elevar el límite.

## PR #1028: recuperación de imports de callables (2026-10-25)

Owner: platform/auth y census/sync. El SDK de Functions sigue fuera del precache.
App monta una sola recuperación y calentamiento online para todas las rutas, incluidos
login, shell, escáner/QR, recetas, heridas y firmas. El aviso lazy tiene un fallback
vacío si no puede cargar, sin sustituir la pantalla ni los formularios.
Los resolvers rechazan antes del import cuando el navegador está offline, con
`functions/unavailable`; no se envían callables ni se cambia el comportamiento offline.

El verificador reprodujo imports retenidos hasta recargar en Firefox 144,
WebKit 26 (Safari y navegadores iOS) y Chromium 143, dentro del alcance conocido
Chromium ≤153. Ocurre tanto con conexión rechazada como con HTTP 503, aunque
`navigator.onLine` siga true. Afecta a todas las callables, incluidos patch/save
del registro diario, entrega especialista, lotes Rayen, firmas, QR y CUDYR.
Chrome 156 puede recuperar el mismo URL sin recarga.

Un fallo de carga del SDK marca el runtime como pendiente de recuperación. Incluye
el caso de despliegue con hash antiguo: el fallback SPA responde HTML al URL del
chunk y WebKit rechaza el MIME JavaScript. El detector compartido también cubre
los mensajes de Firefox y WebKit en los componentes lazy.
Mientras persista esa marca, los errores de red de la cola conservan PENDING,
payload y contador de intentos; no agotan el presupuesto ni pasan a FAILED.
Los reintentos de recuperación esperan al menos un minuto, incluso cuando el
backoff normal de la cola está limitado a 30 segundos.
Los errores permanentes y conflictos mantienen su política vigente. Una petición
sin caché a version.json confirma conectividad antes de reintentar el import.
Si el navegador sigue reteniéndolo, una región viva estable muestra un aviso fijo
que permanece visible al desplazarse. El login RUT indica recargar para restablecer
el acceso. El aviso ofrece una recarga
confirmada que advierte de lo escrito sin guardar. Recargar conserva IndexedDB y
reanuda el envío pendiente. Si el import se recupera, se retira la marca sin recargar.
No hay recarga automática, purga ni modificación de datos clínicos.

El aviso está en un chunk lazy precacheado. El build local de esta ronda mide
4.984.925 bytes de precache (margen 8.099) y 621.079 bytes de shell (margen 10.921).
El chunk del aviso mide 1.857 bytes. No se elevan límites ni se añade Functions
(12.028 bytes) al precache. El margen permanece reservado para seguridad de datos.

Guardas: el grafo generado protege también MoaHelpButton y el portal orbital;
un escáner AST clasifica todos los lazy/lazyWithRetry e imports dinámicos de los
árboles de primer pintado, con roots o excepciones opcionales justificadas.
Una nueva carga sin clasificar hace fallar src/tests/build. Se conservan las 17
excepciones del grafo. La recuperación se prueba con el engine y store Dexie reales,
aviso, confirmación, import HTTP fallido y callable sintética tras recargar en los
cuatro motores; los probes de arranque frío y especialidad usan sólo datos sintéticos.

## Aumento de precarga aprobado por el dueño (2026-10-25, opción C)

**Decisión.** El dueño aprobó subir el límite de precarga hasta unos 78 KB. Se usan 38.912 bytes: de 4.993.024 a 5.031.936 (4.914,0 KB).

**En qué se usan:**

- **`vendor-firebase-functions` (12.028 B) pasa a la precarga.** WebKit, Firefox y Chromium ≤153 retienen un import dinámico fallido hasta recargar. Por eso, una primera carga inestable dejaba sin funcionar todas las escrituras por callables. Con el chunk en el service worker, eso ya no ocurre en sesiones instaladas. El aviso de recuperación de #1028 queda como respaldo para primeras visitas. Las callables siguen necesitando red, y el cargador compartido las rechaza sin conexión antes de llamar.
- **Nuevo chunk `shared-runtime-loaders` (2.008 B), precargado.** Reúne `createCachedRuntimeLoader`, los runtimes de texto PDF y `eloisaPersonName`. Antes, Rollup los dejaba dentro del chunk `replanRayenStructure-*` (unos 43 KB), que es solo en línea y está fuera de la precarga. Así, 37 chunks quedaban atados a él (los PDF, las recetas, el escáner, farmacia y CUDYR), y las recetas y el escáner no arrancaban sin conexión. Después de separarlos solo lo importan las herramientas de Rayen y Eloísa, y el chunk de 43 KB sigue fuera de la precarga.
- **Espacio para dos PR de seguridad de datos:**
  - #1026, la nota del especialista ligada a paciente y episodio: unos 16,3 KB;
  - #1022, identidad ilegible en cuarentena: unos 5,8 KB.

  Con los dos fusionados queda un margen de unos 9 KB.

**Controles:**

- `check:bundle-budget`, con el manifiesto igual a la contabilidad.
- El guard de grafo de precarga y el escáner AST de #1028 (`src/tests/build`).
- `pwaPrecachePolicy.test.ts`, que fija que Functions y `shared-runtime-loaders` se precargan.
- `chunkingPolicy.test.ts`, que fija los cuatro módulos del chunk compartido.

**Reversión.** Volver a excluir `vendor-firebase-functions` en Vite y en el presupuesto, quitar la regla `shared-runtime-loaders` y restaurar el límite anterior. Cualquier aumento posterior requiere una nueva aprobación del dueño.

## PR #1034: proyecciones de notas y confirmación del censo (2026-10-26)

Owner: census/sync. El dueño eligió la opción C el 25 de octubre: aproximadamente
78 KiB adicionales. La integración de #1033 había aplicado 38 KiB de esa autorización.
Esta corrección de las notas de #1026 utiliza otros 8 KiB del mismo margen autorizado:
5.031.936 → 5.040.128 bytes. El aumento acumulado desde 4.993.024 bytes es 47.104
bytes (46 KiB), por debajo de los aproximadamente 78 KiB aprobados.

El candidato con Node 22.22.2 y los lockfiles sin cambios mide 5.037.813 bytes en
246 entradas de precarga: supera el límite anterior en 5.877 bytes y queda con
2.315 bytes de margen bajo el nuevo. El aumento está en las protecciones de notas,
identidad, rechazo, reintento y confirmación del censo: deben seguir disponibles
sin conexión. El build previo de main tras #998 mostraba 4.912,9 KiB; el candidato
muestra 4.919,7 KiB. Son mediciones de artefactos locales, no de latencia en producción.

Se probó una tercera pasada de Terser: el resultado fue 5.037.456 bytes, solo
357 bytes menos y todavía fuera del límite anterior. Se revirtió esa prueba;
se conservan dos pasadas, todas las entradas offline, las exclusiones existentes,
los otros límites y la banda de advertencia. Este margen corresponde a esta
corrección medida, no a funcionalidades añadidas sin medición.

Controles de cierre: `check:bundle-budget`, política y grafo de precarga, grafo de
chunks, margen de recursos, pruebas de sincronización y el cierre completo
`ci:close`. Las aserciones del límite exacto se actualizan en los dos controles
existentes; ninguno queda desactivado. Reversión: si se retira la corrección,
revertir con ella estos 8 KiB y las dos aserciones. Para mantener las protecciones
bajo el límite anterior debe demostrarse primero una reducción equivalente, sin
retirar capacidades clínicas offline.

## Revisión manual de envíos bloqueados (27 octubre 2026)

El retiro confirmado conserva la fila como respaldo local `RETIRED`; la persistencia,
las comprobaciones de sesión y el procesamiento de la cola siguen en sus caminos
existentes. La nueva interfaz de revisión y descarga se abre desde el panel Eloísa.

La primera compilación añadió un chunk de 6.067 bytes y excedió la precarga en unos
6,5 KiB; el panel Rayen también cruzó su límite de chunk. Se separan
`RayenSyncQueueDetails` y `DailyRecordTaskRecovery` como herramientas bajo demanda
del panel `RayenImportButton`, ya excluido de la precarga. Las exclusiones de Workbox
y de contabilidad enumeran exactamente esos dos chunks. Ningún límite aumenta.
El guard del grafo conserva la protección de las dependencias del arranque clínico.

Límite: abrir estas herramientas por primera vez requiere descargar sus módulos.
Si la carga falla, el cargador existente contiene el error y conserva el censo y
los envíos; no retira nada ni recarga automáticamente. Tras cargar, el retiro y
la descarga del respaldo operan contra IndexedDB sin escribir en el servidor.
La captura clínica, el guardado local y el worker no dependen de estas herramientas.
Reversión: revertir el cambio del panel y sus dos exclusiones; preservar cualquier
fila ya retirada, que nunca constituye un ACK remoto.

## Reutilización de validadores de contadores (28 octubre 2026)

Owner: schemas y census/sync. `dailyRecord.ts` comparte un validador privado de
enteros no negativos entre sus 27 usos. Conserva las reglas y los wrappers de
cada campo. No añade una dependencia ni cambia límites o exclusiones de precarga.

La comparación local contra `b45aa6bbe` usa Node 22.22.2 y la misma configuración
de producción. El shell pasa de 632.000 a 631.434 bytes. La precarga pasa de
5.040.341 a 5.039.775 bytes y conserva sus 247 entradas. Ambos se reducen en
566 bytes; el presupuesto del candidato pasa con 353 bytes de margen de precarga.
Es una medición de tamaño, con un build por lado, no de latencia. El margen sigue
siendo pequeño y no acredita capacidad para nuevas funcionalidades.

La comparación de 272 entradas sintéticas conserva salidas e issues completos.
Pasan las 34 pruebas existentes de las cinco suites de esquemas y validación
afectadas, el presupuesto, el grafo de chunks y el margen de recursos. El cierre
requiere revisión independiente y CI del SHA final según `SAFE_CHANGE_CHECKLIST.md`.
Reversión: restaurar las construcciones individuales sin cambiar el contrato de datos.

## Admisión de lecturas puntuales sobre la caché vigente (29 octubre 2026)

Owner: Daniel, con autorización explícita en este hilo para 4 KiB de precarga y
1 KiB de arranque. La corrección impide que una lectura puntual tardía reemplace
una publicación remota recibida mientras esperaba. Conserva la comprobación de
base y la admisión final de QueryClient en el código clínico disponible offline.

La base de main con #1085, `eed5a9cf5`, mide 5.038.866 bytes de precarga y
630.911 bytes en el shell. La composición exacta de las fuentes funcionales de
`6c1366c1f` con esa base mide 5.042.626 y 632.570 bytes, respectivamente, con
Node 22.22.2, el mismo lockfile y el build de producción. Son tamaños de los
artefactos locales, no latencia. Las 247 entradas del manifiesto coinciden con
la contabilidad; no hay archivos ausentes ni exclusiones precargadas.

Se aplican solo los aumentos aprobados: precarga 5.040.128 a 5.044.224 bytes y
shell 632.000 a 633.024 bytes. La composición medida deja 1.598 y 454 bytes de
margen. Los demás límites, la banda de advertencia y las exclusiones no cambian.
El riesgo es ese pequeño aumento del paquete inicial, sin dependencias nuevas
ni relecturas automáticas de red.

La revisión independiente del código y las regresiones de IndexedDB, lecturas
compartidas, inicialización y publicación final de QueryClient preceden a este
ajuste. Las cuatro aserciones existentes de los dos límites siguen activas con los
valores aprobados. El cierre requiere el presupuesto y CI del SHA final, sin
repetir la matriz local según `SAFE_CHANGE_CHECKLIST.md`.

Reversión: revertir juntos la corrección y este aumento, restaurando los dos
límites anteriores. La reversión repone el riesgo de retroceso por lecturas
tardías. No borra ni migra pendientes. Cualquier aumento adicional requiere
otra decisión del dueño y nueva evidencia.

## Revisión compartida del carro de paro (2026-10-30)

Owner: nursing handoff. Full replication of old-program PRs #177 and #178 adds
an optional review date and eight-digit text code shared by both shifts, copied
with the daily record and included in both PDFs. Schema validation, fieldwise
conflict merge and day initialization remain on the existing synchronous paths.
The nursing controls and PDF generation retain their existing lazy boundaries.

With Node 22.22.2, the same lockfile and local build settings, main
`54a36c54925539c4493ac5d1cac6add80646fa1f` measures 632,904 bytes for the
authenticated shell and 5,042,651 bytes for 247 precache assets. The feature
measures 633,857 and 5,045,484 bytes respectively: +953 bytes (0.15%) and
+2,833 bytes (0.06%). The baseline has only 120 shell bytes of headroom.

Allow only +1,536 bytes for the shell (633,024 → 634,560) and +2,048 bytes
for precache (5,044,224 → 5,046,272), using existing precache headroom for
the rest. Keep all offline assets, exclusions, warning ratios and other limits
unchanged. Final-build budgets and startup/preview checks remain release gates.
Guardrails cover leading zeros, invalid dates/codes, shared shifts, draft/date
isolation, legacy records, fieldwise merge, year/month carryover and both PDFs.

Rollback: revert the shared-checklist feature and these allowances together.
Existing records remain readable because the new root is optional; do not erase
stored shared reviews or modify clinical records as part of rollback.

## Programa del censo diario (2026-10-30)

Owner: census save and sync program. The owner authorized up to +8,192 bytes of
precache over 5,046,272 for this program, to be raised per PR only as CI requires.
Each use is listed here; the cap stops at 5,054,464.

- PR #1093, JSON importer stores only date keys: +512 bytes (5,046,272 → 5,046,784).
  Five source lines. Main was already at the cap: CI shows 4928.0 KB of 4928.0 KB
  on both sides, so the overrun is under 51 bytes.

- Braden and Downton on the Rapa Nui clock (2026-11-03): +1,536 bytes (5,046,784 → 5,048,320).
  The census cell converts stored applications with a 1 KB module in `src/domain/evaluationScales`;
  measured locally 5,047,716 bytes in 253 entries, about 1,035 over main. Reusing rayen-import's
  converters instead would have moved three modules into the precache (+7.7 KB). Remaining
  authorization: 6,144 bytes.

- Eloísa chart alerts in the census (2026-11-03): +3,072 bytes (5,048,320 → 5,051,392). The
  «Alertas» button in the SCORE cell and its lazy 1.9 KB list (`ClinicalAlertsModal`); measured
  locally 5,050,778 bytes in 254 entries, about 3,060 over main. Remaining authorization: 3,072 bytes.

- «Alertas» view and Braden/Downton switch (2026-11-04): +5,120 bytes (5,051,392 → 5,056,512).
  The owner asked to read the chart alerts in place of Signos, DMI, Scores and UPC, and to hide
  Braden and Downton, which nursing reports in those alerts instead. Measured locally 5,055,386
  bytes in 254 entries, 4,611 over main (`census-view` +4,144). This uses the last 3,072 bytes and
  goes 2,048 over the program cap (5,054,464); the owner authorized that overrun on 2026-11-04.

- PR #1106, Eloísa capture retry: chunk `RayenImportButton` 260,000 → 262,048 bytes. CI measured
  254.2 KB against 253.9 KB. It is online-only and loads after the census, so startup is unaffected.
  Precache unchanged. The owner granted full authority over this program on 2026-10-31.

- PR (clinical batch refusal cause): chunk `RayenImportButton` 262,048 → 263,072 bytes. Main
  measured 262,045 bytes (3 B left). The owner chose +1 KB on 2026-11-07 over splitting a modal out
  of the sync flow a week before go-live. Online-only, loads after the census; precache unchanged.

- PR #1326, newborn folio is not a RUN: chunk `RayenImportButton` 263,072 → 264,096 bytes. The fix
  clears a newborn's unusable number in placements, moves, closures, crib egresos and movement
  recovery; measured 263,145 bytes (73 over the previous ceiling). Granted under the owner's full
  authority for the 2026-11-08 overnight run. Online-only, loads after the census; precache unchanged.

Keep all offline assets, exclusions, warning ratios and other limits unchanged.

Rollback: revert the importer check and this allowance together. Rows stored by
earlier imports are not touched by this change or by its rollback.

## Documentos para auditoría (2026-11-02)

Owner request: download official Eloísa reports for a list of RUTs as one ZIP. The screen and its
logic live in the lazy `audit-documents` chunk (11.9 KB). It needs Eloísa and the extension online,
so it joins the online-only exclusions next to `PatientHospitalizationReportsDialog`; precache does
not grow.

The new module still adds its menu item, route and entries in the module lists to
`app-authenticated-shell`: 634,544 → 635,069 bytes measured locally (+525). Raise only that ceiling
by 576 bytes (634,560 → 635,136). The icon reuses `FileDown`, already in the bundle.

Rollback: revert the module and this allowance together. Nothing is stored, so rollback touches no
data.

## Renderizadores opcionales de jsPDF fuera de la precarga (2026-11-05)

jsPDF imports canvg (SVG, with its core-js polyfills) only from `addSvgAsImage()` and DOMPurify
only from `html()`; HHR calls neither. Rollup emitted them as generic chunks (`index.es`,
`purify.es`) that entered the install-time precache, although their only importer is the online-only
`vendor-pdf-core` chunk. They are now named `vendor-pdf-canvg` and `vendor-pdf-purify`, so the
existing `vendor-pdf-*` online-only entry covers them. Measured on main cf09aad9b: precache
5,038,234 → 4,851,533 bytes (−186,701; 257 → 255 files). `app-authenticated-shell` stays at
631,865 bytes; every other chunk keeps its modules and size, except +16 bytes of import names in
online-only `vendor-pdf-core`. The precache graph no longer needs the `vendor-pdf-core`
static-import exception. No budget changes.

Rollback: revert the two chunk names and restore the exception together.

## Holgura de arranque medida (2026-11-11)

Owner: app-shell/census runtime; responsable del producto autoriza el 2026-11-11
solo estos dos topes. El shell usaba 630.574 de 635.136 bytes (99,28 %): los
4.562 bytes libres obligaban a justificar cada cambio por tamaño, sin medir su
impacto en el censo. Se sustituye esa regla por holgura ligada a tiempo medido.

Medición secuencial en Apple M4, macOS 26.6.1, Node 22.22.2, Chromium
143.0.7499.4 (darwin-arm64), mismo lockfile y dependencias enlazadas. Comando:
`CENSUS_PERF_SAMPLES=30 CENSUS_PERF_RUNNER=a1-local-mac CENSUS_PERF_OUTPUT=<salida-nueva.json> npm run test:e2e:census-performance`.
Builds productivos E2E aislados, sin dotenv, fixture sintético sin auth real,
red externa bloqueada, service worker bloqueado y caché HTTP deshabilitada.
30 navegaciones por escenario y build, más calentamiento excluido; un build y
un navegador a la vez. Base `5517d86b3d701951e9fe824cbf36a2f212ff7f89`
frente a `5d5ec6d2c4ff92316e0e76ac3f3b9e3bc6e77fd2`
(`origin/refactor/remote-admission-step-2`).

| Escenario      | Main mediana; Q1–Q3; mínimo–máximo (ms) | Step 2 mediana; Q1–Q3; mínimo–máximo (ms) |
| -------------- | --------------------------------------- | ----------------------------------------- |
| Recarga        | 636,9; 404,9–919,8; 318,5–1.337,1       | 496,8; 414,4–631,3; 319,7–928,0           |
| Contexto nuevo | 656,3; 580,2–824,8; 451,2–1.211,4       | 636,3; 543,3–709,6; 441,9–1.024,7         |

Mediana convencional (promedio central), cuartiles de `statistics.quantiles`;
el resumen del ensayo usa p50 de rango más próximo. Ambas corridas pasaron
los presupuestos absolutos existentes. Miden navegación hasta oportunidad de
pintado double-rAF del censo poblado, no pintura física, login, confirmación
remota ni instalación offline. El equipo tenía otros procesos activos: los
intervalos se solapan ampliamente. **No hay degradación medible; esta medición
no distingue el efecto de 12 KB del ruido ni demuestra una mejora.** No se
aplicó ni alteró una tolerancia de tiempo o línea base de rendimiento.

En los builds sintéticos, el shell crece 629.916 → 642.192 bytes (+12.276),
mientras el precaché real del service worker crece 4.931.381 → 4.934.563
bytes (+3.182; 273 → 272 entradas, por cambios de partición de la rama).
Estas cifras corresponden al perfil E2E. El build normal de esta PR mide
630.574 bytes de shell y 4.932.147 de precaché (273 entradas); la configuración
no cambia sus assets. Su uso con los nuevos topes es 94,74 % y 96,96 %.

Topes: shell 635.136 → **665.600** bytes (650 KiB), +30.464; margen de
35.026 bytes sobre los 630.574 de referencia (5,26 % del nuevo tope).
El precaché **no cambia** (5.056.512): el build normal mide 4.932.147 bytes y
los ~30 KB de holgura del shell caben en su margen actual (124.365 bytes).
Ninguna exclusión, severidad, presupuesto de tiempo ni otro tope cambia.

Revisión: conservar `check:runtime-asset-margin` y su señal NEAR-LIMIT con
sus bandas actuales. Al superar ~97 % del tope del shell,
repetir la misma medición contra main y la propuesta, revisar dispersión y
obtener decisión del responsable antes de otro ajuste. Una regresión clara y
repetible bloquea el ajuste. Rollback: revertir este cambio de configuración,
ledger y expectativas de pruebas; se restauran los 635.136 bytes sin cambiar
código clínico, datos ni recursos offline. La historia anterior permanece en las entradas previas
y en Git.

## Pantalla de ingreso sin shell ni Firestore (2026-11-19, W19-BOOT)

Rollup mete en un chunk manual todas las dependencias estáticas que ninguna otra regla nombra.
Por eso `app-authenticated-shell` absorbía las utilidades que comparte con la entrada, y la
entrada cargaba antes del primer pintado el shell (627 KB) y, a través de él, Firestore
(398 KB), aun sin sesión. `chunkingPolicy.ts` reclama primero lo que la entrada importa
estáticamente (chunk `app-bootstrap`); la regla `date-strip-controls`, que solo existía para
escapar de esa absorción, se retiró. La limpieza de sesión y el refresco tras despliegue ya no
importan la cola de sincronización al arrancar.

- Cierre estático de la entrada: 11 archivos / 1.858.523 B → 8 / 1.066.332 B.
- Camino autenticado completo hasta el censo (entrada, App, ruta y vista): 2.326.272 → 2.329.484 B.
- Precarga: 4.715,7 → 4.719,4 KB (279 → 284 archivos), bajo el tope sin cambiarlo.
- `app-authenticated-shell`: 627.725 → 332.294 B; su tope baja de 665.600 a 349.000 B.
- `check:chunk-graph` falla si la entrada vuelve a cargar el shell o Firestore.

Reversión: quitar el reclamo de `chunkingPolicy.ts`, restaurar la regla `date-strip-controls` y
el tope anterior. Evidencia: carpeta W19/BOOT del programa de calidad.

## Presupuesto pre-login y recorte de `app-bootstrap` (2026-11-26)

Owner: app-shell/bootstrap. Antes de este cambio `app-bootstrap` no tenía techo propio en
`startupChunkBudgets` y el control de presupuesto solo mostraba el entry script (78,5 KB) sin el
cierre estático completo que baja el navegador antes de iniciar sesión. El grafo estático mostró
dos arrastres innecesarios en `app-bootstrap`: (1) el cromo de arranque y la barra importaban
`AuthContext` / `useAuth` desde `AuthContext.tsx` (junto con `AuthProvider` y `useAuthState`) y
`UserMenu.tsx` importaba `UserRole` como valor desde `useAuthState`; (2) `features/census/public.ts`
reexportaba dos controladores solo usados dentro de `features/census` (`censusStaffHeaderController`
y `censusEmailRecipientsController`).

Al separar `AuthProvider` en `src/context/AuthProvider.tsx` (dejando en `AuthContext.tsx` solo el
contexto y sus hooks livianos), cambiar `UserRole` a `import type` desde `src/types/authRoleTypes.ts`
y retirar esos dos reexports internos:

- `app-bootstrap`: **247.904 → 205.102 B** (−42.802 B / −17,3 %).
- JS estático pre-login total (8 archivos desde `dist/index.html`): **985.888 → 943.094 B** (−42.794 B / −4,3 %).
- `app-authenticated-shell`: 294.561 → 304.491 B (bajo su tope de 328.000 B, sin cambios de límite).
- `check-bundle-budget.mjs` ahora reporta el cierre estático pre-login (`Pre-login static JS`) y
  `startupChunkBudgets` fija un techo bloqueante dedicado para `app-bootstrap` en **230.000 B**
  (89,2 % de uso medido).
- Ensayo de arranque del censo con 30 muestras por escenario (`npm run test:e2e:census-performance`
  en Chromium 158, macOS arm64): ambos escenarios pasan holgadamente los presupuestos (2.000 ms
  visible / 5.000 ms registro) con `warm_reload` p50 121,4 → 126,6 ms / p95 184,6 → 142,4 ms y
  `cold_context` p50 163,4 → 175,0 ms / p95 178,4 → 261,6 ms (rango de ruido local sin regresión
  funcional ni cambio de ruta autenticada).

Reversión: restaurar imports a `AuthContext.tsx`, reexportar ambos controladores en
`features/census/public.ts` y retirar la entrada `app-bootstrap` de `bundle-budget.json` y
`bundle-risk-ledger.json`.

## Catálogos de personal fuera de `app-authenticated-shell` (2026-11-27)

Owner: app-shell/census runtime. El proveedor `StaffProvider` (`useStaffQuery`, `useEloisaStaff`,
`useStaffUsage`, `CatalogRepository`, `firestoreCatalogService`, `eloisaStaffIdentity`,
`nurseIdentity`) se cargaba de forma síncrona dentro de `app-authenticated-shell` aunque ningún
componente del shell consume `useStaffContext()` en el primer pintado, y `RepositoryContext`
retenía `CatalogRepository` sin ningún consumidor en producción.

Al separar `StaffProvider` (`src/context/StaffProvider.tsx`) de `StaffContext` (`src/context/StaffContext.tsx`),
montarlo de forma diferida y sin remontar hijos mediante `DeferredStaffProvider` (precargado offline
en `OFFLINE_BOOT_CHUNKS` y `firstPaintLazyCoverage.ts`), retirar `catalog` sin uso de
`RepositoryContext` y reservar `firestoreDatabaseProvider` fuera del chunk online
`clinical-documents-workspace`:

- `app-authenticated-shell`: **307.019 → 281.867 B** (−25.152 B / −8,2 %; gzip 99,15 → 90,74 kB).
- Techo de `app-authenticated-shell`: **328.000 → 305.000 B** (−23.000 B; uso medido 92,4 %).
- `StaffProvider` (2.265 B) y `useStaffQuery` (11.185 B) permanecen precargados para uso sin conexión;
  `check:bundle-budget`, `check:chunk-graph`, `check:runtime-asset-margin` y el guard de grafo de
  precarga pasan en verde.

Reversión: restaurar `StaffProvider` síncrono en `AppProviders.tsx`, restaurar `catalog` en
`RepositoryContext.tsx`, retirar `StaffProvider` de `OFFLINE_BOOT_CHUNKS` y restablecer el techo
anterior de 328.000 B.

## Historia del tope de precarga

Este texto vivía en `_precacheMaxBytesComment` de `scripts/config/bundle-budget.json` hasta el
2026-11-17; se movió aquí sin cambios para que el presupuesto quede legible. Cada aumento nuevo
del tope se anota en este ledger, no en el JSON.

- PR #353 integrated with #356-358 (2026-09-06): preserve both bounded allowances over the 4840192-byte baseline: +2048 bytes for shared inactivity and +67840 bytes for the offline clinical library. Total 4910080; no additional merge allowance.
- PR #374 adds an explicit 2 KB safety allowance for sync-notification orchestration changes and transient TSX diffing in the authenticated bootstrap path. Auth monitoring and calculators stay cached; documents remain outside precache under docs/ and templates/. No new exclusions or relaxed warning bands. Auth evidence/rollback: docs/AUTH_ACCESS_MODEL.md; library evidence: src/features/clinical-library/README.md.
- Clinical library v2 (2026-09-06): +31744 bytes (0.65%) more for the transfer cover, the critical medications sheet and three additional scores inside the lazy ClinicalLibraryDrawer chunk (84.8 KB), kept in the precache so they work offline.
- PR #384 adds a bounded 8192-byte allowance for explicit Eloisa page-state/freshness messaging and clinical-coverage validation; it adds no ignored asset pattern. Total 4952064.
- PR #1010 adds only 40960 bytes for the measured Zod 4 security upgrade (vendor 55634 to 94434 bytes, total precache +38875 bytes); new total 4993024. All offline assets remain cached. See docs/BUNDLE_RISK_LEDGER.md.
- Owner-approved raise (2026-10-25, option C): +38912 bytes, new total 5031936. It precaches vendor-firebase-functions (12028 bytes) and the new shared-runtime-loaders chunk (2008 bytes); splitting those loaders out of the online-only Rayen chunk removed the need to precache that 43 KB chunk. It also makes room for #1026 (about 16.3 KB, specialist notes bound to patient and episode) and #1022 (about 5.8 KB, unreadable identity), leaving about 9 KB of margin. See docs/BUNDLE_RISK_LEDGER.md.
- PR #1034 integration (2026-10-26): allocate another 8192 bytes of the owner-approved approximately 78 KiB option-C envelope, for 47104 bytes used since the 4993024-byte baseline. Measured candidate precache 5037813 bytes in 246 entries, 5877 over the previous cap; new margin 2315 bytes. This preserves note/day replay, refusal, retry and ACK guards offline. No assets excluded, no other budgets raised. A third Terser pass saved only 357 bytes and was reverted. See docs/BUNDLE_RISK_LEDGER.md.
- Shared nursing crash-cart checklist (2026-10-30): +2048 bytes for a measured 2833-byte feature increase over main 54a36c549 (5042651 to 5045484 bytes, 247 entries). Existing headroom absorbs the remainder. Keep every existing offline asset; see docs/BUNDLE_RISK_LEDGER.md for ownership, validation and rollback.
- Census program (2026-10-30): owner authorized up to 8192 bytes over 5046272, raised per PR only as CI requires; used 512 so far (JSON importer date-key check, PR #1093), then 1536 for Braden and Downton on the Rapa Nui clock (5048320), then 3072 for the Eloísa chart alerts in the census (5051392). The alerts view and the Braden/Downton switch (2026-11-04) add 5120, which uses the last 3072 and goes 2048 over the program cap, authorized by the owner on 2026-11-04 (new total 5056512). See docs/BUNDLE_RISK_LEDGER.md.
