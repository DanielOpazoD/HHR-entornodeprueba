# Serverless Sensitive Contracts

## Cloud Functions HTTP Gen 2 en Santiago (`southamerica-west1`)

| Endpoint                         | Método                   | Auth                                       | Roles                                                                                                                                                           | Secretos GCP Secret Manager                                     | Errores esperables                                                          |
| -------------------------------- | ------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `clinicalAiSantiago`             | `GET`, `POST`, `OPTIONS` | Bearer Firebase                            | `/admin-status`, `/admin-test`: `admin`; `/cie10-search`: login general; `/clinical-document-import`, `/clinical-attachment-name`: roles de documentos clínicos | `GEMINI_API_KEY`                                                | `400`, `401`, `403`, `405`, `429`, `500`, `502`                             |
| `sendFugaNotificationSantiago`   | `POST`, `OPTIONS`        | Bearer Firebase                            | `admin`, `nurse_hospital` (`testMode`: solo `admin`)                                                                                                            | `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | `400`, `401`, `403`, `405`, `429`, `500`                                    |
| `sendCensusEmailSantiago`        | `POST`, `OPTIONS`        | Bearer Firebase                            | `admin`, `nurse_hospital`                                                                                                                                       | `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | `400`, `401`, `403`, `405`, `429`, `500`                                    |
| `prescriptionImageProxySantiago` | `POST`, `OPTIONS`        | Bearer Firebase + Admin SDK Storage        | `admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `editor`, `viewer` (`PRESCRIPTION_STORAGE_READ_ROLES`)                                        | Ninguno                                                         | `400`, `401`, `403`, `404`, `405`, `413`, `415`, `429`, `502`, `503`, `504` |
| `syslabProxySantiago`            | `GET`, `POST`, `OPTIONS` | Bearer Firebase                            | `admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `editor`, `viewer`                                                                            | `SYSLAB_PROXY_URL`, `SYSLAB_API_TOKEN`                          | `400`, `401`, `403`, `405`, `429`, `502`, `503`, `504`                      |
| `exalabProxySantiago`            | `GET`, `POST`, `OPTIONS` | Bearer Firebase o capacidad para `connect` | Los mismos seis roles de Syslab para las acciones autenticadas                                                                                                  | `SYSLAB_PROXY_URL`, `SYSLAB_API_TOKEN`                          | `400`, `401`, `403`, `409`, `429`, `502`, `503`, `504`                      |
| `mmradSearchSantiago`            | `GET`, `OPTIONS`         | Bearer Firebase                            | `admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `editor`, `viewer`                                                                            | `MMRAD_USERNAME`, `MMRAD_PASSWORD`                              | `400`, `401`, `403`, `405`, `429`, `500`, `502`                             |
| `mmradDicomSantiago`             | `POST`, `OPTIONS`        | Bearer Firebase + capacidad firmada        | `admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `editor`, `viewer`                                                                            | `MMRAD_USERNAME`, `MMRAD_PASSWORD`                              | `400`, `401`, `403`, `405`, `413`, `422`, `429`, `502`, `503`               |

Los proxies de laboratorio usan Node 22 y el Admin SDK de Firebase. El despliegue inicial en
`hhr-pruebas` requiere un Owner para configurar la invocación pública de Cloud Run y dar acceso
a los dos secretos al servicio de ejecución. La cuenta de GitHub Actions tiene `roles/secretmanager.viewer`
a nivel de cada secreto para los metadatos de despliegue. `roles/secretmanager.secretAccessor` corresponde
a la cuenta de ejecución de la función.

El frontend usa `POST` JSON para los RUT, enlaces de informes e identificadores de trabajo.
El único parámetro de sus URLs es `action`. Las respuestas incluyen `Cache-Control: no-store` y
`Referrer-Policy: no-referrer`. Los cuerpos se limitan a 64 KiB y las respuestas del puente a
4 MiB. El límite por operador e instancia es de 20 solicitudes por minuto, con una cuota
independiente de 60 para el sondeo de trabajos de Syslab y el estado de Exalab. La conexión de
Exalab limita por IP y valida la capacidad de un solo uso en el puente. El preflight devuelve
`204` con CORS para los orígenes HHR admitidos y para `chrome-extension://` en `connect`.
Una regla de Netlify conserva el emparejamiento en las extensiones Eloísa ya instaladas.

