# Runbook Auth Access Incidents

## Objetivo

### Limpieza de sesión pendiente

`session_cleanup_failed` indica que no se confirmó la limpieza completa. Comprobar
si el navegador permite Web Storage/IndexedDB y si hay otra pestaña completando
el cierre. No borrar manualmente todos los almacenes para resolver una espera:
podrían pertenecer a una sesión posterior. Restaurar el acceso al almacenamiento
y reintentar el ingreso; la admisión vuelve a comprobar la limpieza pendiente.
`auth/session-storage-cleanup-failed` mantiene el censo sin usuario autorizado
hasta que esa preparación se complete. No es una revocación de permisos.

Resolver rápido incidentes donde un usuario:

- debería poder entrar y no puede;
- fue removido y todavía entra;
- ve diferencias entre `localhost` y Netlify;
- entra al login pero no materializa shell.

## Fuente canónica

Antes de depurar, tomar como fuente de verdad:

- Modelo de roles y acceso: `src/shared/access/roleAccessMatrix.ts`, `src/shared/access/operationalAccessPolicy.ts` y `firestore.rules`

No usar como referencia primaria:

- documentación generada antigua;
- comentarios legacy sobre `whitelist`;
- claims históricos como evidencia suficiente de acceso.

## Recovery administrativo

No existe ya una allowlist hardcoded de bootstrap admin.

Si se perdió acceso administrativo, la recuperación válida es:

- restaurar el correo correcto en `config/roles` con rol `admin`
- forzar re-login o `syncCurrentUserRoleClaimSantiago`
- verificar que `checkUserRoleSantiago` y el claim resuelto converjan

## Caso 1: el correo está en Gestión de Roles pero no puede entrar

1. revisar `config/roles` y confirmar:
   - email exacto;
   - sin espacios;
   - rol válido.
2. validar que el frontend publicado use el flujo actual:
   - popup Google;
   - callable `checkUserRoleSantiago`;
   - rechazo con `signOut` si no hay rol.
3. validar que las Functions publicadas correspondan al mismo modelo:
   - `checkUserRoleSantiago` debe consultar `config/roles`;
   - no debe depender de listas legacy para login general.
4. si el correo viene de una migración antigua:
   - abrir Gestión de Roles;
   - usar `Actualizar Lista` para forzar recanonización de aliases legacy;
   - confirmar si aparece un aviso de normalización/sync.
5. revisar consola/red:
   - error en callable `checkUserRoleSantiago`;
   - CSP bloqueando Cloud Functions;
   - build viejo en Netlify.
   - `/.netlify/functions/firebase-config` respondiendo `500` o con campos faltantes (`apiKey`, `projectId`, `appId`).
6. si en localhost funciona y en Netlify no:
   - redeploy frontend;
   - redeploy functions si cambió backend auth;
   - recarga dura una vez.

Chequeo operativo adicional:

- revisar `authRuntimeSnapshot` si el shell no aparece:
  - `budgetProfile`
  - `pendingAgeMs`
  - `runtimeState`
- si `runtimeState = recoverable`, priorizar redirect/popup pendiente antes de asumir fallo duro.
- si `runtimeState = unauthorized`, revisar rol/configuracion antes de depurar bootstrap.

## Caso 2: el correo fue removido pero todavía entra

1. confirmar que el correo ya no exista en `config/roles`;
2. confirmar que el callable publicado ya resuelva `null` o `unauthorized`;
3. confirmar que el frontend publicado ya haga `signOut` en usuarios sin rol;
4. abrir Gestión de Roles y usar `Actualizar Lista` para forzar recanonización/sync si hubo aliases legacy recientes;
5. cerrar sesión y volver a entrar;
6. si persiste, revisar si la sesión actual está rehidratando desde un build viejo.
7. confirmar que el logout manual limpió también estado sensible local:
   - ownership de la cola de sync;
   - cache clínica de sesión;
   - marcas de sesión reciente.

## Caso 3: el usuario entra a Google pero vuelve al login con “Acceso no autorizado”

1. confirmar que el correo autenticado sea exactamente el esperado;
2. revisar si el rol está asignado en `config/roles`;
3. revisar si el rol pertenece al login general:
   - `admin`
   - `nurse_hospital`
   - `doctor_urgency`
   - `doctor_specialist`
   - `viewer`
   - `editor`

## Caso 4: localhost funciona y Netlify no

