# Runbook: Integraciones Clínicas (Syslab, Rayen, Recetas e IA)

Referencia operativa unificada para los cuatro subsistemas clínicos con transporte o servicios externos.

---

## Distribución de la extensión Eloísa

HHR genera en `dist/downloads` el ZIP de la versión aprobada, incluso sin conexión tras instalar las dependencias. Para actualizarla, toma `sourceCommit` y `sha256` del mismo `release.json` publicado por `DanielOpazoD/extensioneloisahhr`. Fija la dependencia a ese commit con npm, actualiza la huella en `scripts/config/extensionDownloadPlugin.ts` y valida el paquete con `npm run build` y las pruebas de compatibilidad. Una diferencia bloquea la compilación. Evita copiar un segundo ZIP al publicar.

## 1. Laboratorio / Syslab (`VITE_SYSLAB_TRANSPORT`)

### Modos de transporte

| Modo        | Ruta                                                                                                                  | Uso                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `extension` | `HHR → content-hhr-syslab → extensión Eloísa → Syslab LAN (10.4.69.90)`                                               | Flujo principal en red del hospital; entrega localizadores opacos con caducidad (30 min), sin exponer credenciales ni rutas internas. |
| `remote`    | `HHR → syslabProxySantiago / exalabProxySantiago (southamerica-west1) → Mac mini`                                     | Equipos fuera de la LAN; emite referencias cifradas `hhr-syslab-remote://report/...` (30 min), máximo 3 informes por lote.            |
| `auto`      | Sondea extensión (`parbusqueRut.php`, timeout 2 s / espera máx. 4,5 s); sin confirmación fresca cae al puente remoto. | Producción híbrida (requiere extensión `>= 0.48.75`).                                                                                 |

- **Límite de confianza:** producción solo acepta `https://testinghhr.netlify.app`; desarrollo local solo `http://localhost:3000`.
- **Fallback Express heredado:** solo activo si se define explícitamente `VITE_SYSLAB_API_URL` o `SYSLAB_PROXY_URL` (HHR nunca asume `localhost:3000` como proxy).

### Laboratorio del Resumen en Eloísa

Cuando la extensión no confirma una sesión local de Syslab con red disponible, el equipo registrado usa `nursingHandoffDeviceSantiago` con los mismos secretos y la misma cola de detalles del Mac mini. La función verifica la cuenta y el RUN en cada solicitud. Solo el servidor maneja los enlaces de los informes. La cola distingue profesional, equipo y episodio. La consulta incluye el séptimo día previo al ingreso en Rapa Nui.

«Exámenes realizados» consulta las órdenes en `/api/exams` sin iniciar trabajos de extracción. Para abrir un PDF por el puente, la función vuelve a buscar las órdenes del RUN y exige coincidencia de número, fecha y hora dentro del intervalo de ingreso. Solo entonces solicita el enlace vigente a `/api/exams/pdf`. El Mac mini verifica el RUN del documento y la función comprueba de nuevo el acceso del profesional antes de responder. No se guarda el PDF en Firestore. Si la orden cambió, actualizar el listado.

Si el puente no responde, comprobar que la función tiene asignados `SYSLAB_PROXY_URL` y `SYSLAB_API_TOKEN` y que el puente admite `/api/jobs/details`. Un trabajo parcial o fallido no se publica como sincronización. Una búsqueda local vacía o una discrepancia de identidad no autorizan otra consulta por el puente.

### Síntomas y acciones rápidas