## Reglas de contrato

`mmradDicomSantiago` (Firebase HTTP Gen2, `southamerica-west1`; `POST`, `OPTIONS`) unifica
metadatos de estudio (`action: "metadata"`, Universitas y WADO institucional) y descarga
directa de originales DICOM de hasta 30 MB (`action: "instance"`, sin paso intermedio por
Netlify). Exige Bearer Firebase verificado con el Admin SDK, los mismos roles que
`mmradSearchSantiago` con la lógica de `checkUserRoleSantiago`, un origen HHR y, para cada
instancia, una capacidad firmada ligada al usuario y al estudio/serie/SOP, sellada con
`MMRAD_PASSWORD` (Secret Manager). Sólo consulta destinos fijos institucionales sin reenviar
cookies RIS al visor; responde `400`, `401`, `403` (`ticket-expired` si venció), `405`,
`413`, `422`, `429`, `502` o `503`, siempre `no-store` y sin registrar capacidades,
cookies, sesiones, UID ni excepciones. Protocolo, cotas y pruebas en `netlify/functions/mmrad-search.ts`, `netlify/functions/mmrad-dicom.ts` y `src/features/radiology/`.

- Toda Function sensible debe validar `Origin`.
- Toda Function sensible debe validar método HTTP.
- Toda Function sensible debe parsear JSON con helper compartido.
- Toda Function sensible debe responder con envelope consistente por runtime.
- Ninguna Function Netlify debe depender de `firebase-functions/v1`.
- Toda Function Netlify sensible que dependa del rol del usuario debe converger con el callable `checkUserRoleSantiago`, no con una lectura paralela de `config/roles`; las funciones administrativas y de correo exigen `bypassRoleCache: true` (ventana de revocación 0 s).
- `mmradSearchSantiago` sólo envía credenciales/cookies a `https://ris.mmrad.cl`, sin usuario o contraseña en la URL. Valida enlaces antes del login y cada destino de redirección; conserva rutas relativas institucionales y limita a cinco las redirecciones automáticas. Un enlace externo devuelve `400`; un destino inválido recibido del portal falla sin consultarlo.

## Firebase callable clínico

| Endpoint                                    | Auth               | Roles                                                                      | Autoridad                                                                  |
| ------------------------------------------- | ------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `applyRayenClinicalEnrichmentBatchSantiago` | Firebase requerida | `admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `editor` | allowlist de campos, episodio y revisión verificados dentro de transacción |
| `setAdminCudyrResultSantiago`               | Firebase requerida | `admin`                                                                    | categoría cerrada, episodio y versión exacta verificados en transacción    |
| `openMedicalHandoffSpreadsheetSantiago`     | Firebase requerida | `admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `editor` | filas clínicas validadas y envío exclusivo a Apps Script institucional     |

Este callable recibe un lote acotado, no acepta rutas arbitrarias y registra únicamente
telemetría agregada sin identificadores de pacientes ni valores clínicos.

### Callables Gen 2 en Santiago (`southamerica-west1`)

Todos los callables de usuario (Olas 1–4) se ejecutan exclusivamente en Cloud Functions Gen 2 (`southamerica-west1`, junto a Firestore) mediante `functions/lib/runtime/santiagoCallable.js` y `functions/lib/accounts/accountSantiagoFunction.js` (cuenta de servicio `${projectId}@appspot.gserviceaccount.com`, concurrencia 1 salvo `checkUserRoleSantiago`, `minInstances: 0`, `maxInstances: 10`):

