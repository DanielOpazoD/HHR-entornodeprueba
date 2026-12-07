# Comportamientos del Sistema

Documentación de comportamientos automáticos y esperados del sistema HHR.

## Ocupaciones y traslados desde Eloísa

- CMA y hospitalización pueden compartir un nombre de cama en origen. HHR conserva y muestra
  ambos episodios en filas distintas, por ejemplo `CMA NEO1` y `NEO1`; la coincidencia del nombre
  no autoriza eliminar ni dar de alta a un paciente.
- Urgencias reconoce `B1UEA`–`B4UEA`. Estas ubicaciones y las filas CMA aparecen cuando están
  ocupadas, sin aumentar las 18 camas instaladas ni convertir esos casos en elegibles CUDYR.
- Antes de bloquear un ingreso por cama ocupada, se verifica si el ocupante ya se trasladó.
  Una ubicación oficial comprobada por episodio permite moverlo primero, conservando sus notas,
  incluso entre Hospitalizados y Urgencias. Una evidencia ausente o ambigua mantiene la revisión.
- La sincronización pertenece al día solicitado, aunque se ejecute después. Los ingresos y egresos
  de la madrugada siguiente pertenecen a su turno nocturno hasta el relevo de las 08:00/09:00 de Rapa Nui.
  La fecha y hora que se muestran conservan el momento real del movimiento.
  La ubicación histórica se obtiene de los movimientos anteriores a ese relevo; nunca se sustituye
  por la cama actual de Gestión de Camas. Tampoco se usan movimientos posteriores a la captura.
- La identidad del episodio prevalece sobre el nombre de la cama. Un episodio con dos alias no
  se duplica; un registro antiguo sin episodio exige RUN y sello de ingreso completos y coincidentes
  para separar una ocupación CMA antes confundida con la hospitalaria.

- La antigüedad no bloquea una consulta histórica: cada episodio requiere evidencia propia de
  identidad, intervalo y ubicación al cierre. El censo agregado de Gestión de Camas no es
  garantía de población completa. La consulta clínica debe seguir alcanzando el día elegido
  al repetir la sincronización, aunque tenga un checkpoint reciente.
- Un intento cerrado como parcial se recupera con una captura nueva y nueva autorización.
  No se cambia a `applied` un historial terminado para permitir nuevas escrituras.

Contrato y pruebas: [sincronización de censo](../src/features/rayen-import/README.md).

## Identidad de controles y continuidad de los RN

- Cada control clínico se identifica por su función, día y episodio del paciente. El diagnóstico
  y el subtipo obstétrico tienen identidades diferentes incluso dentro de la misma celda; al cambiar
  de día u ocupante no se acumulan controles anteriores. El diagnóstico guardado no se modifica
  para corregir una repetición visual.
- Los pasaportes conservan su identificador completo y su tipo de documento al sincronizar,
  también al consultar ubicaciones históricas. Las letras no se eliminan para formar un RUT.
  Si HHR ya identificó un pasaporte numérico, una captura sin tipo de documento no lo reclasifica.
- Una cuna se identifica como `C-R3`, `C-H2C2`, etc., también cuando el RN figura sin madre en
  una fila propia. Esa presentación no cambia su clasificación ni su elegibilidad CUDYR.
- Si el RN sigue clasificado como cuna y su madre está identificada en otra ubicación, acompaña
  automáticamente a su madre. La propuesta muestra un aviso breve para actualizar Gestión de Camas;
  la confirmación habitual del censo registra el responsable y vuelve a verificar ambos episodios.
  La cama por sí sola no identifica a la madre. Una identidad ambigua requiere revisión. Sin madre
  identificable se conserva la cuna independiente. El RN enfermo en cama hospitalaria mantiene su
  clasificación propia y los criterios de estadística y CUDYR que le correspondan.
- Una decisión ya revisada no vuelve a preguntarse mientras la fuente mantenga la ubicación
  aceptada, ni cuando Gestión de Camas finalmente coincida con ella. Una cuna que vuelve a quedar
  desfasada acompaña a su madre identificada con aviso; los cambios de clasificación requieren revisión.
- Si el alta materna ya existe y falta el alta asociada del RN, una consulta completa que confirma
  la ausencia de ese episodio permite completar solo el movimiento asociado. Se conserva el alta
  materna con su fecha y hora; no se duplica ni aumenta el egreso estadístico por el RN en cuna.
  Un RN activo, una consulta incompleta o una identidad ambigua impiden inferir esa salida.
