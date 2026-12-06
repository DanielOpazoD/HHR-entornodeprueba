# Auth Access Model

## Aislamiento de limpieza y nuevo ingreso

La admisión de un usuario espera la transición de almacenamiento antes de publicar
un estado autorizado al censo. La limpieza y la admisión usan el mismo Web Lock
del origen, además de una cola por documento. Firebase y su copia persistida se
cierran dentro de esa transición, tanto en el cierre normal como en el recibido
por canal y el botón del shell de arranque.

Cada admisión inicial obtiene una generación aleatoria compartida, reutilizada
por las demás pestañas del mismo propietario. Tras cerrar, el siguiente ingreso
obtiene otra generación, incluso para el mismo usuario. Un mensaje de cierre de
una generación anterior no debe borrar el estado de la nueva. Los mensajes
antiguos sin generación conservan compatibilidad: para la protección completa
entre documentos es necesario que todas las pestañas ejecuten la versión nueva.

Se intentan independientemente registros, cola y Web Storage. Un error se propaga
y conserva la marca de limpieza pendiente; la admisión debe reintentarla antes de
habilitar datos. Para cuentas individuales `hhrn_`, la cola pendiente se conserva bajo su propietario y se retiran leases/attemptId antes de admitir otro usuario. Los registros visibles y cachés de la sesión se limpian. Los demás usuarios mantienen la limpieza existente.
Los adaptadores de registros y cola mantienen su comportamiento anterior salvo
cuando la limpieza de sesión solicita explícitamente propagar errores.

Si falla el cierre local de Firebase, se conserva su operación para reintentarla
antes de admitir otro estado autorizado. Incluso si ese reintento resulta exitoso,
el evento autorizado previo al cierre se descarta: se requiere un ingreso posterior.
Los mensajes del canal se evalúan dentro de la transición, no antes de esperarla.

Excepción de seguridad: si no se puede leer la generación compartida, no existe
evidencia para autorizar un borrado global. En ese caso se intenta cerrar Firebase
y limpiar sessionStorage, se informa `session_cleanup_failed` y se conserva la
necesidad de reintentar en el documento. No se promete recuperación persistida si
el propio navegador impide escribir los metadatos de recuperación. Un fallo al
escribir la marca, con generación ya verificada, no impide intentar las demás
limpiezas.

Chrome con Web Locks coordina las pestañas del mismo origen. Sin esa API existe
serialización local, pero no se garantiza exclusión entre documentos. No se usan
timeouts para declarar una limpieza completada. Esta protección no cancela por sí
sola escrituras clínicas ya iniciadas fuera del flujo de autenticación.

### Permisos de lectura de la extensión por sesión HHR

Cada cambio de generación admitida, incluido el cierre de sesión, envía por el puente existente
`HHR_RAYEN_SESSION_CHANGED`. La extensión revoca en silencio los permisos de episodio de esa
pestaña en memoria y en `chrome.storage.session`; las capturas y consultas de egreso anteriores
no pueden reconcederlos al terminar. Una captura nueva puede autorizar episodios bajo la nueva
sesión. Se conservan el límite de cinco minutos, el aislamiento entre pestañas y la sesión
compartida de Eloísa. Requiere la extensión 0.48.63; no cambia la versión mínima de HHR.

## Objetivo

### DAU oficial con acceso nativo dentro del panel

La extensión 0.48.87 ofrece el login de Rayen Urgencias junto al botón del DAU cuando
no hay una sesión nativa utilizable. El formulario pertenece al origen de la extensión;
usuario, contraseña y código de verificación no atraviesan el puente de mensajes de HHR.
La contraseña se envía únicamente a `/api/usuario/login` en `api.saludenred.cl` y no se guarda.
Sólo el `ContextId` devuelto por ese login puede solicitar `/api/tokenAcceso/`; nunca se
sustituye por `firstToken`, `HSP` o `VHCC-TICKET`. No se ha identificado un canje SSO compatible.
El profesional se identifica con `Profile.StaffMember.IdStaffMember`; el `Id` genérico
del subobjeto puede ser cero y no sustituye esa identidad.

La verificación adicional y la selección de perfil respetan la respuesta nativa. Si Rayen
exige configurar MFA, el flujo se detiene sin posponerla. El ticket queda en
`chrome.storage.session`, con acceso reservado a contextos de la extensión y vencimiento
de una hora. Se vincula a la pestaña y autorización clínica actuales y se invalida al
cambiar de sesión, cerrar esa pestaña o perder la autorización clínica. El contexto pendiente
vence a los cinco minutos y se descarta al terminar o cancelar el ingreso.

Antes de descargar, las APIs nativas deben confirmar el RUN, la atención, la admisión y el
establecimiento seleccionados. Se vuelve a comprobar la autorización antes de entregar el PDF.
El login sólo habilita el reintento de esa solicitud visible: no programa descargas al cerrar
el panel ni autoriza escrituras clínicas. Los antecedentes HCC mantienen su flujo de Eloísa.
Si el perfil impide verificar la atención o su establecimiento, se descarta el ticket y se
ofrece «Iniciar sesión con otro perfil». El error de identidad se conserva al cancelar;
ningún PDF se entrega hasta que el nuevo acceso confirme todas las relaciones.

### Entrega de enfermería al relevar el equipo compartido

Decisión del responsable del 01-11-2026 (SAVE-01/03): sólo la entrega de enfermería
se recupera automáticamente al volver su propietario. Las demás tareas conservan
su retención actual; no se purgan, reasignan ni reintentan por este flujo.