- **Autoridad de censo y enriquecimiento clínico (`1 GiB`, `cpu: 1`):** `saveDailyRecordWithClinicalAuthoritySantiago`, `patchDailyRecordWithClinicalAuthoritySantiago`, `applyRayenClinicalEnrichmentBatchSantiago`.
- **Historial CUDYR (`1 GiB`, `cpu: 1`):** `archiveCudyrHistorySantiago`, `readCudyrHistorySantiago`.
- **Ajuste CUDYR, MINSAL y políticas de especialidad (`256 MiB`, `gcf_gen1`):** `setAdminCudyrResultSantiago`, `calculateMinsalStatsSantiago`, `setMinsalSpecialtyReclassificationSantiago`, `publishSpecialtyMemorySantiago`, `configureSpecialtyPolicySantiago`.
- **Sugerencia Jev (`512 MiB`, `gcf_gen1`, `timeoutSeconds: 30`, secreto `TYPESAFE_API_KEY`):** `requestSpecialtyJevSuggestionSantiago`.
- **Documentos clínicos, pautas, entrega médica y restauración (`Ola 2/3`):** `renderClinicalDocumentPdfFromHtmlSantiago` (`1 GiB`, `cpu: 1`, `timeoutSeconds: 120`), `openMedicalHandoffSpreadsheetSantiago` (`256 MiB`, secretos `MEDICAL_HANDOFF_APPS_SCRIPT_URL` y `MEDICAL_HANDOFF_SHARED_SECRET`), `clinicalChecklistsSantiago` (`256 MiB`), `previewDailyRecordRestoreSantiago` y `restoreDailyRecordSantiago` (`1 GiB`, `cpu: 1`, `timeoutSeconds: 540`), `setUserRoleSantiago` (`256 MiB`), `validatePrescriptionAccessPinSantiago`, `listPrescriptionUploadPatientOptionsSantiago`, `listPrescriptionUploadReadonlyRecordsSantiago`, `submitPrescriptionPhotoSantiago` (`512 MiB`), `setPrescriptionAccessPinSantiago`, `submitScannedDocumentSantiago` (`512 MiB`, `timeoutSeconds: 120`), `listScannedDocumentsSantiago` y `confirmScannedDocumentUploadedSantiago`.
- **Cuentas individuales de enfermería (`Ola 4`, `256 MiB`, `gcf_gen1`, `timeoutSeconds: 60`):** `signInWithRutSantiago`, `createNursingAccountSantiago`, `listNursingAccountsSantiago`, `manageNursingAccountSantiago`, `enableIndividualAccountsSantiago`, `activateNursingAccountSantiago`, `requestNursingPasswordRecoverySantiago`, `resetNursingPasswordSantiago` y `changeNursingPasswordSantiago`.

El 100 % de los clientes web y Netlify Functions invocan directamente sus endpoints Gen 2 `*Santiago` en `southamerica-west1`, sin copias Gen 1 activas ni fallback Strangler (`functions/` corre 46 funciones Gen 2 en Santiago + 1 tarea programada `pruneDailyRecordHistoryV2` en `southamerica-east1`). Pruebas: `santiagoGen2Callables.test.ts` y `santiagoCallableRouter.test.ts`.

`setAdminCudyrResultSantiago` acepta únicamente las categorías CUDYR `A1` a `D3` o `null`
para eliminar el resultado. Exige administrador, coincidencia exacta del episodio clínico y
control optimista de versión; conserva las demás escalas y guarda historia y auditoría.

`previewDailyRecordRestoreSantiago` y `restoreDailyRecordSantiago` exigen administrador y viven en
`southamerica-west1`. La vista previa no escribe. La restauración exige la fecha como
confirmación y control optimista de versión, guarda antes una copia del día vigente y
reemplaza el día y su auditoría en una sola transacción. Procedimiento:
[RUNBOOK_DAILY_RECORD_RESTORE.md](./RUNBOOK_DAILY_RECORD_RESTORE.md).