- Un RN sin RUN propio puede consultarse por su episodio exacto y el RUN de su madre ya vinculada.
  Ese RUN solo identifica la consulta; no se convierte en el documento del RN. Una fecha explícita
  de alta administrativa sigue siendo válida si la respuesta antigua omite el booleano de alta;
  el cierre clínico (`endPeriod`) por sí solo no acredita ese egreso.
- Una reparación de camas no elimina una cuna solo por encontrar el alta materna. El RN conserva
  sus datos y sigue visible hasta tener su propio movimiento verificado. Si el egreso se recupera
  para un día anterior, se preservan la ubicación, notas y datos corregidos de ese episodio en HHR.
- Los movimientos históricos y la reparación de sus ocupaciones se confirman juntos cuando
  separarlos produciría un censo inconsistente. Se exige la versión remota revisada y confirmación
  del servidor; no se continúa sobre un guardado pendiente ni se reemplazan ajustes CUDYR saneados.
- Un caso pendiente del día anterior conserva su episodio en la revisión y solo bloquea ese
  episodio. Los demás pacientes verificados pueden completar signos y escalas. Sincronizar el día
  actual también completa el CUDYR del turno nocturno anterior a partir de su fecha de aplicación.

## Profesionales descubiertos desde Eloísa

La sincronización clínica y la revisión de Dotación registran automáticamente los autores
de actividad firmada de Enfermería/TENS, sin exigir un alta manual previa. El registro
aditivo se conserva en IndexedDB, con clave `eloisa-staff-identities-v1:<hospital>`,
y se publica en el catálogo compartido de Firestore. Una transacción lee y actualiza
conjuntamente `settings/eloisa_staff_catalog`, `settings/nurses` y `settings/tens` del
hospital: conserva profesionales existentes, incorpora descubrimientos y unifica sólo
aliases verificables. Los suscriptores autenticados reciben los cambios en otros equipos.

- Se conserva el ID de profesional cuando Eloísa lo expone. Los aliases sólo se vinculan
  por ese ID o por campos estructurados de nombre/apellido de la fuente, con un único destino.
- Homónimos y aliases ambiguos permanecen separados; Enfermería y TENS nunca se fusionan.
- El historial de escalas resuelve el nombre para presentación sin reescribir el autor
  original ni eliminar aplicaciones con puntajes distintos.
- El alta automática no concede el peso de evidencia de un catálogo manual para asignar
  turnos, ni siquiera después de publicarse: la procedencia se conserva en
  `manuallyCatalogued`. Se mantienen la revisión de dotación y las exclusiones de relevo.
- Un fallo al persistir se informa como error de dotación; puede reintentarse sin duplicar
  personas. El registro local se conserva tras recargar y no depende de la red interna
  para consultar identidades ya descubiertas. Si falla la confirmación compartida, no se
  genera una propuesta de turnos con esas observaciones; los datos clínicos no se descartan.

En los catálogos de Enfermería y TENS, **Buscar profesionales en censos** revisa registros
locales y todos los censos del hospital disponibles en el servidor, en páginas de 50.
Lee exclusivamente autores y roles estructurados de escalas, signos vitales, responsables
UPC y asignaciones, incluyendo cunas clínicas y datos conservados de egresos. No extrae
nombres del texto clínico, no cambia pacientes ni asignaciones y no borra funcionarios.
La fecha del censo sólo contextualiza las asignaciones históricas; no se crea evidencia
horaria para inferir turnos. La publicación ocurre después de completar todas las lecturas;
un fallo o cancelación previo al guardado no publica una recuperación parcial. El resumen
cuenta nombres encontrados, no necesariamente personas nuevas ni identidades ya verificadas.

Implementación: `eloisaStaffIdentity.ts`, `eloisaStaffDiscovery.ts`, `eloisaStaffRegistry.ts`,
`sharedEloisaStaffCatalog.ts`, `censusStaffDiscovery.ts`, `recoverCensusStaff.ts`, `useEloisaStaff.ts` y
los callbacks de registro de `clinicalFillRunner` / `collectNursingStaffingProposal`.

---

## 1. Auto-Detección de Versión

`useVersionCheck` crea temporizadores y suscripciones por montaje del efecto y los
retira al limpiarlo. Si React vuelve a montar el efecto (incluido StrictMode),
restablece la comprobación sin acumular listeners. No se conserva una bandera de
“ya iniciado” después de destruir esos recursos.

### Descripción

El sistema detecta automáticamente cuando hay una nueva versión desplegada y actualiza el navegador del usuario sin intervención manual.

### Comportamiento Esperado