1. comparar build/local vs deploy actual;
2. revisar `netlify.toml` si hay síntomas de CSP o popup Google;
3. verificar que Netlify esté sirviendo un frontend con el flujo nuevo;
4. verificar que `/.netlify/functions/firebase-config` responda `200` con `apiKey`, `projectId` y `appId`;
5. si la consola muestra `SW-Kill` o hay registro histórico de `/sw.js`, confirmar que el cliente recargó una vez para retirar el Service Worker legacy.
6. si incógnito funciona pero una sesión vieja tarda en autenticarse, revisar telemetría y consola para confirmar que el bootstrap alcanzó:
   - `redirect_resolution`
   - `current_session_resolution`
     antes de depender del observer continuo de auth.
7. revisar si `VersionContext` marcó:
   - `new_build_available`
   - `runtime_contract_mismatch`
   - `schema_ahead_of_client`
     Si hay mismatch real, no insistir con la sesión vieja: la acción correcta es actualización/recarga segura.

## Caso 4.1: el usuario entra al shell, pero `LAB` o `MMRAD` devuelven `Access denied for role 'unauthorized'`

Este caso ya no debe tratarse como problema genérico de `config/roles` hasta verificar convergencia.

Orden correcto de revisión:

1. confirmar que el correo esté presente en `config/roles`
2. confirmar que el shell efectivamente entró con ese mismo correo
3. confirmar que el proxy en Santiago (`southamerica-west1`) esté usando el borde canónico:
   - `functions/lib/http/santiagoHttpBoundary.js`
   - resolución unificada de rol (`resolveRoleForEmail`, compartida con `checkUserRoleSantiago`)
4. no asumir que un `403 unauthorized` implica ausencia del correo en `config/roles`
5. si un proxy volvió a leer Firestore o claims por una vía paralela, tratarlo como regresión de arquitectura y no como incidente operativo menor

Señal de regresión típica:

- shell entra;
- `config/roles` está correcto;
- `LAB/MMRAD` responden `unauthorized`;
- y el endpoint HTTP dejó de usar `santiagoHttpBoundary.js` / `resolveRoleForEmail`.

## Caso 5: tras `F5` no vuelve a la misma vista funcional

1. validar que la URL conserve al menos:
   - `module`
   - `date`
2. si falta `module`, revisar shell/navigation state.
3. si falta `date`, revisar `useDateNavigation`.
4. si la sesión ya no es válida, el comportamiento esperado es volver a login, no restaurar shell.
5. si la app quedó bloqueada por mismatch de runtime/schema, tratarlo como incidente de versión, no de navegación.

## Caso 6: acceso por RUT y ruta regional (`signInWithRutSantiago`)

- **Ingreso aceptado seguido de cierre inmediato:** el monitor de sesión admite todos los roles administrables; si lecturas básicas devuelven `permission-denied`, comparar el ruleset desplegado en `hhr-pruebas` contra el SHA validado antes de repetir pruebas con cuenta sintética.
- El acceso por RUT usa `signInWithRutSantiago` en `southamerica-west1`. El cliente no reenvía la contraseña a otra región ante un fallo. Ver [pruebas del enrutamiento](../src/tests/services/auth/nursingAccountRegion.test.ts).
- **Login Google redirect/popup:** marcas `hhr_auth_bootstrap_pending_v1` (timeout 45 s) y `hhr_google_login_lock_v1` evitan rebotes; si falla `BroadcastChannel` al salir, `signOut` y limpieza de sesión continúan en best-effort conservando la cola local.

### Administración de usuarios por RUT

En **Configuración → Usuarios y permisos** o `/role-management`, el administrador puede consultar el padrón mientras su sesión sea válida. Después de 15 minutos debe confirmar su identidad para guardar cambios. La confirmación no repite operaciones. Si falla la lectura, usa **Reintentar** antes de volver a crear una cuenta.

- **Nuevo usuario** requiere un RUT válido y la verificación de identidad. Busca primero por nombre o RUT, con o sin puntos y guion.
- En **Pendientes** aparecen también las cuentas antiguas. El funcionario escribe su RUT completo como usuario y el RUT sin dígito verificador como contraseña. Esto solo inicia una solicitud. Los códigos aleatorios de contraseña inicial dejan de funcionar.
- Pulsa **Actualizar** y verifica la identidad en persona. Compara los ocho caracteres en ambas pantallas y pulsa **Aprobar** solo si coinciden. La solicitud vence a los diez minutos. Si ha vencido o fue reemplazada, pide al funcionario que vuelva al ingreso y repita el proceso.
- El funcionario establece su clave personal y su correo de recuperación. **Restablecer acceso** revoca las sesiones, invalida la contraseña anterior y exige una nueva aprobación.
- **Modificar** conserva el RUT y cambia nombre o rol. Si había una solicitud pendiente, se cancela. Otro administrador debe modificar tu propia cuenta.
- **Deshabilitar** suspende el acceso temporalmente. **Habilitar** conserva la clave personal o devuelve al primer ingreso si seguía pendiente.
- **Eliminar** retira el acceso de forma permanente y conserva el RUT reservado, las autorías y la auditoría. Consulta **Eliminados** para verificarlo.