`openMedicalHandoffSpreadsheetSantiago` recibe como máximo 80 filas, no acepta RUT ni columnas
arbitrarias, valida claves estables y envía la carga únicamente a una URL institucional
de Apps Script configurada en el backend. El secreto compartido nunca se expone al navegador.

### Entrega de turno con un equipo registrado

`registerNursingHandoffDeviceSantiago` y `nursingHandoffDeviceSantiago` se exportan en
`southamerica-west1` (Gen 2) en el proyecto Firebase `hhr-pruebas`, autoridad del sitio `hhr-hospitalizados.app`.
La variable del repositorio `HHR_NURSING_HANDOFF_DEVICE_ORIGIN` fija el origen
de la extensión. El documento de acceso exclusivo del servidor
`hhr_account_private/nursingHandoffAdministrator` guarda en `runHash` el SHA-256
del RUN normalizado del administrador que usa Google (cuerpo, guion y dígito verificador
en mayúscula). El registro no acepta un RUN ingresado por el cliente.

El callable de registro recibe `deviceId` y el SHA-256 de una llave aleatoria de
256 bits que conserva la extensión. Exige una sesión vigente de HHR. Las cuentas
individuales activas con rol de enfermería o administrador usan el RUN de su
ficha privada y la versión vigente de su cuenta. El administrador que entra con
Google usa una cuenta institucional verificada y el RUN configurado en el
documento indicado arriba. Su autorización se revalida contra el UID protegido
cuando se activa la política individual, y durante la transición contra el mapa
vigente de roles. La llave solo concede acceso a Entrega de turno. Firebase conserva el
hash de la llave, el instante de autenticación y el identificador y versión de
la cuenta. Los registros piloto sin instante de autenticación se renuevan una
vez. La extensión valida
que el RUN de Eloísa coincide con el registro antes de conservar la llave en el
almacenamiento privado del equipo.

Para usar Entrega de turno, la función HTTP recibe `data` con la operación
(`status`, `read`, `read-batch`, `save-batch`, `save` o `disconnect`), `deviceId`, `proof` y
`professionalRun`. La función toma el autor del registro del equipo y concede
acceso a la nota únicamente si la llave y el RUN coinciden y la cuenta sigue
habilitada. Las operaciones de guardado vuelven a verificar el equipo y la cuenta
dentro de la transacción de Firestore. Leer y guardar reutilizan los controles
de paciente, episodio, turno y versión. El campo compatible `patientRun` conserva el
documento original de Eloísa. El único episodio coincidente del censo determina
el tipo, y debe coincidir el documento completo, incluidas las letras del pasaporte. Desconectar revoca el registro del equipo.
El token de Rayen permanece en el navegador.

`save-batch` comprueba hasta diez episodios distintos del mismo turno, reúne las notas válidas en un parche transaccional y confirma cada texto mediante la lectura posterior. Un conflicto de una nota conserva su borrador.

`read-batch` lee una sola vez el censo vigente y acepta hasta 50 pares de episodio
y documento. Devuelve el turno activo y un resultado por paciente en el orden de
la solicitud. Cada resultado conserva la comprobación individual de identidad.
La nota del otro turno de la misma fecha se devuelve para consulta. El guardado
conserva los controles y la confirmación por paciente, y admite el turno activo.

El ZIP vigente se registra en `hhr-hospitalizados.app` y opera a través de
`/api/entrega-turno-equipo` en el mismo sitio. El consentimiento
inicial se confirma una vez y los usos siguientes requieren la sesión activa de
Eloísa del mismo profesional. Un
administrador debe habilitar su invocación HTTP según el flujo descrito en
`.github/workflows/deploy-functions.yml`; registrar y usar el equipo exige sus
credenciales de aplicación respectivas. El test `nursing-handoff-device.emulator.test.ts`
usa Firebase Auth y Firestore emulados y datos sintéticos.

## Historial CUDYR