1. Al abrir la aplicación, se consulta `/version.json` del servidor
2. Si la versión del servidor es diferente a la versión local guardada:
   - Se eliminan los Service Workers legacy o desalineados
   - Se limpian los cachés del Service Worker
   - Se invalida la caché local de configuración Firebase
   - Se deja una marca persistente para refrescar solo los registros diarios recientes (hoy y ayer) después de que Firebase esté listo
   - En el siguiente arranque, auth intenta rehidratar una sesión Firebase ya existente antes de depender del observer continuo
   - La página se recarga automáticamente
3. Durante sesiones largas, la app vuelve a verificar el runtime desplegado:
   - al recuperar foco;
   - al volver la pestaña a estado visible;
   - y en un polling liviano periódico.
     Las comprobaciones simultáneas comparten una única reconciliación en curso por pestaña,
     incluido el arranque. Al resolverse o rechazarse, la siguiente comprobación puede volver
     a consultar la versión; no se conserva una caché indefinida ni se añaden reintentos automáticos.
4. Si el deploy es compatible, la reconciliación sigue siendo silenciosa.
5. Si el contrato runtime o el schema remoto quedan por delante del cliente:
   - se bloquea escritura sensible;
   - la UI marca al cliente como desactualizado;
   - y se exige recarga/actualización para evitar corrupción.
6. El usuario ve la nueva versión sin necesidad de "borrar datos del sitio"
7. Tras la recarga por deploy, hoy y ayer se refrescan por la lectura habitual del censo. La
   copia local sigue disponible si el servidor falla o confirma que no tiene el día. Si el
   servidor entrega el día, la lectura conserva las ediciones pendientes según SAVE-01.
   La marca se retira cuando ambas lecturas quedan confirmadas.

### Archivos Relacionados

- `src/services/config/clientBootstrapRecovery.ts` - Reconciliación temprana de deploy y cleanup de SW legacy
- `src/services/config/postDeployRecentRecordRefresh.ts` - Refresco selectivo post-deploy de registros diarios recientes
- `src/app-shell/bootstrap/useVersionCheck.ts` - Revisión secundaria, polling y re-check por foco/visibilidad
- `src/context/VersionContext.tsx` - Validación de schema y contrato runtime
- `src/services/config/runtimeContractClient.ts` - Lectura del contrato runtime publicado
- `netlify/functions/runtime-contract.js` - Endpoint runtime publicado por Netlify/Functions
- `scripts/config/versionRuntimePlugin.ts` - Sirve la identidad actual sin caché en desarrollo y genera `version.json` en cada build
- `vite.config.ts` - Crea una sola identidad para el runtime y el bundle

### Cuándo Ocurre la Recarga

- Solo cuando hay diferencia de versión detectada
- Puede ocurrir antes de inicializar Firebase si se detecta un deploy nuevo o un `sw.js` legacy
- No ocurre en la primera visita (solo guarda la versión)
- Si el contrato runtime es incompatible, la prioridad es seguridad de datos, no continuidad silenciosa.

---

## 2. Sincronización de Datos al Iniciar

### Descripción

Al abrir la aplicación, el sistema sincroniza automáticamente los datos del día actual y del día anterior desde Firebase.

### Comportamiento Esperado

1. **Día Actual:**
   - Primero intenta cargar desde IndexedDB (local, rápido)
   - Si no hay datos locales → consulta Firestore (remoto)
   - Guarda en IndexedDB para próximas visitas

2. **Día Anterior (Prefetch):**
   - Se carga en segundo plano automáticamente
   - Disponible inmediatamente al hacer "Copiar del día anterior"
   - Considerado "fresco" por 5 minutos

### Modo Offline

- Si no hay conexión a internet, solo se usan datos locales
- No hay errores visibles, el sistema funciona silenciosamente

### Comportamiento Esperado de Login al Iniciar

1. El bootstrap del cliente reconcilia deploy, Service Worker y config runtime.
2. Auth revisa primero el retorno pendiente de Google redirect.
3. Si no hay redirect, intenta rehidratar una sesión Firebase ya persistida.
4. Recién después queda suscripto al observer continuo de `onAuthStateChanged`.

En el ingreso por RUT, si `signInWithRut` devuelve un rol confirmado y la identidad
coincide con el usuario Firebase resultante, se usa esa confirmación sin una consulta
adicional a `checkUserRoleSantiago`. Si faltan esos campos se conserva la consulta habitual;
Google conserva su flujo. [Contrato de acceso](AUTH_ACCESS_MODEL.md).