`sync/nursingHandoffTasks.ts` reconoce las rutas explícitas de
`syncContract.changedPaths`: notas de enfermería de cama y cuna, novedades de día
y noche, checklist compartido/de día/de noche y las listas de responsables que
escribe `domain/handoff/management.ts`. `contexts: ['handoff']` también describe
entrega médica y no sirve para distinguirlas. Un envío antiguo que sólo declara
`*`, una cama completa o ninguna ruta no permite identificar con certeza una
edición de enfermería: queda retenido como antes, sin inferirla del texto guardado.

Antes del cierre manual se intenta `processSyncQueue` durante un máximo de diez
segundos, seleccionando sólo tareas propias con esas rutas. El botón permanece
en «Guardando…». Sin conexión, la decisión es inmediata. Si no hay confirmación,
se ofrecen Reintentar, Salir igual (queda guardado en este equipo) o Cancelar.
Salir igual conserva la entrega retenida en el equipo sin descargar copia JSON;
no elimina ni retira la tarea. Cancelar conserva sesión y trabajo. El cierre automático hace
el mismo intento y después continúa la limpieza existente, sin diálogo. Los
plazos de una hora de inactividad y doce de sesión individual no cambian.

Al ingresar A, sólo sus tareas `session_owner_logged_out` con rutas de enfermería
vuelven a pendientes; también las de enfermería que agotaron reintentos de red y
quedaron con la proyección liberada al salir. Conflictos y fallos de validación
siguen en revisión. La proyección antigua sigue liberada. El transporte parte
del censo remoto y aplica sólo esas rutas, con versión y revisión originales;
si cambiaron, o falta una base verificable, conserva un conflicto para la revisión
existente. Las comprobaciones de paciente/episodio siguen vigentes. Un ACK de la
entrega no confirma las otras rutas de una tarea mixta: éstas siguen retenidas
con su payload original. Se comprueban propietario, generación y actor real otra
vez antes de invocar Firebase, después de las cargas asíncronas.

Al ingresar B se muestra un único aviso discreto, sin desplazar el censo, con la
identidad de quien dejó una entrega retenida y sin su contenido. No se habilita
su envío bajo B. Las pruebas sintéticas están en `nursingHandoffSession.test.ts`,
`nursingHandoffRecoveryTransport.test.ts` y `useNursingHandoffLogout.test.tsx`.

### Acceso principal con selector Google (FedCM)

`VITE_GOOGLE_SIGN_IN_CLIENT_ID` muestra el único botón oficial GIS con
`use_fedcm_for_button`, sin One Tap automático ni selección automática. No se activa
automáticamente al montar la pantalla. El cliente OAuth debe pertenecer al proveedor Google de
Firebase y autorizar el origen JavaScript exacto, incluido el puerto local.

El ID token se entrega directamente a Firebase, sin guardarlo ni registrarlo.
Se reutilizan el bloqueo de ingreso, la transición de almacenamiento y la resolución
de roles. No se crean observadores adicionales ni se solicitan permisos de Drive.
Si falta configuración o falla la carga de GIS, se muestra en su lugar un único
botón de respaldo con el popup y recuperación existentes. Nunca se inicia ese popup
sin pulsar el botón. Al desmontar el selector se descartan callbacks antiguos. FedCM depende del
navegador y de Google; no garantiza evitar una ventana externa en todos los casos.

El cliente público está configurado en `netlify.toml`; cada dominio estable debe
estar autorizado en Google OAuth y Firebase. Los previews con hostname variable
requieren su propio origen autorizado para probar GIS; no se amplían permisos OAuth.
Rollback: quitar la variable del build y reconstruir para volver al único botón
de respaldo. La prueba en Chrome no demuestra compatibilidad con todos los navegadores
ni una mejora de velocidad.

Definir la fuente de verdad y el flujo real del acceso al sistema para que auth no dependa de leer código disperso.

Estado documental:

- este archivo es la referencia canónica para auth/login general;
- si otro documento o comentario contradice este modelo, este archivo prevalece;
- documentación generada o legacy no debe usarse como fuente primaria de permisos.

## 1. Fuente de verdad

Para el **login general** la fuente operativa de acceso es:

- Cuentas individuales: `hhr_account_access/{uid}` (estado, rol y versión), validado por el servidor.
- Google durante transición: `config/roles` en Firestore.
- Con `config/individualAccounts.enabled`: sólo cuentas individuales activas y los dos Google protegidos, identificados por UID verificado; el mapa legacy deja de conceder acceso.

No forman parte del login general:

- `allowedUsers`
- listas hardcodeadas legacy de roles
- lookups cloud legacy fuera del callable actual de resolución

## Datos profesionales propuestos para documentos

Después de un ingreso individual exitoso, el cliente puede proponer a Documentos el UID,
nombre de Firebase y RUT validado que el usuario ya ingresó. Este dato auxiliar no concede
acceso, no modifica claims y no contiene claves, tokens ni el correo interno de credenciales.
Se mantiene en memoria hasta que una herramienta lo consume desde una sesión admitida;
entonces se guarda por UID en `sessionStorage` con prefijo `hhr_`, sujeto a la limpieza habitual.
El cierre de sesión también descarta la propuesta pendiente en memoria. Un fallo del caché no
interrumpe la autenticación. Google y admin pueden completar un perfil editable propio; el
rol administrador no determina la profesión. El responsable revisa los datos antes de imprimir.

## 2. Regla principal

Un usuario puede iniciar sesión en el shell principal **solo si**:

1. autenticó con Firebase mediante Google o RUT y clave privada;
2. su estado de acceso vigente cumple la política anterior, incluida versión de sesión y proveedor;
3. una cuenta individual ya estableció su clave mediante activación privada y su sesión no supera doce horas.

Si no cumple eso:

- se hace `signOut`
- no se construye sesión de app usable
- no se monta navbar ni módulos
- el usuario vuelve al login con error visible

## 3. Flujo real del login general

```text
Google popup
  -> Firebase Auth user
  -> frontend pide rol efectivo
  -> callable checkUserRoleSantiago
  -> backend consulta config/roles
  -> rol válido / no autorizado
  -> entrar al shell / signOut + volver a login
```

Puntos clave:

- el cliente **no** lee `config/roles` directamente
- el rol efectivo se resuelve desde backend
- claims viejos no deben volver a autorizar por sí solos un acceso ya revocado
- si aparece un alias legacy de rol en `config/roles`, backend y Gestión de Roles lo recanonizan a `viewer`
- Gestión de Roles además intenta resincronizar el custom claim del usuario afectado cuando detecta esa recanonización

### Rol confirmado en el ingreso por RUT (decisión aprobada, 02-11-2026)

`signInWithRut` devuelve `uid`, `credentialEmail` y `role` para una cuenta activa.
Usa el token que ya verificó al comprobar la contraseña y el documento de acceso
ya leído: la misma función de autoridad que `resolveIndividualAccountRole` comprueba
estado, versión, proveedor, bloqueo de credenciales y plazo de sesión, sin otra lectura.
Una cuenta pendiente solo puede recibir el flujo de establecimiento de clave; una
cuenta retirada no recibe acceso ni rol.

El cliente espera el usuario Firebase y exige coincidencia de UID y correo con esa
respuesta antes de usar el rol. La respuesta queda ligada al intento vigente, tanto
si primero llega el observador como si primero termina el SDK. Ese ingreso comparte
la confirmación con el monitor mediante la ventana existente de diez segundos y
no llama `checkUserRoleSantiago`. Cancelar, cerrar o reemplazar la sesión invalida el intento.
El rol confirmado queda recordado para la misma cuenta según el contrato de F5.

Una respuesta antigua sin rol o sin identidad suficiente usa la consulta habitual.
Servidor nuevo con cliente antiguo y cliente nuevo con servidor antiguo mantienen
un camino válido: los campos añadidos son compatibles y la confirmación en el
siguiente F5 sigue consultando al servidor. Google conserva su flujo.

### Rol confirmado al recargar (decisión aprobada del responsable, 02-11-2026)

Con Firebase ya restaurado, F5 puede admitir el último rol confirmado por el servidor
para ese mismo UID y correo normalizado. `authRoleLookup.ts` lo recuerda en
`sessionStorage` (`hhr_confirmed_auth_role_v1`), con vencimiento limitado a las doce
horas desde `auth_time`. El caché histórico por correo y los claims usados como
fallback no crean esta confirmación. Sin registro válido, el arranque espera la
consulta habitual. La admisión sigue esperando la reconciliación del propietario
del almacenamiento antes de mostrar datos.

El observador confirma `checkUserRoleSantiago` en segundo plano. Un rol idéntico no cambia
la pantalla; uno distinto aplica los permisos mediante la admisión existente. Una
respuesta sin rol o denegación autoritativa retira la confirmación y activa el cierre automático existente
si el shell ya estaba admitido (o cierra Firebase durante el arranque), conservando la cola durable. Un fallo temporal conserva
el rol recordado sin renovar su vencimiento, y la consulta usa los reintentos
silenciosos `ROLE_LOOKUP_RETRY_DELAYS_MS` (SAVE-01). Resultados de una sesión anterior
se descartan. Cerrar sesión borra el registro, que nunca sobrevive a la limpieza
de sesión; UID y correo deben coincidir para impedir herencia entre personas.

Esto adelanta la presentación de un rol previamente confirmado, sin cambiar reglas,
Functions ni autorización del servidor. No acredita por sí solo un ahorro de tiempo
en producción; debe medirse tras publicar.

### Un solo ciclo de sesión por pestaña

La persistencia de Firebase Auth es **por pestaña para todos los accesos** (RUT, Google
personal e institucional), configurada al inicializar Auth con `browserSessionPersistence`
y respaldo `inMemoryPersistence`. Recargar la misma pestaña (`F5`) conserva la sesión y el
rol confirmado en `sessionStorage` sin pedir nuevo ingreso ni perder permisos; cerrar la
pestaña o abrir una nueva finaliza la sesión y solicita iniciar sesión nuevamente. El límite
de una hora sin actividad (`SESSION_TIMEOUT_MS`) sigue vigente.

El ciclo de sesión de React pertenece únicamente a `AuthProvider`. Los módulos,
incluidos los consumidores de Eloísa, leen `useAuth()` y no montan otro `useAuthState()`.
El bootstrap descarta resultados después de desmontar y limpia cualquier suscripción
que llegue tarde. El observador descarta resoluciones anteriores a otro evento o a
un cierre explícito, incluyendo sus efectos de cierre por falta de rol.
La instrumentación existente conserva el primer tiempo y cuenta las repeticiones;
esos contadores no representan necesariamente nuevas consultas de red.

### Inactividad compartida

La hora de inactividad se coordina por usuario y origen entre pestañas. Cada
pestaña conserva un temporizador, pero antes de cerrar relee la última actividad
compartida; al volver a primer plano comprueba el plazo sin convertir la visibilidad
en actividad. Ratón, teclado, toque y scroll actualizan la marca local, con publicación
limitada a intervalos de 15 segundos mientras la pestaña puede ejecutar temporizadores;
al ocultarse o salir publica la última marca pendiente, sin añadir actividad. Usa
almacenamiento local y el canal de auth existente. No se comparten datos clínicos.