`archiveCudyrHistorySantiago` conserva observaciones oficiales por episodio/evaluación con
los roles existentes de escritura clínica y autoridad de sincronización verificada
en transacción. `readCudyrHistorySantiago` exige acceso clínico callable y pagina por período
o por un conjunto de hasta 30 episodios (100 recibos por página) para el contexto temporal.
Ambos fijan el establecimiento en el servidor y viven en `southamerica-west1` (Gen 2).
No alteran censos históricos ni habilitan acceso directo a la colección.
La operación `correct-discharge` exige `admin` o `nurse_hospital`, confirmación, motivo,
identidad exacta del episodio y revisión optimista. Persiste alta real y auditoría atómicamente,
sin modificar el egreso fuente ni el censo. Las lecturas `discharge-corrections` y
`discharge-audit` conservan el guard clínico. No se añaden endpoints ni permisos IAM.
Contrato, límites y validación en `src/domain/cudyr/` y `functions/lib/cudyr/`.

## Convergencia obligatoria de rol

Para `syslabProxySantiago`, `exalabProxySantiago`, `mmradSearchSantiago` y `mmradDicomSantiago`:

- la fuente de verdad sigue siendo `config/roles`;
- las funciones de Santiago llaman al mismo `resolveRoleForEmail` que `checkUserRoleSantiago`;
- no se debe reintroducir una vía separada de lectura de Firestore con semántica distinta;
- claims sincronizados no reemplazan esta convergencia.

Referencia:

- Convergencia de roles Netlify/Auth: `netlify/functions/lib/firebase-auth.ts` y `src/shared/access/roleAccessMatrix.ts`

## Complemento mensual CUDYR (documental)

`archiveCudyrHistory`, operación `import-monthly-supplement`, admite únicamente
`admin` o `nurse_hospital`, sesión y confirmación. Valida estructura normalizada,
período, establecimiento, límite de 500 pacientes/500 KB y archivo XLS/XLSX de
hasta 256 KiB. Conserva bytes, SHA-256, versión y recibo idempotente por usuario y
operación. No decodifica el binario en el servidor: la evidencia queda rotulada
`user_imported`, nunca aplicación clínica verificada. No acepta hospital del cliente.

`readCudyrHistory`, operación `monthly-supplements`, conserva el guard clínico,
filtra un mes y pagina hasta cinco versiones. No devuelve los bytes del original.
Las tres colecciones documentales quedan inaccesibles por las reglas cliente;
ninguna operación escribe censos, evaluaciones, altas ni categorías estadísticas.
No se añaden endpoints o permisos IAM. El importador no es autor del CUDYR fuente.

## Cuentas individuales de enfermería

`createNursingAccountSantiago`, `listNursingAccountsSantiago` y `manageNursingAccountSantiago`
requieren administrador vigente y autenticación reciente de hasta quince minutos.
`enableIndividualAccountsSantiago` exige además el UID de Daniel y verifica los dos
Google protegidos antes de cerrar los accesos legacy. No borra identidades ni
reescribe históricos.

`activateNursingAccountSantiago` acepta un código privado de un uso, con vencimiento de
una hora, ligado al RUT verificado; sólo entonces permite elegir la contraseña.
`signInWithRutSantiago` verifica la contraseña mediante Firebase Auth del mismo proyecto.
`changeNursingPasswordSantiago` exige sesión individual vigente y contraseña actual.
`requestNursingPasswordRecoverySantiago` y `resetNursingPasswordSantiago` operan la
recuperación por correo junto al trigger Firestore Gen 2 `deliverNursingPasswordRecoverySantiago` en `southamerica-west1`.
Versiones y locks cierran el acceso durante cambios/revocaciones incompletos.
El transporte limita intentos por cuenta/IP, usa destino fijo y nunca registra
contraseñas, códigos o cuerpos del proveedor. Los callables usan el envelope de
Firebase, límite de 60 segundos y errores públicos genéricos en `southamerica-west1` (Gen 2).