Esto reduce los casos donde una sesión válida tarda en materializarse después de un deploy nuevo.

### Verdad Operativa de Sync

El estado remoto ya no se interpreta solo como "Firebase conectado/no conectado". El shell distingue:

- `bootstrapping`: auth o runtime remoto aún se están materializando.
- `ready`: auth válida, red disponible y runtime remoto listo.
- `local_only`: degradación a modo local por falta de sesión válida, offline o runtime no disponible.

Además, el estado operativo conserva una `reason` interna para diagnóstico fino, por ejemplo:

- `auth_loading`
- `auth_connecting`
- `auth_unavailable`
- `offline`
- `runtime_unavailable`
- `ready`

### Archivos Relacionados

- `src/services/repositories/dailyRecordRepositoryReadService.ts` - Lectura de registros por fecha (`getForDate`, `getForDateWithMeta`)
- `src/services/repositories/dailyRecordRepositoryWriteService.ts` - Escritura y actualización de registros diarios
- `src/hooks/useDailyRecordQuery.ts` - Prefetch del día anterior

---

## 3. Sincronización en Tiempo Real

### Descripción

Los cambios realizados en un navegador se sincronizan automáticamente a otros navegadores conectados.

### Comportamiento Esperado

- Cambios guardados → enviados a Firestore → recibidos por otros clientes
- Latencia típica: < 2 segundos
- Funciona entre pestañas del mismo navegador y diferentes dispositivos

### Aislamiento por sesión local

- La cola de sincronización persistente conserva ownership por usuario/sesión autorizada.
- Un cambio de usuario en el mismo navegador invalida el outbox sensible heredado de la sesión previa.
- El objetivo es evitar que un segundo usuario reintente escrituras pendientes del anterior.

---

## 4. Modo Offline (Passport)

### Descripción

Usuarios con "passport" pueden trabajar sin conexión a internet.

### Comportamiento Esperado

- Datos se guardan en IndexedDB local
- Al recuperar conexión, se sincronizan automáticamente
- El passport tiene validez de 7 días

## 4.1. Refresh (`F5`) y restauración funcional

### Comportamiento Esperado

- Si la sesión sigue válida, `F5` debe volver al mismo contexto funcional mínimo:
  - módulo;
  - fecha seleccionada.
- Con Firebase restaurado y un rol confirmado vigente para el mismo UID y correo,
  el shell se admite sin esperar `checkUserRoleSantiago`; el observador confirma en segundo plano.
  Un cambio de rol se aplica; una denegación o ausencia de rol cierra la sesión.
  Un fallo de red conserva lo recordado, sin renovar el vencimiento, y reintenta en silencio.
- Sin ese registro, si venció o pertenece a otra cuenta, se espera la consulta habitual.
  Cerrar sesión lo borra. El contrato de identidad y plazo está en [AUTH_ACCESS_MODEL](AUTH_ACCESS_MODEL.md).
- Si la sesión expiró o quedó inválida, debe mostrarse login.
- Si el cliente quedó desactualizado frente a runtime/schema incompatible, debe exigirse actualización segura.

### Límites deliberados

- Se restaura navegación funcional mínima, no modales efímeros ni estado interno transitorio.
- Las preferencias visuales se aplican antes del primer pintado del bootstrap. La barra de fechas comparte la presentación de los controles con sus menús diferidos y, durante el bootstrap, los mantiene inactivos hasta disponer del runtime. En censo conserva Documentos, Más opciones y el espacio de conflictos para administración; no muestra un buscador provisional.
- La tarjeta de Eloísa conserva las acciones Historial, Dotación, Sincronizar y descarga durante la carga del módulo, deshabilitadas y sin afirmar conectividad. Especialidades conserva su botón mientras se carga su módulo, respetando el feature flag.
- La URL actúa como contrato mínimo de restauración usando `module` y `date`.

### Archivos Relacionados

- `src/hooks/useAppState.ts`
- `src/hooks/useDateNavigation.ts`
- `src/hooks/useAuthState.ts`
- `src/context/VersionContext.tsx`

### Comportamiento Esperado de loaders iniciales por ruta

- `"/"` y `"/login"`:
  - muestran una pantalla inicial propia del login;
  - conservan el fondo visual del módulo de inicio;
  - y usan un ícono clínico especial mientras auth/bootstrap todavía no resuelven sesión.
- `"/census"`:
  - no debe mostrar un loader inicial full-screen previo;
  - el primer estado de carga visible debe ser el loader interno del shell de censo;
  - ese loader es el que conserva barra superior, títulos y contexto visual del módulo.