| Síntoma                                   | Causa probable                                           | Acción                                                                                                                                                                                                                                                                                |
| ----------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"Failed to fetch"`                       | Extensión inactiva o sesión Syslab caída                 | Confirmar extensión activa, recargar HHR y reconectar Syslab en Eloísa (en modo Express heredado verificar `curl "${VITE_SYSLAB_API_URL}/api/exams?rut=12345678"`).                                                                                                                   |
| `"Error interno al procesar el scraping"` | Sin alcance a `10.4.69.90`                               | Verificar red hospitalaria y `ping 10.4.69.90`.                                                                                                                                                                                                                                       |
| `Unexpected token '<'`                    | Proxy devolvió HTML/login en vez de JSON                 | Verificar sesión Syslab y `VITE_SYSLAB_API_URL`; no restaurar fallback implícito a `localhost:3000`.                                                                                                                                                                                  |
| 0 exámenes                                | Sin exámenes o RUT mal formateado                        | Syslab espera RUT solo dígitos sin DV (`12345678`); validar en `http://10.4.69.90/syslab/`.                                                                                                                                                                                           |
| Lote detenido por identidad               | RUN del PDF distinto al solicitado o encabezado ilegible | Abrir la orden en Syslab y contrastar el encabezado original; nunca sustituir identidad ni publicar lotes parciales. Las órdenes con aviso HTML «No hay exámenes validados» se omiten sin bloquear el resto.                                                                          |
| PDF no visible                            | Lote caducado (30 min) o sesión expirada                 | Renovar sesión Syslab y repetir búsqueda (no mezclar enlaces de búsquedas distintas).                                                                                                                                                                                                 |
| Parser no reconoce variable               | Diferencia de formato en tabla/unidad                    | Reproducir con fixture sintético y correr `npx vitest run src/tests/features/laboratory/labParserParity.test.ts src/tests/features/laboratory/labClinicalParsingRegression.test.ts`. No convertir comparadores (`<`, `>`) en números exactos ni mezclar unidades (`mg/L` vs `mg/dL`). |

- **Límites de selección:** análisis en lotes secuenciales de hasta `3` informes (`24` máximo por solicitud/descarga PDF combinada). Cambiar de paciente o cerrar el panel detiene los lotes restantes.
- **Puente remoto (Mac mini):** configurar `SYSLAB_PROXY_URL` y `SYSLAB_API_TOKEN` en GCP Secret Manager (`hhr-pruebas`) y desplegar `syslabProxySantiago` y `exalabProxySantiago` (`southamerica-west1`). **Rollback a solo extensión:** fijar `VITE_SYSLAB_TRANSPORT=extension` y redesplegar.

---

## 2. Enriquecimiento Clínico Transaccional Rayen

### API HHR-ELOISA