Entrar en una pestaña autenticada conserva el plazo inicial previo. Re-renderizar
el mismo usuario no reinicia ese plazo. El cierre manual sigue propagándose a todas
las pestañas. Antes de confirmar un vencimiento automático hay una única espera de
un segundo para recibir mensajes pendientes y volver a comprobar la actividad. Esa
espera no garantiza entrega si el navegador sigue suspendiendo mensajes. Si ambos mecanismos no
están disponibles, queda el temporizador local, sin prometer coordinación entre pestañas.

#### Coste y verificación de PR #356 (6 septiembre 2026)

Owner: runtime de autenticación. Dos builds con el mismo entorno local y lockfile:
`main` 261747b9 produjo un shell de 611706 bytes; 991419ba produjo 612889 bytes
(+1183 bytes). El límite anterior, 610608, ya quedaba por debajo del baseline local.
El nuevo límite es 614400 bytes: ajuste total +3792, con enforcement `error` intacto.
La precarga medida del cambio fue 4727,5 KiB; su techo pasa de 4840192 a 4842240 bytes
(+2048). No se excluye el monitor del modo offline ni se añaden dependencias.

Se conserva el arranque síncrono del monitor: diferirlo sólo para mover bytes entre
chunks añadiría un intervalo sin observación y otro ciclo asíncrono que limpiar.
Este ajuste reconoce un coste de fiabilidad, no afirma una mejora de velocidad.
Riesgo: aumento acotado del payload inicial. Rollback: revertir el monitor, restaurar
la precarga a 4840192 y reducir el shell a 612352 bytes, que cubre el baseline medido.
Actualizar las expectativas del test de configuración y verificar ambos presupuestos;
no restaurar 610608 sin resolver primero el exceso preexistente de `main`.
No ampliar nuevamente sin una nueva medición y justificación.
Cierre: budgets, preview y pruebas de sesión verdes en el head final.

Chrome confirmó dos pestañas autenticadas, una marca de actividad compartida que
avanza tras teclado y recuperación de sesión al recargar y al cerrar/abrir una pestaña.
La hora de inactividad y sus carreras se prueban con reloj controlado, sin adelantar el reloj ni
forzar logout de una sesión clínica real.

## 3.1 Convergencia obligatoria con Netlify Functions

`LAB` y `MMRAD` no pueden usar una semántica distinta de rol respecto del shell.

Regla vigente:

- el shell resuelve rol por el callable `checkUserRoleSantiago`;
- las Netlify Functions sensibles también deben resolver el rol efectivo por ese mismo callable;
- los proxies de laboratorio en Santiago usan el `resolveRoleForEmail` de ese callable;
- el backend resuelve cuentas individuales por UID/estado/versión y Google según la política de transición;
- claims sincronizados son auxiliares, no la fuente primaria para `LAB/MMRAD`.

Esto evita el incidente clásico:

- usuario entra al shell;
- y una resolución de rol divergente rechaza el acceso a laboratorio o imágenes como `unauthorized`.

Documento específico:

- [Netlify Auth Role Convergence](./architecture/NETLIFY_AUTH_ROLE_CONVERGENCE.md)

## 4. Política de compatibilidad legacy