- rutas distintas de login/censo:
  - no deben usar un loader inicial genérico full-screen;
  - deben mantener el chrome real del módulo origen si la ruta corresponde a un módulo autenticado;
  - el `Suspense` de `AppRouter` puede mostrar solo el loader interno del área de contenido;
  - ese loader no debe ocupar pantalla completa ni reemplazar `Navbar`/`DateStrip`.

### Fases visibles del bootstrap de app

El shell ya no debe tratar el bootstrap como una caja negra de solo `loading/no loading`.
La fase visible esperada es:

- `bootstrapping`:
  - arranque pre-auth sin señales suficientes de sesión recuperable;
  - puede mantenerse visualmente silencioso en `"/"` y `"/login"`;
  - si la ruta ya corresponde a un módulo autenticado, debe conservar el chrome de ese módulo.
- `rehydrating`:
  - existe sesión/reconexión/auth runtime en materialización;
  - no debe pintar login ni fondo de login en refreshes autenticados.
- `authenticated`:
  - shell autenticado listo.
- `unauthenticated`:
  - login real confirmado.
- `local_only`:
  - modo no autenticado o degradado sin runtime remoto utilizable.

La UI no debe reinterpretar estos casos con heurísticas paralelas repartidas entre `index.tsx` y `App.tsx`; la política de presentación debe salir de helpers del app shell.

### Contrato anti-regresión para refresh autenticado por módulo

El contrato ya no es “solo censo”; aplica al módulo origen desde el que el usuario recarga:

1. Al recargar con `F5`, no debe aparecer ningún loader global full-screen antes del shell real del módulo actual.
2. Tampoco debe aparecer una transición intermedia fija que fuerce siempre `Censo Diario`.
3. Si auth cae brevemente a `unauthenticated` mientras una sesión reciente de la misma pestaña todavía se está rehidratando, la UI no debe volver al login ni a un fondo blanco: debe mantener el chrome real del módulo origen hasta que:
   - vuelva el shell autenticado completo; o
   - se confirme de verdad que debe mostrarse login.
4. El contenido inferior del módulo puede seguir cargando por separado, pero `Navbar` y `DateStrip` deben conservar continuidad visual cuando ese módulo los usa.
5. Si el módulo origen no usa `DateStrip` real, el bootstrap tampoco debe inventarlo.
6. Si el chunk lazy del módulo todavía no cargó, el router debe mostrar un loader interno bajo el chrome, no una pantalla blanca ni un spinner full-screen.
7. Censo, entrega médica, entrega de enfermería y CUDYR conservan en la URL la fecha seleccionada por la navegación clínica compartida. Cambiar de día actualiza ese parámetro; recargar conserva módulo, fecha y registro, también en cambios de mes o año. El primer ingreso sin fecha se resuelve con el reloj clínico del hospital. Los módulos sin fecha clínica retiran el parámetro; las vistas embebidas con sincronización de URL desactivada conservan su URL íntegra. Esto no modifica las reglas de permisos ni la ventana de edición de días anteriores.

### Contrato visual preboot actual para refresh autenticado

- Antes de que React monte, `index.html` solo debe aportar continuidad de fondo, no reconstruir la barra de la app.
- El chrome visible del refresh autenticado debe venir desde React bootstrap usando los componentes reales del repo.
- Ese chrome debe respetar la ruta de origen:
  - `"/"` y `"/census"`: chrome de `Censo Diario`;
  - `"/nursing-handoff"`: chrome de entrega de enfermería;
  - `"/medical-handoff"`: chrome de entrega médica;
  - `"/transfer-management"`: navbar de traslados, sin `DateStrip` inventado;
  - y así para cualquier ruta que el shell resuelva como módulo real.
- El objetivo es separar `chrome` y `contenido`: el chrome puede mantenerse estable mientras el cuerpo del módulo termina de hidratar.
- Queda prohibido volver a una barra estática hecha a mano en `index.html`.

### Contrato visual preboot actual para login

- Login no debe mostrar spinner de arranque.
- Login no debe mostrar un frame blanco antes de que aparezca la pantalla real.
- El fondo inicial debe alinearse con la composición visual real del login, sin sustituirla por un loader de pantalla completa.
- Si el usuario está en modo noche o lo dejó seleccionado, el refresh no debe volver transitoriamente al fondo de día.
- El shell provisional y la página lista comparten `LoginScreenLayout` y `LoginCardFrame`: misma imagen, marca, ancho, tarjeta y posiciones del formulario por RUT. No recrear el antiguo botón Google grande ni barras de skeleton. Los campos provisionales permanecen deshabilitados hasta que el formulario puede recibir datos.
- El fallback de carga del formulario conserva esos campos y dimensiones; no sustituirlo por una línea «Cargando acceso» que desplace el botón de ingreso.