La sección de Google se carga al abrirla. La administración del padrón por RUT no requiere finalizar la transición de accesos.

### Comprobar el origen antes de pedir un ingreso

Confirmar que el proyecto es `hhr-pruebas`. Comparar el origen exacto de la ventana de medición con el publicado. Ajustar el puerto local si corresponde. Esta consulta no lleva credenciales y puede iniciar una instancia de la función.

```bash
for origin in http://localhost:4497 https://hhr-hospitalizados.app; do
  echo "$origin"
  curl -sS --max-time 15 -D - -o /dev/null -X OPTIONS \
    -H "Origin: $origin" -H 'Access-Control-Request-Method: POST' \
    -H 'Access-Control-Request-Headers: content-type,x-firebase-appcheck' \
    https://southamerica-west1-hhr-pruebas.cloudfunctions.net/signInWithRutSantiago
done
```

Si llega un 204 sin `Access-Control-Allow-Origin` para el origen solicitado, el navegador bloquea el envío. Comprobar en la pestaña Red si hubo un POST antes de interpretar el error como un rechazo de la cuenta. Si solo se admite el sitio publicado, usarlo para medir la versión desplegada. Para probar cambios locales, usar los emuladores con datos sintéticos. Mantener las restricciones de origen y las comprobaciones de acceso.

### Medir la apertura sin modificar datos

- Anotar la versión de la aplicación y distinguir el arranque de la instancia al abrir la página de su estado al pulsar Ingresar. Una comprobación previa o un intento anterior puede haberla preparado.
- Usar una sesión de navegador desechable con datos ficticios. Activar `hhr_perf_audit` con valor `1` en el almacenamiento local antes de cargar la aplicación. Tomar como inicio el envío del formulario de RUT. En una recarga, medir desde la navegación y presentar los tiempos por separado.
- En `window.__HHR_CENSUS_PERF__`, registrar `auth:ready` y los hitos de la visita correspondiente. Distinguir `local_record_available`, `remote_confirmed` y `table_paint_opportunity`. Medir aparte cuándo el control de edición de diagnóstico está habilitado, visible y libre de superposiciones. No guardar cambios. Si falta un hito, dejarlo sin dato.
- Conservar solo tiempos y estados técnicos. Cerrar el perfil desechable al terminar.

## Señales esperadas del sistema sano

- usuario autorizado:
  - entra;
  - materializa shell;
  - recibe el rol correcto.
- usuario no autorizado:
  - no entra;
  - no ve navbar;
  - vuelve al login con error visible.
- usuario removido:
  - no rehidrata shell al recargar.

## Variables operativas de borde (Cloud Functions Gen 2 Santiago)

Las funciones HTTP (`functions/lib/http/santiagoHttpBoundary.js`) y callables
(`functions/lib/runtime/santiagoCallable.js`) comparten estos controles explícitos:

- `HHR_ENFORCE_APP_CHECK`: apagado por defecto (`false`) para no bloquear turnos
  detrás de proxies hospitalarios mientras se verifica cobertura de tokens en
  Firebase Console → App Check. Solo activar (`true`) en los callables tras confirmar
  tráfico legítimo con token válido.
- `HHR_ALLOW_PREVIEW_FUNCTION_ORIGINS`: apagado por defecto (`false`). Los orígenes
  `deploy-preview-*--testinghhr.netlify.app` y `deploy-preview-*--hhr-entorno-prueba.netlify.app`
  solo reciben CORS si se habilita explícitamente en un entorno sin datos reales.
- `HHR_ALLOW_LOCAL_FUNCTION_ORIGINS`: apagado por defecto (`false`) fuera del emulador
  (`FUNCTIONS_EMULATOR=true`). Solo activar para depuración local controlada.

## Archivos clave

- [src/services/auth/authPolicy.ts](../src/services/auth/authPolicy.ts)
- [src/services/auth/authAccessResolution.ts](../src/services/auth/authAccessResolution.ts)
- [src/services/auth/authSession.ts](../src/services/auth/authSession.ts)
- [src/services/auth/authRoleLookup.ts](../src/services/auth/authRoleLookup.ts)
- [functions/lib/auth/authFunctionsFactory.js](../functions/lib/auth/authFunctionsFactory.js)
- [functions/lib/auth/authHelpersFactory.js](../functions/lib/auth/authHelpersFactory.js)
- [functions/lib/http/santiagoHttpBoundary.js](../functions/lib/http/santiagoHttpBoundary.js)
- Matriz canónica de roles y permisos: [src/shared/access/roleAccessMatrix.ts](../src/shared/access/roleAccessMatrix.ts)