El alias legacy `viewer_census` fue retirado de Firestore Rules, Storage Rules, Firebase Functions, Netlify Functions y `roleService`. La autorización acepta únicamente roles canónicos (`admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `viewer`, `editor`).

No se admiten nuevos aliases de rol ni normalizaciones implícitas; el guardia estático `src/tests/security/legacyRoleAliasStatic.test.ts` bloquea cualquier reintroducción.

## 5. Shared Census

No existe una vía paralela de acceso por link para el censo.

No usa la misma regla de acceso que el login general y no debe mezclarse con este modelo.

## 6. Roles operativos actuales

| Rol                 | Puede usar login general | Alcance resumido                                      |
| ------------------- | ------------------------ | ----------------------------------------------------- |
| `admin`             | sí                       | acceso completo                                       |
| `nurse_hospital`    | sí                       | operación clínica/enfermería                          |
| `doctor_urgency`    | sí                       | lectura clínica, Excel de entrega médica y documentos |
| `doctor_specialist` | sí                       | censo abreviado, Excel de entrega médica y documentos |
| `viewer`            | sí                       | acceso limitado según policy vigente                  |
| `editor`            | sí                       | accesos técnicos/operativos según policy vigente      |

## 7. Perfil especialista

`doctor_specialist`:

- entra por el login normal con Google
- no tiene shell paralelo
- no usa modo/link especial separado
- depende de la misma resolución de rol que los demás usuarios internos

## 8. Qué hace Gestión de Roles

La sección web de Gestión de Roles:

- agrega o elimina correos en `config/roles`
- define el rol efectivo del login general

Efecto esperado:

- si un correo se agrega en `config/roles`, puede entrar
- si un correo se elimina de `config/roles`, deja de poder entrar

## 9. Qué revisar si un usuario “debería entrar” pero no entra

1. confirmar que el correo esté presente y bien escrito en `config/roles`
2. confirmar que el rol asignado sea válido
3. si el documento viene de una migración antigua, recargar Gestión de Roles para forzar recanonización del alias legacy y reintento de sync del claim
4. confirmar que frontend publicado incluya la resolución actual por `checkUserRoleSantiago`
5. confirmar que functions publicadas consulten `config/roles`
6. confirmar que `firestore.rules` publicadas no hayan cambiado el perímetro

## 10. Qué revisar si un usuario “removido” sigue entrando

1. verificar que el correo realmente ya no esté en `config/roles`
2. verificar que el callable `checkUserRoleSantiago` ya esté desplegado
3. verificar que el frontend publicado ya no dependa de fuentes legacy
4. hacer recarga dura y repetir login

## 11. Archivos clave

- [src/services/auth/authAccessResolution.ts](../src/services/auth/authAccessResolution.ts)
- [src/services/auth/authPolicy.ts](../src/services/auth/authPolicy.ts)
- [src/services/auth/authRoleLookup.ts](../src/services/auth/authRoleLookup.ts)
- [functions/lib/auth/authFunctionsFactory.js](../functions/lib/auth/authFunctionsFactory.js)
- [functions/lib/auth/authHelpersFactory.js](../functions/lib/auth/authHelpersFactory.js)
- [functions/lib/http/santiagoHttpBoundary.js](../functions/lib/http/santiagoHttpBoundary.js)
- [firestore.rules](../firestore.rules)
- [Firestore Rules Critical Access Matrix](architecture/FIRESTORE_RULES_CRITICAL_ACCESS_MATRIX.md)

## 12. Recovery administrativo

La recuperación administrativa ya no usa correos hardcodeados en rules, functions ni frontend.

La vía válida es:

1. restaurar el correo en `config/roles` con rol `admin`
2. volver a iniciar sesión o ejecutar `syncCurrentUserRoleClaim`
3. verificar que `checkUserRoleSantiago` y el claim sincronizado converjan al mismo rol

Reglas operativas:

- no agregar allowlists técnicas nuevas
- no otorgar acceso por frontend optimista
- no dejar funciones sensibles dependiendo de correos embebidos
- cualquier bypass temporal de permisos debe considerarse incidente y no patrón aceptado

## 13. Runbook de incidentes

Para soporte operativo rápido:

- [Runbook Auth Access Incidents](./RUNBOOK_AUTH_ACCESS_INCIDENTS.md)

## 14. Metadatos temporales del censo

Las actualizaciones directas de enfermería requieren que `date`, el ID
del documento y la fecha UTC de `dateTimestamp` coincidan. Un timestamp persistido no
se reemplaza; si falta o es null, sólo puede repararse con un entero coherente con
esa fecha y dentro de la ventana de edición del rol. El cliente conserva timestamps
válidos al normalizar, aunque difieran de la medianoche de la zona horaria del dispositivo.
Los timestamps nuevos o reparados se generan a medianoche en `Pacific/Easter` de la
fecha del documento (05:00Z en verano; 06:00Z en invierno), independientemente del
dispositivo. Conservan así el anclaje hospitalario de las ventanas rolling; la fecha
UTC sigue coincidiendo con el ID. No se migran timestamps persistidos válidos.
Metadatos existentes inconsistentes requieren reparación administrativa antes de editar;
no se debe corregirlos asignando la hora actual a un registro histórico.

La enfermería conserva el intervalo abierto desde 24 horas antes hasta 48 horas
después del timestamp. Es una duración absoluta y no se cambia a ventanas 08:00/09:00.
En un cambio de horario, 24 horas rolling no equivalen necesariamente a volver a la
misma hora local. Las Functions de escritura del censo escriben sin pasar por las reglas
y aplican el mismo intervalo a todo guardado y parche de enfermería, también de campos
clínicos como el diagnóstico (SAVE-04), desde la medianoche en `Pacific/Easter` de la fecha del
documento, nunca desde el `dateTimestamp` que envía el cliente o que quedó guardado
(`nurse-editing-window.emulator.test.ts`).

Los roles médicos (`doctor_urgency`, `doctor_specialist`) leen el día, también las
firmas y notas médicas de días pasados, pero no lo escriben: su firma y sus notas se
retiraron con la entrega médica antigua (noviembre de 2026).

Para un registro legacy inconsistente: confirmar ID y fecha del censo, conservar copia
previa, y reparar sólo esos metadatos mediante la ruta administrativa autorizada,
anclando al día correcto (nunca a la hora actual). Después, comprobar que la edición
ordinaria respeta la ventana y que un usuario no administrador no puede cambiar el
timestamp. Esta integración no ejecuta reparaciones ni acredita cuántos registros
legacy existen: no se consultó un inventario clínico real.

## Revocación explícita de acceso

Gestión de Roles conserva `unauthorized` en `config/roles` al retirar un acceso.
No se debe borrar esa entrada: las reglas mantienen compatibilidad con claims
legacy cuando no hay configuración. La marca explícita impide ese fallback en
Firestore y Storage, incluso con un token emitido antes de retirar el permiso.
Los usuarios revocados no aparecen en la lista de roles activos; asignarles un rol
explícitamente permite restablecer el acceso. No modifica ni borra datos clínicos.

Storage consulta el documento de roles de la base Firestore `(default)`. El despliegue
necesita la integración de permisos entre ambos servicios; validarla antes de publicar
las reglas en un entorno real. Un fallo de consulta no autoriza por el claim antiguo.
Las pruebas usan emuladores de ambos servicios y la misma identidad antes/después.
Esto no invalida archivos ya descargados ni enlaces de descarga con token de acceso.
Las bajas anteriores que borraron su configuración requieren revisión separada; no
se infiere quién fue revocado ni se retiran permisos históricos automáticamente.

## Cuentas individuales de enfermería

El RUT con DV es sólo el alias de ingreso. El padrón privado y su índice están
vedados a clientes; sólo el administrador consulta el RUT mediante el callable.
La identidad Firebase usa un UID estable y correo técnico opaco, sin RUT. Las
contraseñas personales las almacena y verifica Firebase Auth. El usuario visible es
el RUT completo sin puntos ni guion, con k minúscula (17752753k). Internamente se
conserva el RUT canónico con DV para no romper índices existentes.

La creación exige nombre, RUT válido y verificación individual. El importador
sólo prepara candidatos en memoria: un nombre parecido no identifica una persona,
un RUT duplicado bloquea la fila y ninguna importación activa usuarios en lote.
La referencia de origen y el administrador verificador quedan en el padrón privado.
Estas cuentas reciben únicamente el rol de enfermería; no pueden autoasignarse
roles ni convertirse en administradoras.

Las cuentas nuevas verificadas por el administrador empiezan pendientes, con Auth
inhabilitado. La clave inicial es el cuerpo numérico del RUT (17752753 en el ejemplo),
por decisión explícita de producto. Es predecible: conocer el RUT permite reclamar
una cuenta aún no activada; el cambio obligatorio no acredita por sí solo identidad.
El primer ingreso sólo entrega un permiso efímero de preparación, sin sesión ni
acceso clínico. El titular debe elegir una clave y registrar su correo de recuperación.
La clave personal requiere 6–128 caracteres (mínimo del proveedor), una mayúscula y
un número; no requiere símbolos. Nunca se guarda la clave inicial/personal en Firestore.
La clave inicial queda deshabilitada al canjear la preparación. No se restablecen
claves de cuentas activas ni se migran cuentas reales automáticamente.

Se conserva el código privado administrativo de un uso y una hora para recuperar
activaciones interrumpidas o cuentas sin correo. Emitirlo revoca la clave inicial.
El permiso de primer ingreso dura 10 minutos. Ambos están ligados a cuenta/versión;
Firestore conserva hashes y el navegador sólo estado en memoria. La activación
registrará el correo privado junto con la transición de credenciales.

«Olvidé mi contraseña» pide el RUT y envía un código de 8 cifras al correo registrado
por el titular, nunca a un correo enviado en esa solicitud. El código vence en 10
minutos, admite cinco intentos y se consume transaccionalmente una sola vez. Cada
cambio de clave invalida otros códigos por versión. Se aplican límites por cuenta/IP;
una cuenta suspendida, retirada o con operación incierta no se recupera por correo.
La respuesta pública no confirma existencia ni dirección de correo. Un envío fallido
invalida el desafío; la pantalla indica condicionalmente el envío, sin afirmar entrega.
El correo no incluye RUT ni información clínica. El proveedor de correo es Gmail
institucional, con secretos sólo en la función de solicitud.

Cambio de clave exige la clave actual; recuperación exige el código recibido o una
nueva activación administrada para cuentas antiguas sin correo.
Ambas incrementan la versión de autorización. Functions, Firestore
y Storage comprueban estado activo, versión, proveedor password y antigüedad de
sesión, sin confiar en claims antiguos. Un lock de credenciales mantiene cerrado
el acceso durante escrituras Auth inciertas. Una recuperación administrativa
puede cerrar una operación interrumpida después de cinco minutos, más que los
60 segundos máximos del callable; conserva la identidad original y nunca activa
por el mero estado enviado por el cliente.

La sesión usa persistencia de navegador por pestaña y el control de inactividad
existente. Un monitor consulta la autorización y cierra la UI conectada al detectar
revocación; las reglas aplican la revocación en cada operación, independientemente
de ese monitor. Las tareas offline legítimas permanecen asociadas a su UID, sin
reintento automático ni transferencia de autor al siguiente usuario.

Al montar el monitor se comparte la consulta de rol del bootstrap si sigue en curso
o terminó dentro de la ventana existente de 10 segundos; si no existe o venció,
se consulta al servidor. No se usa para esto el caché persistente de roles.
Cada comprobación periódica de 60 segundos invalida esa reutilización y consulta
de nuevo, aunque otro consumidor haya actualizado el rol recientemente. El límite
absoluto de 12 horas se comprueba antes de reutilizar cualquier resultado.

### Plantillas personales de enfermería de la extensión (decisión del responsable, 28-11-2026)

La extensión de Eloísa guarda las plantillas de texto de cada enfermero en
`nurse_templates/{uid}/items/{id}` (`rules/firestore/45-nurse-templates.rules`). Es la
**única excepción** al plazo de doce horas de la sesión individual: el responsable decidió
que el enfermero ingrese con su RUT y clave HHR una sola vez por equipo, y no en cada turno.

- La sesión la abre la extensión con el mismo camino que HHR (`signInWithRut`, luego
  `signInWithEmailAndPassword`) y conserva el token de renovación de Firebase en el
  almacenamiento de la extensión, vinculado al usuario de Eloísa de ese equipo. La clave
  no se guarda.
- Las reglas exigen lo mismo que `hasCurrentManagedSession()` (cuenta `active`, sin operación
  de credenciales en curso, `hhrAccountVersion` vigente y proveedor `password`), salvo el
  límite de `auth_time`. Cambiar la clave, suspender o retirar la cuenta corta el acceso.
- Sólo el propio UID `hhrn_` lee y escribe sus plantillas; ni otra cuenta ni un administrador
  las ven. Cada plantilla tiene sólo `title` (≤ 80), `body` (≤ 4000), `createdAt` y `updatedAt`.
- No contienen datos de pacientes por diseño: lo que cambia por paciente se escribe como campo
  (`{PA}`, `{fecha}`) y la ficha lo rellena al insertarla.
- Todo lo demás (shell, datos clínicos, `userSettings`) conserva las doce horas.

Rollback: borrar el fragmento y su entrada en `scripts/rulesSourceSupport.mjs` y en
`scripts/config/firestore-rules-governance.json`; la colección queda sin acceso por la regla final.

## Transición y recuperación administrativa

El panel mantiene Google y permite crear, activar, suspender, retirar, recuperar y
revocar sesiones individuales. Muestra auditoría acotada de operaciones, nunca claves
ni códigos usados. La retirada global de accesos legacy es una acción explícita
posterior al piloto: verifica que los UID de `daniel.opazo@hospitalhangaroa.cl` y
`hospitalizados@hospitalhangaroa.cl` tengan Google verificado y estén habilitados.
Sólo Daniel puede efectuar esa transición; no se borran identidades Firebase ni
se reescriben censos, firmas, turnos, movimientos o autorías históricas. La cuenta
institucional compartida conserva su propio UID; el enfermero seleccionado en
un turno no se transforma en autor de su sesión.

Desplegar primero Functions y reglas Firestore/Storage compatibles, comprobar el
piloto sintético en el entorno de pruebas y después habilitar el nuevo cliente y
las personas verificadas. Un merge no prueba ese despliegue ni la vigencia laboral
del padrón. No activar masivamente candidatos ni borrar cuentas de aplicaciones
que comparten el proyecto. El control de MFA de Google se mantiene en el proveedor;
no se declara MFA verificado ni se sustituye por una marca local.

Comprobación específica: `npm run test:accounts:emulator:ci` usa únicamente proyecto
demo y loopback, valida activación/cambio/revocación contra Auth real emulado,
Firestore y Storage, los dos Google y la inmutabilidad de un documento histórico
sintético. CI ejecuta ese contrato además de los gates de reglas y runtime.

Las identidades de contraseña sin perfil individual administrado quedan denegadas incluso antes del corte de accesos legados. No heredan roles por coincidencia de correo ni reciben claims del trigger de alta; así habilitar el proveedor de contraseña no abre los roles antiguos al autorregistro. Google conserva su flujo existente.

Las pantallas de activación, cambio de clave y administración se cargan al abrirse, con su adaptador callable; requieren Firebase online y no forman parte de la precarga offline. El monitor de vencimiento y la conservación de pendientes siguen precargados. Copiar una activación usa el adaptador privado: no conserva el código en capturas E2E ni en Web Storage, incluido localhost.

### Carga y disponibilidad sin conexión

La administración de usuarios y permisos se carga al abrir su panel y necesita conexión para leer la autoridad vigente y modificar cuentas. Su chunk no pertenece al precache clínico. El menú de usuario permanece en precache y se carga al abrirlo. La apertura espera al contenido completo: el primer panel visible contiene identidad, estado y acciones, sin un cuadro provisional de cierre de sesión. Un fallo de carga o render conserva el cierre de sesión de emergencia. El cambio de clave y el editor de avatar siguen cargándose al solicitarlos. El monitor de sesiones individuales, la preservación de la cola y la semilla clínica continúan disponibles sin conexión. Los límites de tamaño permanecen sin cambios.

### Administración de cuentas por RUT (PR 919)

Nombre y rol se editan desde Usuarios del equipo usando la matriz asignable vigente.
Cada modificación incrementa la versión de acceso y renueva los claims bajo el
bloqueo de credenciales; una sesión anterior no retiene permisos del rol previo.
Resetear vuelve al primer ingreso obligatorio. Deshabilitar conserva la contraseña;
Eliminar borra Auth y mantiene una identidad retirada para autorías. La consulta
administrativa devuelve el correo de recuperación exclusivamente a administradores
con autenticación reciente. No se modifica la autoridad clínica ni CUDYR.

### Presentación de acceso por RUT · 21-10-2026

El recorrido principal es usuario (RUT con dígito verificador), contraseña e Ingresar;
Enter envía el formulario existente. Recuperación permanece visible. El código de
activación está dentro de la ayuda de primer ingreso. Desde el 22 de octubre,
Ayuda de acceso ofrece «Recargar aplicación»: confirma una recarga normal, sin
borrar IndexedDB, Web Storage, cachés, sesiones ni cambios pendientes de envío.
La confirmación advierte que se perderá lo escrito en el formulario.
Google conserva una acción
secundaria pequeña. No hay selector previo de método ni transición automática
a Google al fallar RUT.

El arranque y la página lista comparten presentación; los controles de arranque
son inertes hasta montar el formulario funcional. No se cambia persistencia de
sesión, autorización, políticas de contraseña ni endpoints. Una sesión restaurada
sigue usando el chrome del módulo correspondiente y no debe pasar por el login.

El panel compacto conserva esa geometría al recargar: formulario de hasta 21rem,
panel lateral de hasta 25rem y pie de soporte visible en los tamaños comprobados
desde 320×568. La marca indica «Servicio de Hospitalizados»; Google es un icono
circular con nombre accesible. Los campos, la imagen seleccionada y las acciones
comparten espacio entre el estado provisional y el listo, sin textos decorativos
introductorios ni una segunda fila provisional de ayuda.

La carga prioriza el formulario RUT dentro de la pantalla de acceso, sin un
segundo import lazy entre ver la página y poder escribir. La ayuda del login no
invoca el módulo de mantenimiento local; la recuperación de bootstrap conserva
su propio recorrido. Esto no demuestra por sí solo ahorro global de descarga.
Durante la confirmación de recarga los accesos permanecen bloqueados, incluido
Enter en el formulario RUT; cancelar conserva lo escrito y los errores visibles.
Al enviar el formulario RUT se mantiene su geometría y aparece un panel de estado
con indicador animado y texto de validación. Los controles permanecen bloqueados
durante la solicitud; un fallo retira el estado de carga y permite reintentar con
las entradas conservadas. El lector de pantalla recibe el estado fuera del formulario
ocupado y el indicador respeta movimiento reducido. Esto usa el estado de envío existente.
Si no puede iniciarse la navegación, el formulario se desbloquea con un mensaje
recuperable. La precarga común
de Firebase Auth/Functions se conserva: es útil también para RUT. No se difieren
las comprobaciones de permisos ni se sustituyen los métodos Google existentes.

### Cierre de sesión con canal entre pestañas no disponible · 22-10-2026

El aviso de cierre a otras pestañas es de mejor esfuerzo. Si BroadcastChannel
rechaza el envío, el cierre de Firebase y la limpieza de la identidad local siguen
ejecutándose; una recarga no debe recuperar esa sesión. Los pendientes clínicos
se conservan con su propietario. Se retira el mensaje SYNC_COMPLETED, que no tenía
consumidores, sin cambiar la sincronización de datos ni sus colas.

### Ruta regional de ingreso por RUT · 22-10-2026

Sólo la operación `signInWithRut` selecciona región. Cuando
`VITE_ACCOUNT_FUNCTIONS_REGION` no está definida o está vacía, el cliente usa
Santiago (`southamerica-west1`) únicamente si `VITE_FIREBASE_PROJECT_ID` es
exactamente `hhr-pruebas`. Los demás proyectos conservan US (`us-central1`).
Un valor explícito `us-central1`, `southamerica-east1` o `southamerica-west1`
selecciona esa ruta; cualquier otro valor vuelve a US. No se aceptan regiones
arbitrarias ni URLs como configuración de acceso.

US y São Paulo conservan el nombre `signInWithRut` de Gen1. Santiago usa
`signInWithRutSantiago`: un adaptador HTTP Gen2 que envuelve el callable Gen1 ya
construido. Conserva su envelope, validación de entrada, contexto, CORS y errores;
no introduce otro verificador de credenciales. La cuenta de servicio se declara
como `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`, conservando la
identidad de ejecución de Gen1 en vez de heredar la cuenta por defecto de Gen2.
Santiago mantiene 256 MiB, CPU equivalente Gen1 (`gcf_gen1`), concurrencia 1,
mínimo 0, máximo 10 instancias y 60 segundos de timeout.

Si la ruta regional no entrega una respuesta utilizable, el cliente repite el
ingreso una sola vez en el callable US `signInWithRut`. Eso ocurre con
`functions/internal`, `functions/unavailable` o `functions/deadline-exceeded`:
red caída, error de plataforma sin CORS, timeout o fallo inesperado. Cada
repetición registra el evento operacional `auth`/`rut_sign_in_region_fallback`
con la región y el código, sin RUT ni contraseña, para que una caída regional no
quede oculta. La lista de privacidad de la telemetría deja salir esa operación,
la región y el código; el evento es `degraded`, así que queda en el registro de
la función `operational-telemetry` de Netlify y en Observabilidad del navegador,
sin correo de alerta. Repetir el ingreso es seguro porque no cambia
credenciales: a lo sumo consume otro intento del límite por cuenta/IP o deja sin
usar una invitación inicial que vence en 10 minutos. Los rechazos de
credenciales, de límite de intentos o de entrada se devuelven sin repetir. El
respaldo se agregó tras la caída del 22-10-2026, cuando Santiago dejó de iniciar
instancias. Activación, recuperación, cambio de clave y administración conservan
sus endpoints y nunca se repiten en otra región. Tampoco cambian roles, sesión,
reglas de acceso ni CUDYR. Para usar sólo US en `hhr-pruebas`, configurar
explícitamente `VITE_ACCOUNT_FUNCTIONS_REGION=us-central1`; quitar la variable
restablece el valor predeterminado Santiago. Comprobar el endpoint desplegado
antes de publicar el cliente, sin inferir disponibilidad a partir del merge.

La elección se apoya en cinco pares intercalados de ingresos reales del 22 de
octubre de 2026: mediana remota de 1.917,1 ms en São Paulo frente a 959,7 ms en
Santiago, y hasta autenticación de 2.613,9 frente a 1.517,5 ms. Los diez ingresos
terminaron con el censo visible y se comprobó sesión/censo después de recargar.
Se conservaron los accesos lentos: el primero observado en Santiago tardó
8.949 ms. La muestra es de un Mac/red con carga variable, compara región y
generación a la vez y no acredita arranque frío, p95 ni una mejora numérica de
pintura del censo. Los picos iniciales siguen pendientes.

### Lecturas del acceso por RUT · 22-10-2026

El transporte agrupa los contadores de IP y cuenta y, para el ingreso, el índice
privado RUT en un `getAll` de la misma transacción. Conserva 100 intentos por IP
y 10 por cuenta en ventanas de cinco minutos. Un rechazo de cuenta consume el
intento de IP; un rechazo de IP no consume el de cuenta. El índice sólo se devuelve
cuando termina el commit, tomando el snapshot del intento definitivo si hubo
reintentos. Un fallo de lectura o commit impide continuar con la autenticación.
Activación, recuperación y cambio de clave conservan sus claves de limitación.

Una clave que no tiene el formato numérico de la inicial evita consultar la
preparación de primer ingreso. Esto no autoriza por formato: Firebase Auth debe
verificar la clave y el token con comprobación de revocación; después se lee el
estado vigente de acceso y se rechazan cuentas inactivas o con operación de
credenciales pendiente. No se añade una caché de permisos. La preparación con
clave inicial mantiene su revalidación transaccional de estado, versión y lock.

En el cliente, la limpieza de resultados recientes de rol ocurre dentro de la
transición serializada, después de comprobar formulario, usuario y generación de
sesión. Una respuesta cancelada o desplazada por otra sesión no invalida el estado
del nuevo propietario. Esta reducción de viajes y lecturas no demuestra la
eliminación de esperas del proveedor, de red ni de arranques en frío de Functions.