### Qué NO se debe hacer en refresh autenticado

- No renderizar `InitialLoadingScreen`.
- No renderizar `DefaultLoadingScreen`.
- No reutilizar suppressions visuales pensadas para login si introducen un spinner full-screen adicional.
- No agregar nuevos `Suspense fallback` full-screen delante ni dentro del router autenticado del módulo.
- No forzar siempre el chrome de `Censo Diario` si la ruta de origen es otra.
- No volver a usar una barra azul/blanca estática como “imagen estable de transición”.

### Intención de diseño

- Evitar dos transiciones full-screen consecutivas al recargar cualquier módulo autenticado.
- Mantener continuidad visual del login durante bootstrap previo a autenticación.
- Permitir que `chrome` y `contenido` carguen con ritmos distintos sin cambiar de módulo en la transición.
- Reemplazar el antiguo “flash blanco” por continuidad visual mínima y reconocible del módulo origen mientras el shell real monta.
- Tratar cualquier nuevo loader global visible o cualquier chrome de módulo equivocado como regresión.

### Archivos Relacionados

- `src/index.tsx`
- `src/App.tsx`
- `src/app-shell/bootstrap/BootstrapCensusChrome.tsx`
- `src/hooks/useAppState.ts`
- `src/components/ui/InitialLoadingScreen.tsx`
- `src/app-shell/runtime/AuthenticatedAppShell.tsx`
- `src/tests/app-shell/BootstrapRouteChrome.test.tsx`
- `src/tests/components/InitialLoadingScreen.test.tsx`
- `src/tests/components/AppLoadingBehavior.test.tsx`

### Recuperación tras borrar datos locales del navegador

#### Problema histórico

- Si el usuario borraba los datos locales del sitio y luego recargaba con `F5`, la app podía quedar varios segundos en pantalla blanca antes de mostrar login.
- El síntoma típico era un stack de `Dexie`/`IndexedDB` en consola durante bootstrap.
- La percepción era que el cliente "seguía intentando" validar una sesión ya inexistente antes de aceptar que debía volver a inicio de sesión.

#### Causa técnica

- El bootstrap de auth esperaba el flujo completo de rehidratación incluso cuando ya no quedaban pistas reales de sesión local.
- En paralelo, el singleton de feature flags intentaba leer overrides desde IndexedDB apenas se importaba.

### Exportación desde snapshot persistido

#### Contrato esperado

- Exportar PDF, Excel o respaldo no debe leer estado visual transitorio.
- Antes de exportar, el runtime debe:
  1. forzar `blur` del editor activo;
  2. esperar cualquier guardado pendiente;
  3. resolver el registro estable más reciente;
  4. recién entonces generar el documento.

#### Consecuencia operativa

- Si la pantalla muestra un cambio que ya disparó persistencia, el documento debe reflejarlo sin requerir una segunda edición “de confirmación”.
- Queda prohibido que el exportador recomponga reglas clínicas por fuera de las policies compartidas del dominio.

### Historial clínico reconciliado

#### Contrato esperado

- `patientHistoryService` es el dueño de la mezcla `IndexedDB + Firebase` para cierres de episodio.
- El timeline del buscador no debe inventar cierres clínicos en JSX ni depender de interacción del usuario para que aparezca un egreso remoto.
- Las pistas de hospitalización (`Ingreso`, `Egreso`, `Traslado`, `Fallecimiento`) deben servir para acotar el rango remoto relevante incluso si el cache local está incompleto.
- Si el navegador acababa de perder su backing store local, `ensureDbReady()` entraba en la política de recuperación de IndexedDB y consumía los delays de retry (`500ms`, `1500ms`, `4000ms`) antes de caer a fallback.

#### Comportamiento esperado actual

1. Si no hay redirect pendiente, no hay hint persistido de Firebase y tampoco hay usuario Firebase activo, auth debe resolver `unauthenticated` de forma inmediata.
2. Los feature flags no deben participar del bootstrap crítico de login vía IndexedDB.
3. Borrar datos locales y recargar debe devolver rápidamente a la pantalla de login, sin una pausa larga en blanco.

#### Decisión de diseño

- La persistencia de feature flags quedó en `localStorage`, no en IndexedDB.
- Auth conserva el observer continuo para futuros cambios de sesión, pero el estado inicial ya no espera innecesariamente cuando no hay evidencia de sesión vigente.