`signInWithRutSantiago` conserva el protocolo callable dentro de un adaptador HTTP
Gen2 en `southamerica-west1`; no implementa otra ruta de validación de cuenta.
Mantiene envelope de datos/respuesta, CORS/preflight, contexto de autorización,
rechazo de entrada inválida y errores `HttpsError`. La cuenta de servicio Appspot
del proyecto es explícita; memoria 256 MiB, CPU `gcf_gen1`, concurrencia 1,
mínimo 0, máximo 10 instancias y timeout de 60 segundos. El transporte invocable
no reemplaza la validación de credenciales y estado de la cuenta.

El cliente web invoca directamente los 9 endpoints `*Santiago` en `southamerica-west1`
(copias Gen 1 retiradas en Fase C Ola 4). Pruebas específicas: `accountFunctionsRegions.test.ts`,
`accountSantiagoFunction.test.ts`, `santiagoGen2Callables.test.ts` y `nursingAccountRegion.test.ts`.
El protocolo HTTP se prueba con el SDK real, incluidos preflight, autorización malformada y
errores estructurados; se conserva el ciclo de vida/emulador de cuentas existente.

`signInWithRutSantiago` agrupa límites IP/cuenta e índice privado en una transacción con
`getAll`; sólo expone el índice del intento cuyo commit terminó. El límite sigue
siendo 100/IP y 10/cuenta por cinco minutos: un rechazo de cuenta consume IP y un
rechazo de IP no consume cuenta. Activación, recuperación y cambio de clave
comparten el transporte conservando sus claves de limitación. Un error de lectura
o commit no habilita un camino sin límites.

Una clave sin el formato numérico inicial evita leer preparación de primer ingreso.
La autorización sigue exigiendo token del mismo proyecto con revocación comprobada
y una lectura vigente de estado/lock después del proveedor; no se conserva como permiso para
ingresos posteriores. La clave inicial sólo concede preparación y revalida estado,
versión y lock transaccionalmente. No cambia el envelope, los endpoints ni CUDYR.

Pruebas: ciclo de vida y transporte, Auth/Firestore/Storage emulados y Chromium
con datos sintéticos. El puente del navegador ejecuta handlers de producción;
no sustituye la validación de CORS o Functions desplegadas. Contrato operativo:
`src/shared/access/roleAccessMatrix.ts` y `rules/firestore/`.

## Inventario completo de Netlify

`check:serverless-runtime-governance` descubre todos los archivos `.ts`, `.mts` y `.js`
de primer nivel de `netlify/functions/`, sin recorrer `lib/`. Cada archivo debe estar en
`entries` o en `exempt` de `scripts/config/serverless-sensitive-coverage.json`.
`entries` no puede estar vacío: exige archivo, pruebas existentes y endpoint documentado.
Cada exención exige archivo existente y motivo no vacío; ningún archivo puede estar en
ambas listas. No quedan funciones sensibles exentas de prueba de comportamiento.

La tabla describe el comportamiento actual de los handlers. Las reglas de contrato anteriores
son requisitos; esta clasificación no añade verificaciones al runtime. En particular, los
handlers reciben identificadores o texto enviados por el cliente y no comprueban por sí
mismos su pertenencia a un episodio del censo.