Esta serie comienza en [#2674](https://github.com/DanielOpazoD/HHR-entornodeprueba/pull/2674). La API es el contrato interno que HHR exige a su lector. Eloísa conserva el registro oficial. El protocolo 5 describe la comunicación con la extensión. Su compatibilidad con futuros cambios del proveedor se comprueba en cada actualización.

En `src/features/rayen-import`, los adaptadores de `bridge/` convierten las respuestas a los tipos de `contracts/`. La interfaz de censo y entrega consume los datos de HHR. Si llega un conector oficial, se puede evaluar una fuente a la vez con los mismos casos sintéticos, empezando por las lecturas. Evitar enviar operaciones duplicadas a ambos conectores.

| Situación                         | Qué debe hacer HHR                                                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Extensión ausente o incompatible  | Mantener disponible la edición de HHR con los permisos habituales. Deshabilitar la sincronización y conservar la última lectura.                                                                               |
| Última señal vigente              | Mostrar el estado. Antes de sincronizar, exigir una comprobación activa reciente de ambas fuentes. Una señal vencida, futura o incoherente no habilita la captura.                                             |
| Llega una captura                 | Comprobar origen, ventana, solicitud activa, intervalo solicitado, establecimiento, instante y cobertura. Revisar el día clínico y el episodio antes de aplicar cambios. La cama solo identifica la ubicación. |
| Falla una sección                 | Conservar los datos anteriores de esa fuente y procesar las demás secciones verificadas. Una denegación del paquete invalida el conjunto.                                                                      |
| Lista de alertas vacía o ilegible | Una lectura válida sin alertas activas permite vaciar la lista. Una omitida o ilegible conserva la última lista del episodio.                                                                                  |
| Egresos                           | Una fila incompleta invalida el informe. Una ausencia de datos no demuestra un egreso ni autoriza liberar una cama.                                                                                            |

#### Prototipo de lectura por episodio

Ejecutar `npm run test:clinical-sync-simulator`. El prototipo vive en `src/tests/support/clinicalSyncSimulator/eloisaReaderPrototype.ts`. Usa el canal existente con mensajes simulados y el preparador de lotes de HHR con persistencia en memoria. La aplicación y la extensión distribuidas conservan su lector habitual.

- **En la fuente**, comprobar la respuesta antes de que el lector de alertas descarte filas. Con la dependencia histórica 0.48.477, una lista con una fila nula se puede convertir en una lista vacía. El simulador inyecta la verificación antes de ese filtro. Una respuesta parcial o una fila ilegible conserva el último conjunto verificado. Una lista vacía válida o un 204 permiten vaciarlo.
- **Antes del envío**, comprobar el estado y los identificadores que declare la fuente. El relé de la versión 0.48.477 puede omitirlos. El prototipo convierte un fallo global en errores de sección que sí viajan por el canal y descarta los datos rechazados.
- **En HHR**, comprobar la sesión, el día, la unicidad del episodio, la identidad y la ubicación en cama o cuna al salir y al volver. Rechazar un fallo del paquete completo y aislar los fallos de sección. Un cambio de contexto cancela la lectura.
- **Para comparar**, exigir el mismo lote y el mismo número de mensajes con 18 episodios válidos. Probar por separado la recepción directa y la transmisión limitada a las secciones del protocolo 5. Si la fuente omite el episodio o el día, solo se puede comprobar el contexto local y la correlación de la solicitud.

#### Comparar la extensión en Chromium

Ejecutar `npm run test:e2e:eloisa-prototype` con Node 22 y Chromium de Playwright. Para contrastar otra revisión local ya verificada, pasar la raíz del repositorio de la extensión con `npm run test:e2e:eloisa-prototype -- /ruta/al/repositorio`. Registrar el commit de esa revisión junto con el resultado.

El ensayo abre dos perfiles temporales. Primero ejecuta el paquete de referencia y después una copia experimental con el mismo manifiesto de permisos. Las páginas, la sesión y las respuestas clínicas son sintéticas. El proceso elimina la copia al terminar. Para volver a la versión de referencia basta con cerrar la prueba. La dependencia y la extensión de uso habitual permanecen intactas.

- Comparar los datos válidos de alertas, signos, escalas, formularios y dispositivos. Una respuesta parcial o ilegible debe quedar identificada sin invalidar las demás fuentes.
- Si una serie del historial está dañada, conservar la serie independiente para inspección. Marcar el historial como incompleto, sin acreditar cobertura ni actualizar la dotación a partir de esos datos.
- Comprobar la lectura agrupada y las lecturas individuales. El contador de 16 corresponde a ocho fallos simulados por dos vías. Las alertas se comprueban aparte porque solo viajan en el paquete.
- Ante un dispositivo ilegible se permite el respaldo PDF existente. Comprobar el fallo cuando el PDF falta, el transporte cuando está disponible y la vuelta a JSON en la lectura siguiente.
- Verificar que una consulta sin episodio autorizado no lee alertas y que un cambio de episodio descarta el resultado tardío.

La prueba instrumenta la lectura JSON y la proyección del historial en la copia. Si cambia alguno de esos puntos, revisar la integración antes de actualizar el ensayo. Para adoptar el cambio, trasladar la validación a la fuente de la extensión y repetir la comparación con su paquete nativo. Estas pruebas no miden latencia de red, contenido clínico de los PDF ni escrituras en el servidor.

#### Escalas de riesgo en el simulador

El lector experimental selecciona las pautas de HHR para Braden y Downton. La comparación del transporte conserva las muestras externas para detectar incompatibilidades. Al preparar cambios, el simulador ignora sus puntajes y conserva las pautas locales incluso si Eloísa declara una ventana completa sin aplicaciones. La validación en fichas reales no requiere localizar estas escalas. CUDYR mantiene su fuente propia. La captura habitual conserva su configuración hasta una migración explícita.

#### Comparar dos revisiones locales con el candidato nativo

Usar dos árboles verificados de la extensión, cada uno con su carpeta `extension/`. Ejecutar desde HHR en Node 22 con Chromium de Playwright. Mantener la dependencia fijada y la instalación diaria intactas.

```sh
npm run test:e2e:eloisa-prototype -- "$REFERENCIA" "$CANDIDATO"
npm run test:e2e:rayen-extension-upgrade -- "$REFERENCIA" "$CANDIDATO"
```

La segunda ruta selecciona la validación **ya incluida** en el candidato. El ensayo cambia una sola dependencia estática en la copia desechable y falla si la selección no está desactivada de origen. No inyecta funciones del prototipo en esa comparación. Sin argumentos se conservan las pruebas anteriores. Cada ejecución usa contextos temporales, transporte simulado y resolución externa bloqueada.

- Contar solo las seis rutas clínicas de la matriz. Exigir igualdad por fuente, salvo las dos recuperaciones previstas ante HTTP 206 de dispositivos y la eliminación completa de consultas de balance descartadas por el puente desde la versión 0.48.665. Un aumento de consultas de balance debe fallar. El contador de PDF de la matriz de fallos excluye la prueba del PDF válido y el día histórico. Verificar por separado que 401, 403 y un episodio contradictorio no pidan respaldo y que la siguiente lectura vuelva a JSON.
- Medir duración de la matriz completa sin arranque, máximo de solicitudes simultáneas y memoria JS usada por el trabajador al final. El recolector de basura y la carga de la máquina pueden variar. No extrapolar a latencia insular, consumo total ni fugas.
- Interrumpir una lectura al cambiar de versión con tres documentos abiertos. Comprobar que no se publique un éxito vacío, que la respuesta anterior no complete la nueva solicitud y que se pueda reintentar con autorización fresca.

El primer contraste local de 0.48.661 con el lector nativo inactivo de 0.48.662, habilitado solo en la copia de prueba, dio 2/16 frente a 16/16 y 0/3 frente a 3/3 en alertas. En tres pares se contaron 131 frente a 133 peticiones, 5 simultáneas y un reintento de 503 en ambos. Las medianas fueron 1.101 y 1.070 ms y 4.174.572 y 4.224.292 bytes de memoria JS. Los tiempos se solapan. El PDF sintético acredita transporte, no interpretación clínica. No promover con esta sola evidencia.

#### Comprobación de un cambio de lector

1. Ejecutar `npx vitest run src/tests/rayen-import`. La prueba de contrato compara el protocolo esperado con `contracts/bridge-protocol.json` de la dependencia instalada. Revisar cualquier discrepancia antes de modificar la versión admitida.
2. Probar la extensión instalada en Chromium con `npm run test:e2e:rayen-extension-runtime` y la actualización con `npm run test:e2e:rayen-extension-upgrade`. Usar las respuestas sintéticas de esas pruebas.
3. Verificar `e2e/rayen-delayed-health-preflight.spec.ts` en el entorno de emuladores. Sin extensión debe poder guardarse una edición del censo y leerse en entrega de turno. Una comprobación fallida debe dejar el historial intacto.
4. Si un cambio rompe la lectura, mantener deshabilitada la fuente afectada. Corregir el adaptador con una muestra sintética y verificar el reintento antes de restablecerla. Contrastar en Eloísa cualquier dato cuya vigencia esté en duda.

### Persistencia del lote clínico

Operación y diagnóstico de `applyRayenClinicalEnrichmentBatchSantiago` (`southamerica-west1`) y días divididos (`clinicalDerived`, fase 1a).

- **Contrato operativo:** solo modo `enforced` (`settings/rayenImportPolicy` v2 confirmada por servidor; nunca fallback al escritor individual). Campos exclusivos del lote: dispositivos, escalas, signos vitales + historiales, `clinicalAlerts`, `clinicalSyncCheckpoint` y `clinicalCarryover`.
- **Límites duros por lote:** máximo `32` pacientes/cunas, `500 KB` por payload y `900 KB` por documento Firestore (`dailyRecord`, snapshot o `clinicalDerived`). Lotes históricos (`D-1` u otro destino) exigen rol `admin`.
- **Secuencia de despliegue segura:** desplegar **primero** Firebase Functions (`Deploy Firebase Functions`, secreto `FIREBASE_SERVICE_ACCOUNT_HHR`, Node 22) y **después** la web; nunca al revés.
- **Días divididos (`HHR_CLINICAL_DERIVED_SPLIT_FROM`):** no modificar sin aprobación explícita del responsable. Desde esa fecha, el servidor guarda `clinicalSyncCheckpoint` y `vitalSignsHistory` en `dailyRecords/{fecha}/clinicalDerived/{clinicalEpisodeId}`. Rechazos bloqueantes (`failed-precondition`): `clinical_derived_layout_unsupported`, `clinical_derived_client_outdated` (`clientRuntimeContractVersion < 3`), `clinical_derived_field_contract_unsupported`.
- **Recuperación ante fallo:**
  - Fallo parcial o solo en información clínica: volver a pulsar **Sincronizar** en la tarjeta de Eloísa para quedar al día con una lectura fresca.
  - Revisión estructural pendiente: resolver primero el censo; los episodios confirmados se conservan.
  - Conflicto CAS: no reintentar ciegamente; replantear contra la revisión confirmada de Firestore.

---

## 3. Recetas: Respaldo Mensual y Acceso QR + PIN

- **Retención:** las recetas no se eliminan automáticamente por edad (`expiresAt` es solo sugerencia de revisión mensual; confirmar tras deploy que no exista `cleanExpiredPrescriptions`).
- **Cierre mensual:** exportar respaldo PDF desde una cuenta autorizada, guardarlo en el repositorio hospitalario, validar contenido y solo después eliminar manualmente las recetas decididas (`PRESCRIPTION_MANUAL_DELETED`).
- **Seguridad QR + PIN (`pinPolicyVersion = 2`):**
  - PIN de 6 a 12 dígitos con `scrypt`; un PIN legado exige rotación administrativa (`setPrescriptionAccessPinSantiago`).
  - Bloqueo por origen (`prescriptionPinLockouts/{sha256}`): 5 fallos → 15 min. Cortacircuito global (`config/prescriptionsAccess`): 25 fallos en 15 min → pausa QR 15 min + alerta `PRESCRIPTION_PIN_GLOBAL_CIRCUIT_BREAKER_TRIPPED` (personal autenticado no se ve afectado).
  - TTL de lockouts (24 h): `node scripts/apply-firestore-storage-policy.mjs --project=<hhr-pruebas|hhr-serviciohospitalizados> --apply`.
  - Minimización en modo PIN: selector y visor de solo lectura omiten `patientRut`, correo/UID del cargador, notas y URLs de imágenes.

---

## 4. Proveedores de IA (`clinicalAiSantiago`)

- **Endpoints:** `functions/lib/ai/clinicalAiSantiagoFunction.js` (`southamerica-west1`: `/cie10-search`, `/clinical-document-import`, `/clinical-attachment-name` [determinista sin egreso externo], `/admin-status`, `/admin-test`) y `netlify/functions/eloisa-drift-alert.ts` (0-PHI).
- **Lista blanca:** solo `gemini`, `openai`, `anthropic` (**DeepSeek retirado y bloqueado en código**). En producción exigir API comercial con cláusula de no entrenamiento, DPA vigente y `sanitizeClinicalImportText` activo (nunca enviar nombre, RUT ni ficha).
- **Resolución:** routing en `hospitals/{hospitalId}/settings/aiProviderRouting` → `AI_PROVIDER` → primer proveedor configurado de la lista blanca. Si el elegido carece de llave, responde `AI not configured` sin fallback silencioso.
- **Variables:** `AI_PROVIDER`, `GEMINI_API_KEY` (vinculada por defecto vía Secret Manager), `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` (si se activan, declararlas en `secrets`), `GEMINI_MODEL`, `OPENAI_MODEL`, `ANTHROPIC_MODEL`.
- **Diagnóstico:** probar desde ADMIN (`Probar`) y verificar `401` (falta Bearer), `403` (rol), `404` (contexto), `502` (provider externo), `500` (configuración). Comandos: `npm run test:risk:platform && npm run check:netlify-functions-bundle`.