#### Archivos Relacionados

- `src/hooks/useAuthStateSupport.ts`
- `src/hooks/controllers/authBootstrapController.ts`
- `src/features/census/services/featureFlags.ts`
- `src/tests/hooks/useAuthStateSupport.sessionResolution.test.tsx`
- `src/tests/services/featureFlags.test.ts`

## 4.2. Bloqueo rápido local (PIN)

### Descripción

El PIN local funciona como una barrera de privacidad visual del puesto de trabajo en el navegador actual.

### Comportamiento Esperado

1. La configuración se guarda solo en el navegador/dispositivo actual.
2. Puede pedir el PIN local al abrir la app o tras un período de inactividad.
3. El bloqueo solo oculta la pantalla hasta que el mismo PIN local sea ingresado.
4. No reemplaza:
   - autenticación Firebase;
   - logout;
   - permisos por rol;
   - reglas de Firestore o controles server-side.

### Archivos Relacionados

- `src/context/SecurityContext.tsx`
- `src/features/admin/components/SecuritySettings.tsx`
- `src/components/security/PinLockScreen.tsx`

---

## 5. Respaldo Automático en la Nube

### Descripción

El sistema asegura la persistencia de documentos críticos (PDF de Handoff y Excel de Censo) respaldándolos automáticamente en Firebase Storage durante el proceso de exportación.

### Comportamiento Esperado

1. **Gatillos de Respaldo:**
   - Al descargar el PDF local de Entrega de Turno.
   - Al enviar el Censo por correo electrónico.
   - Al descargar manualmente el Excel maestro del Censo.
2. **Validación de Existencia:**
   - El sistema verifica si ya existe un archivo para la fecha y turno actual.
   - Si el archivo ya existe, el botón de "Guardar en Nube" cambia a color **Verde** y muestra el estado **Archivado**.
3. **Flujo de Usuario:**
   - La descarga local y el respaldo en la nube ocurren de forma concurrente para minimizar la espera del usuario.

### Archivos Relacionados

- `hooks/useExportManager.ts` - Orquestador central de exportaciones.
- `services/backup/pdfStorageService.ts` - Manejo de archivos PDF.
- `services/backup/censusStorageService.ts` - Manejo de archivos Excel.

---

## 6. Visibilidad Dinámica de Módulos (RBAC)

### Descripción

La interfaz se adapta dinámicamente según el rol del usuario y el contexto clínico.

### Comportamiento Esperado (CUDYR)

- El módulo CUDYR solo es accesible desde la **Entrega de Turno de Enfermería**.
- Solo es visible cuando se selecciona el **Turno Noche**, ya que es el momento normativo de categorización.
- Al activarse, mantiene el contexto de navegación del módulo padre (Handoff) resaltado en el Navbar.

---

## Troubleshooting

### "La página se recarga sola al abrirla"

**Causa:** Se detectó una nueva versión desplegada o se retiró un Service Worker legacy.
**Acción:** Comportamiento normal, no requiere intervención.

### "Los datos aparecen vacíos al inicio"

**Causa posible:** Primera vez que se abre ese día sin datos previos.
**Acción:** Usar "Copiar del día anterior" o "Registro en blanco".

### Verificación de respaldo al cambiar de vista

La consulta diferida de respaldo pertenece a la fecha, módulo y turno que la
iniciaron. Si ese contexto cambia o la vista se desmonta mientras carga el módulo,
no se inicia la consulta remota. Las respuestas y avisos tardíos del contexto
anterior se descartan, también si el presentador del aviso aún estaba cargando.
La verificación vigente conserva su estado, telemetría y avisos habituales.

### "El botón de respaldo aparece en verde"

**Causa:** El sistema ya realizó un respaldo automático exitoso para esa fecha.
**Acción:** Ninguna, el dato ya está seguro en la nube.

### "Los cambios no se sincronizan"

**Causa posible:** Sin conexión a internet o Firebase desconectado.
**Acción:** Verificar conexión. Los datos se guardan localmente y se sincronizarán al reconectar.

### "Después de cerrar sesión otro usuario no debería ver tareas pendientes anteriores"

**Causa esperada:** El logout manual ahora limpia estado sensible de sesión y ownership del outbox.
**Acción:** Si esto no ocurre, tratarlo como incidente de aislamiento de sesión, no como comportamiento normal.

---

_Última actualización: 4 de Abril 2026_

### Migración local y repetición de efectos