| Endpoint                                                                                                                                 | Método                                                                                                                             | Autenticación y rol actuales                                                                                                                                                                  | Entradas                                                                                                                                                            | Salidas actuales                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `syslabProxySantiago`                                                                                                                    | `GET` para `health`, `POST` para consultas y trabajos, `OPTIONS`. Conserva `GET` para `search`, `pdf`, `job-status` y `job-result` | Bearer Firebase y los seis roles de laboratorio; `OPTIONS` sin autenticación                                                                                                                  | Acción, RUT, enlaces, identificador de trabajo o JSON del censo/revisión                                                                                            | Estado, exámenes, detalles, PDF binario o respuesta del trabajo. `health` indica desconexión con HTTP `200`. El propietario de los trabajos se deriva de proyecto, usuario y hospital.                                                                             |
| `exalabProxySantiago`                                                                                                                    | `GET` para `status`, `POST` para `pdf`, `pair`, `connect`, `disconnect`, `search`, `OPTIONS`. Conserva `GET` para `pdf`            | Bearer Firebase y los seis roles de laboratorio, con la capacidad del puente para `connect`. Admite origen de extensión Chrome para `connect`.                                                | Acción, RUT y rango, enlace `hhr-exalab://report/` o `pair`, `session`, `expectedOwner`                                                                             | JSON del puente o PDF binario validado. El propietario de las acciones autenticadas se deriva de proyecto, usuario y hospital.                                                                                                                                     |
| `mmradSearchSantiago`                                                                                                                    | `GET`, `OPTIONS`                                                                                                                   | Bearer Firebase y los seis roles de radiología; `OPTIONS` sin autenticación                                                                                                                   | RUT, nombre opcional, Desde/Hasta; acciones `pdf`, `portalReceipt` o `check-digit` con enlace o nombre según corresponda; credenciales RIS en Secret Manager        | Exámenes y enlaces, secciones de informe, PDF binario o HTML del comprobante (`Cache-Control: no-store` en PDF y comprobante, CSP sandbox en comprobante). Puede informar búsqueda por dígito parcial; la hidratación de un informe CT fallida conserva el examen. |
| `mmradDicomSantiago`                                                                                                                     | `POST`, `OPTIONS`                                                                                                                  | Bearer Firebase y los seis roles de radiología (capacidad firmada por usuario para cada instancia); `OPTIONS` sin autenticación                                                               | `action: "metadata"` con enlace MMRAD y RUT del paciente, o `action: "instance"` con capacidad firmada del estudio/serie/SOP                                        | Metadatos normalizados de estudio/series con capacidades firmadas o archivo binario DICOM original hasta 30 MB (`no-store`, `Server-Timing`, sin cookies ni UID en logs).                                                                                          |
| `sendCensusEmailSantiago`                                                                                                                | `POST`, `OPTIONS`                                                                                                                  | Bearer Firebase, `admin` o `nurse_hospital` (revocación inmediata, sin caché); `OPTIONS` sin autenticación                                                                                    | Fecha, registros del mes, destinatarios, firma y cuerpo opcional; credenciales Gmail OAuth en Secret Manager                                                        | Genera Excel maestro protegido y encriptado (redactando diagnósticos reservados), envía por Gmail REST y devuelve `success`, `gmailId`, `censusDate` y `exportPassword`.                                                                                           |
| `prescriptionImageProxySantiago`                                                                                                         | `POST`, `OPTIONS`                                                                                                                  | Bearer Firebase y `PRESCRIPTION_STORAGE_READ_ROLES` (`admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `editor`, `viewer`); `OPTIONS` sin autenticación; `GET` responde `405` | JSON (`storagePath` bajo `prescriptions/`, `width` y `quality` acotados, cuerpo ≤ 4 KiB); descarga directa por Admin SDK con límite de tamaño y timeout             | Imagen JPEG optimizada binaria (o imagen JPEG/PNG/WebP original si falla `sharp`), `no-store`, sandbox (`default-src 'none'; sandbox`) y `nosniff`.                                                                                                                |
| `sendFugaNotificationSantiago`                                                                                                           | `POST`, `OPTIONS`                                                                                                                  | Bearer Firebase, `admin` o `nurse_hospital`; modo prueba solo `admin`; `OPTIONS` sin autenticación                                                                                            | Nombre, RUT, diagnóstico, cama, fecha/hora, mensaje y destinatarios; destinatarios de psiquiatría configurados en servidor (`southamerica-west1`)                   | Envía correo con Gmail REST una vez, sin reintento automático; devuelve `success`, mensaje y `gmailId`, o error. Valida esquema y política de destinatarios; no consulta el episodio ni verifica su estado de fuga.                                                |
| `clinicalAiSantiago` (`clinical-document-ai-import`, `cie10-ai-search`, `clinical-attachment-name-suggestion`, `admin-ai-provider-test`) | `POST`, `OPTIONS`                                                                                                                  | Bearer Firebase (`admin`, `nurse_hospital`, `doctor_urgency`, `doctor_specialist`, `editor`; `admin` para `admin-ai-provider-test`); `OPTIONS` y `available:false` antes de autenticar        | Acción IA y texto/metadatos saneados; enrutamiento y credenciales del proveedor en GCP Secret Manager (`southamerica-west1`)                                        | Devuelve `available:false` si no hay IA, o proveedor, modelo y salida validada/saneada. La instrucción de no inventar contenido no equivale a una verificación clínica del resultado.                                                                              |
| `operational-telemetry`                                                                                                                  | `POST`, `OPTIONS`                                                                                                                  | Sin Bearer ni comprobación de rol; valida origen y limita por IP                                                                                                                              | Evento de telemetría validado/saneado, cuerpo de hasta 8 KiB; contexto privado Netlify para Blobs y correo                                                          | `202` con aceptación y estado de alerta; registra evento saneado, cuenta resultados y puede encolar/enviar alertas. Devuelve `503` si no puede obtener recibo durable o la cola está llena.                                                                        |
| `eloisa-drift-alert`                                                                                                                     | `POST`, `OPTIONS`                                                                                                                  | Bearer `DRIFT_WEBHOOK_TOKEN` (comparación tiempo constante); admite origen `chrome-extension://` o HHR o sin origen, limita por IP                                                            | Reporte estructural `hhr-eloisa-drift-v1` (máximo 24 KiB, `phiFree:true` y guardas 0-PHI); contexto Netlify Blobs, IA (`GEMINI_API_KEY`) y Gmail OAuth2 en servidor | `200` (`analyzed_and_notified` o `already_notified`) sin devolver código ejecutable; deduplica en Blobs por fingerprint, redacta diagnóstico/propuesta de PR y envía correo al mantenedor. Devuelve `401`/`403`/`405`/`413`/`422`/`502`/`503`.                     |

### Reintento programado de alertas

`operational-telemetry-retry` está registrado con prueba de comportamiento en
`src/tests/netlify/operationalTelemetryRetry.test.ts`: ejecuta el handler, runtime,
cola y clasificador de correo reales con almacén y proveedor sintéticos, sin red.
Comprueba un envío por invocación, recibos sin reenvío, almacén vacío, rechazo 429
conservado para reintento, entrega incierta sin reenvío automático y errores del
almacén saneados sin perder pendientes. No hay cuerpo HTTP de respuesta.

La función se programa cada cinco minutos con `config.schedule`. No valida Bearer,
rol, origen ni método por sí misma: el acceso privado depende de Netlify, que no
enruta HTTP a una función programada. Una prueba fija esa declaración y otra
caracteriza que cualquier solicitud que llegue al handler se trata como el barrido
programado. No acreditan exposición pública ni rechazo HTTP en el runtime desplegado.

### Exenciones registradas

- `firebase-config`: configuración pública del cliente Firebase, incluida su API key
  pública. No lee pacientes ni expone credenciales de servidor.

## Activación gradual de Firebase App Check

El cliente (`src/services/firebase-runtime/appCheckRuntime.ts`), la entrega de configuración (`netlify/functions/firebase-config.js`) y la CSP (`netlify.toml`) operan en modo **lazy + fail-open** (0 KB cargados mientras no haya `siteKey`).

1. Registrar proveedor en Firebase Console (`hhr-pruebas`, reCAPTCHA v3 o Enterprise) y autorizar `hhr-hospitalizados.app` y previews Netlify.
2. Publicar `FIREBASE_APP_CHECK_SITE_KEY` en Netlify sin enforcement durante 2–4 semanas para confirmar métricas limpias del hospital.
3. Activar enforcement progresivamente en superficies web desde Firebase Console. **Nunca activar enforcement** sobre `checkUserRoleSantiago` (invocación server-to-server desde Netlify) ni sobre endpoints de extensiones Chrome (`nursingHandoff*`, `clinicalChecklistsSantiago`) sin proveedor de atestación compatible.