`useStorageMigration` puede esperar la autenticación antes de habilitarse. La limpieza
de un efecto invalida únicamente su respuesta; no bloquea los montajes posteriores.
Si React repite el efecto o se vuelve a habilitar durante una migración pendiente,
se comparte esa operación hasta que termine, sin duplicar escrituras. Una operación
ya terminada no se conserva como caché: el servicio mantiene su indicador persistente
de migración y sus contratos de recuperación. Las regresiones viven en
`useStorageMigration.test.ts`; `indexedDBService.test.ts` verifica los datos migrados.

### Comprobación de censo sin respuesta

Cuando no hay registro visible, la comprobación inicial muestra un error recuperable al fallar la lectura o tras 15 segundos sin resolución. «Reintentar» cancela la lectura pendiente de esa fecha y vuelve a consultarla; no ejecuta creación, copia ni sincronización de escritura. Un intento nuevamente bloqueado vuelve a ofrecer reintento tras el mismo límite. Cambiar de fecha descarta el estado visual del intento anterior.

El tiempo transcurrido y los errores nunca confirman ausencia. La creación/copia sólo aparece con `confirmed_empty`, obtenido de una lectura remota válida para la fecha seleccionada. Si llega un registro, se muestra el censo existente. Una marca de actualización anterior no oculta una ausencia ya confirmada ni un error.

### Copia clínica del día previo

La creación del censo de hoy puede conservar signos vitales previos y dispositivos del día
inmediatamente anterior cuando coinciden documento, episodio y fecha/hora de ingreso. La cama
no identifica al paciente. La cuna se valida con su propia identidad. No se aplica a días históricos,
fechas futuras, al relleno de un registro existente ni a la copia individual entre fechas.

Las mediciones conservan su fecha, hora y autor originales y los dispositivos conservan su
instalación e historial de retiros. Por decisión de producto, las celdas del censo no muestran
fechas de medición, fechas del censo de origen ni etiquetas de procedencia, tampoco como tooltip.
No reintroducir esos pies de fecha. El detalle clínico y la metadata conservan sus registros.
La verificación pendiente permanece en el estado interno, sin mensajes naranjos ni «Por verificar»
repetidos en las filas. Una
respuesta vacía, fallida o ambigua no acredita verificación ni retiro. Los retiros requieren evidencia
explícita con instalación coincidente e instancia única; no se deducen de ausencia en una lista.

La transacción de autoridad vuelve a leer el día previo y deriva la copia desde ese documento,
ignorando mediciones y marcas de verificación propuestas por el cliente. El destino debe faltar y
ser el día actual de Rapa Nui. La fuente nunca se escribe. Los cambios de episodio impiden reutilizar
la evidencia; se conserva la protección de campos clínicos para todos los demás guardados.

La primera sincronización vuelve a consultar las fuentes. Datos idénticos no generan deltas de
mediciones; sí se persiste el cambio de verificación. No se heredan checkpoints de cobertura de
escalas/personal que pudieran omitir una revalidación. Esto reduce datos reescritos, sin prometer una
reducción de consultas HTTP. El despliegue del callable actualizado debe preceder al cliente para
habilitar el nuevo campo de procedencia; no se amplían permisos ni se ejecutan migraciones.

La semilla clínica se carga al construir el día nuevo y permanece en precache para conservar el uso sin conexión. La verificación de lo copiado se carga al iniciar la sincronización que obtiene informes remotos frescos; si falla la carga de ese módulo, el proceso falla antes de iniciar lecturas o escrituras y no marca la evidencia como verificada. Su módulo no se descarga al instalar la PWA.

El soporte compartido de los lotes clínicos callable se carga bajo demanda junto con sus únicos consumidores de sincronización en línea. La semilla de copia clínica permanece en la precaché; esta separación no cambia el presupuesto ni la disponibilidad sin conexión de la creación del día.

### Controles discretos del censo

Moa ofrece una animación sorpresa al pulsarlo, elegida al azar entre las disponibles y sin
repetir la última cuando hay alternativas. No tiene selector, biblioteca visual ni icono para
elegir escenas. El catálogo remoto y las escenas locales siguen disponibles de forma interna.
La X para ocultarlo mide 8 px, dentro de un botón de 24 px accesible por teclado; Escape también
lo oculta y devuelve el foco al control de la barra. Se conserva la pausa automática y el
movimiento reducido.

Las filas de pacientes trasladados muestran la cama de origen sin el sufijo de tipo de cama
(por ejemplo, MEDIA o INTERMEDIA). El registro del traslado y sus acciones se conservan.
