# Visor DICOM y anexos del Salvador

## Uso y alcance

Desde Radiología, elegir paciente y examen y pulsar **Ver DICOM**. El enlace externo
de MMRAD permanece disponible. Desde Documentos → Informe de traslado Hospital del
Salvador, completar o seleccionar el paciente y abrir **Imágenes MMRAD**. El mismo
visor permite **Añadir al informe**; las capturas seleccionadas se ordenan, describen
y eliminan en **Anexos para Word**. Se insertan después del formulario original,
una por página, al descargar Word. El PDF del formulario conserva su salida existente.

**PNG** ofrece el selector de archivos empezando en Escritorio cuando el navegador
lo admite; en los demás utiliza la descarga normal del navegador. La carpeta final
la decide el usuario o su configuración de descargas.

Las capturas viven sólo en memoria. Cambiar de RUT, cama/episodio o identidad las
descarta; cambiar entre formularios conserva los anexos del Salvador para ese
mismo paciente. El borrador JSON contiene campos, sin imágenes. No se
guardan imágenes en preferencias, Firestore, Storage, IndexedDB ni localStorage.
Se comprueba el RUT nuevamente al exportar Word. No se modifica el censo.

## Carga y reconstrucción

El diálogo se monta por clic. Su importación dinámica separa interfaz y runtime:
`features/radiology/dicom-viewer/DicomViewerDialog.tsx` → `DicomViewer.tsx` →
`features/radiology/services/dicomRuntime.ts`. Cornerstone, vtk.js, decodificadores y
trabajadores quedan fuera del arranque y del precache PWA. No hay precarga al pasar
el puntero. Abrir Radiología o el selector de exámenes tampoco carga Cornerstone.

Sólo se descargan los originales de la serie seleccionada, con cuatro solicitudes
simultáneas y progreso real. Se verifican paciente, estudio, serie e instancia en
cada archivo antes de decodificarlo. La vista original recorre los cortes; MPR
ofrece axial, coronal y sagital. La vista 3D utiliza renderizado volumétrico de la
misma serie. No genera segmentaciones ni modelos anatómicos inferidos.

MPR/3D requieren al menos tres cortes CT/MR, orientación compatible, un mismo
marco de referencia y posiciones uniformes sin duplicados ni inclinación. No se
mezclan series ni se descartan cortes volumétricos para fabricar un volumen completo. Los
avisos de incompatibilidad son categorías fijas, sin UID ni valores del estudio.

Una serie CT puede incluir localizadores de planificación que no representan cortes
del volumen. Se excluyen de MPR/3D únicamente cuando el original validado es CT
Image Storage clásico, su modalidad es CT y el tercer valor de Image Type es
exactamente `LOCALIZER`, según [DICOM C.8.2.1.1.1](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.2.html).
Original conserva todas las imágenes y MPR/3D muestran un aviso de esa selección.
La identidad y los límites de carga se comprueban también para cada localizador.
No se deduce esta clasificación de nombres, tamaño de matriz, orientación ni
grupos minoritarios; MR, tipos ausentes o ambiguos y otras clases SOP conservan
todas sus imágenes para la validación geométrica. Los cortes restantes deben
superar las mismas comprobaciones de marco, orientación, cobertura y espaciado,
incluido el mínimo de tres cortes. El relleno o escala de un localizador excluido
no afecta la elegibilidad de remuestreo de los cortes volumétricos.

Las matrices heterogéneas se admiten cuando los cuatro bordes del campo físico
coinciden dentro del menor de 0,001 mm y el 0,1 % del píxel más pequeño.
La orientación también debe coincidir dentro de esa tolerancia en los bordes.
Se proyecta sobre los ejes de cada original y se verifica la huella adquirida
antes de limitar la interpolación a los píxeles de borde. El centro del primer píxel, los cosenos de orientación
y PixelSpacing se interpretan según [DICOM C.7.6.2](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.7.6.2.html).
El destino tiene el máximo de filas y columnas de los originales sobre ese campo;
la interpolación bilineal opera en coordenadas físicas y unidades calibradas,
sin aplicar dos veces RescaleSlope/Intercept. No se añaden cortes en profundidad.
Sólo se prolonga el píxel de borde dentro de su huella de medio píxel. No se
recorta a una intersección ni se rellenan campos ausentes con aire o ceros.

El remuestreo admite escala lineal MONOCHROME2 de un componente. Se rechazan
relleno de píxeles, LUT de modalidad, mapas Real World Value y grupos funcionales
compartidos o por cuadro (incluso en objetos de un solo cuadro), que requerirían
tratamiento adicional. El volumen Float32 adicional se limita a 256 MB y 4096
píxeles por eje del plano; además debe caber en la caché sin desalojar originales.
La preparación cede el hilo entre bloques y comprueba cancelación. Un fallo libera
las imágenes derivadas, incluso si la creación del volumen quedó a medias.

El aviso visible y la etiqueta de captura identifican el volumen remuestreado;
la interpolación no añade detalle adquirido. Original conserva sus píxeles y
geometría. La identidad se verifica para todos los originales antes de reconstruir.
La separación entre cortes admite una desviación de hasta el 2 % con techo de
0,05 mm y rechaza distancias inferiores a 0,01 mm, incluidos los duplicados.

Los límites locales son 1024 instancias, 128 millones de muestras, 256 MB de
originales y 512 MB de caché decodificada por runtime. Se liberan caché, archivos,
motor gráfico y trabajadores al cerrar; cambiar de serie cancela la anterior.
Las series multicuadro se remiten explícitamente al visor externo en esta versión.
La vista y la captura esperan `IMAGE_RENDERED` de cada plano, con cancelación y
tiempo límite. El aviso inicial de `ResizeObserver` no redimensiona un canvas cuyo
tamaño no cambió; así no se habilita la captura antes de terminar el dibujo.
MPR/3D completan un segundo pase de renderizado tras inicializar la textura
compartida del volumen. La prueba con SwiftShader exige contenido y contraste
correctos en los tres planos y conservación de intensidad al remuestrear; no se modifican los originales DICOM.

Se fija Cornerstone **4.22.13**, compatible con Node 22; la serie 5 consultada
introducía un códec que exige Node 24. No modificar el runtime del proyecto para
resolver ese requisito. Los códecs y WASM se sirven desde el propio despliegue.
La autorización de WASM se limita a la respuesta del trabajador DICOM; la CSP del
shell conserva su restricción contra evaluación de código.
Los códecs fijados usan Emscripten/Embind y necesitan generar sus bindings JavaScript;
`unsafe-eval` queda limitado a ese trabajador, sin acceso a red fuera del mismo origen.
La regla del trabajador debe ir después de `/*`: la comprobación del CDN demostró
que la regla general posterior sustituía su CSP. Verificar el encabezado efectivo
del JavaScript publicado y la CSP estricta del HTML al cambiar el despliegue.

## Protocolo MMRAD y límites del servidor

### Visor actual: «Visualizador Universitas» (desde noviembre de 2026)

MMRAD reemplazó el visor HTML5 por **Universitas Visor** («Visor radiológico Universitas para
ClearCanvas PACS»), una aplicación sobre Cornerstone3D en `https://visorammym.mmrad.cl`. La
búsqueda prefiere su enlace del menú de la fila (`…_spage=/portlet_action/examen/abrirestudio
…_idexamen=N`); si no aparece, conserva el enlace del visor anterior y `mmrad-dicom` reconoce ambos.

Recorrido observado el 2026-11-02 y reproducido por `netlify/functions/lib/mmrad-universitas.ts`:

1. Con la sesión RIS, la página `abrirestudio` responde un HTML que solo redirige a un enlace
   corto `https://visorammym.mmrad.cl/s/<código>`. Se exige un único código.
2. El enlace corto responde 303 hacia `/?public=<sesión>` y fija una cookie httpOnly
   `cc_public_share_<sesión>` de unos 10 minutos. Se acepta solo la cookie que nombra esa sesión.
3. `GET /api/public/manifest?session=<sesión>` entrega paciente, estudio y series con sus
   instancias. Sin la cookie responde 401.
4. Cada original: `GET /api/public/wado/<AE>?requestType=WADO&studyUID&seriesUID&objectUID&
contentType=application/dicom&shareSession=<sesión>`, también con la cookie. Las miniaturas
   (`preview=…`) responden 501 y no se usan.

La sesión y la cookie viajan **cifradas** (AES-256-GCM, clave derivada del secreto MMRAD con
separación de dominio) dentro de la capacidad firmada de cada instancia; el navegador no puede
leerlas. La capacidad vence con la cookie (unos 9 minutos). Ninguna cookie RIS viaja al host del
visor. Se mantienen la validación de `PatientID` y de los tres UID de cada original, los límites de
tamaño y las cuotas.

**Renovación silenciosa.** El servidor comprueba primero la firma, el usuario y la forma de la
capacidad, y después su plazo. Solo una capacidad auténtica, del mismo usuario y vencida recibe
`403` con `code: 'ticket-expired'`; una alterada, ajena o de otro usuario conserva su respuesta
`403` sin código. Ante ese código, el visor vuelve a pedir los metadatos del mismo enlace y paciente
(`fetchDicomStudy`, que comprueba otra vez el paciente) y reintenta el corte con la nueva capacidad,
sin aviso. Los cortes que vencen a la vez comparten una sola consulta por estudio abierto, y cada
generación de capacidades se renueva como máximo una vez, lo que respeta la cuota de metadatos
(10/min). Las nuevas capacidades se adoptan solo si el estudio tiene el mismo Study Instance UID, el
mismo paciente y todas las series e instancias ya conocidas; la pantalla sigue mostrando el estudio
original y cada original se valida igual que antes. Si la consulta falla, cambia el estudio o el
paciente, falta un original o la capacidad renovada también aparece vencida, se muestra el error de
siempre («No se pudo obtener el corte. Vuelve a abrir el estudio.»). La serie en curso, los
reintentos, la precarga y la segunda serie de la comparación usan la misma renovación. También
aplica a las capacidades de 30 minutos del visor anterior.

Prueba en vivo del 2026-11-02 con un TC de 5 series: manifiesto 200 y el corte central de cada serie
entregado como DICOM válido con sus tres UID (5/5). No se guardaron imágenes ni identificadores.

**Región de la función.** `visorammym.mmrad.cl` no responde desde Norteamérica, aunque el RIS sí.
El 2026-11-03, cuatro puntos de prueba en EE. UU. y Canadá y una función de Netlify en Ohio agotaron
la espera, mientras que Chile, Brasil y Francia respondieron. Por eso `mmrad-dicom` corre en São Paulo
(`[functions."mmrad-dicom"] region = "gru"` en `netlify.toml`): en una vista previa, Ohio agotó los
8 s tres veces y São Paulo respondió 200 en 0,2 a 0,8 s. Desde el 2026-11-03 la búsqueda (`mmrad-search`) también corre en São Paulo. Sondas temporales en una
vista previa midieron 3 rondas por región. Desde Ohio, el inicio de sesión RIS tomó 2,0–2,3 s y cada
búsqueda unos 400 ms; desde São Paulo, 1,3–1,9 s y unos 300 ms. La consulta de rol a `checkUserRoleSantiago`
(us-central1) sube de unos 65 ms a unos 220 ms, pero la búsqueda de los 10 dígitos alternativos ahorra
alrededor de 1 s y Firestore está en `southamerica-west1`.

**Radiografías demasiado grandes.** Medido el 2026-11-03: las radiografías (DX) llegan como originales
sin comprimir de 23 a 25 MB (Explicit VR Little Endian). La compresión genérica apenas las reduce
(97–98 %). El endpoint WADO de Universitas ignora `Range` y `transferSyntax`, y no admite CORS. Una
respuesta normal de Netlify lleva como máximo unos 4,5 MB binarios, y una en streaming, 20 MB. Por eso
`mmrad-dicom` responde 413 con `code: 'too-large'` y el tamaño cuando MMRAD lo declara, y el visor
pide entonces ese mismo original a la función de Firebase en Santiago (ver «Radiografías completas
desde Santiago»). Los TC (unos 0,5 MB por imagen) no pasan por ella.

Los HAR privados suministrados permitieron reconocer dos flujos: `examenZip`
prepara un archivo ZIP; el visor enumera originales con SockJS/DDP
`GetStudyMetadata`. Un HAR pequeño de preparación no indica el tamaño del estudio
ni contiene necesariamente el ZIP. Esta integración usa los originales del visor,
sin enviar un ZIP completo por una Function.

El `patientId` de los metadatos MMRAD es un ID interno y no se proyecta al RUT.
El contexto solicitado se contrasta con `PatientID` de **cada original DICOM**,
además de los tres UID, antes de decodificar o mostrar cualquier corte. No se usa
la coincidencia de nombres como sustituto de un documento diferente.

`mmrad-dicom` reutiliza la sesión RIS y la autorización Firebase/rol canónica de
`mmrad-search`; no añade credenciales al frontend. El servidor valida el iframe
del visor y cada URL WADO contra destinos institucionales exactos. El destino PACS
anidado sólo se transmite como parámetro al proxy HTTPS del proveedor, nunca se
consulta directamente desde el navegador o la Function. Las cookies RIS sólo
viajan a RIS, sin reenviarse al host del visor.

La página RIS puede incluir un iframe auxiliar antes del visor. Se examinan sus
atributos `src` y se acepta únicamente el origen HTTPS y la ruta de estudio del
visor institucional, sin credenciales, query ni fragmento. La ausencia de un
estudio válido o la presencia de dos estudios distintos se rechaza; no se elige
el primer iframe por posición. La validación de `PatientID` y los tres UID de cada
original sigue siendo obligatoria antes de decodificarlo.

`GetStudyMetadata` entrega `wadouri` como ruta relativa (`/__wado_proxy?...`). Se
resuelve contra el origen fijo del visor antes de validar destino, parámetros y
los tres UID. Una URL absoluta o relativa hacia otro host sigue siendo rechazada.

Las instancias requieren una capacidad HMAC de 30 minutos, ligada al usuario,
estudio, serie y SOP; no admite URLs arbitrarias. Se transporta por POST, sin
identificadores clínicos en la URL de la Function. Abrir el estudio (metadatos) exige
Bearer y rol. Cada imagen exige el token de Firebase del mismo usuario, verificado en la función,
pero no repite la consulta de rol: esa consulta es una llamada a `checkUserRoleSantiago` en southamerica-west1 de
330–500 ms. Una serie de 227 cortes la repetía 227 veces, cerca de la mitad del tiempo de cada
imagen (medido el 2026-11-03). Un rol revocado deja de abrir estudios de inmediato. Los tickets ya
emitidos vencen solos en unos 9 minutos en Universitas, y como máximo en 30. Se usa el secreto MMRAD existente con separación de dominio
para firmar capacidades; no se requiere otra variable de despliegue.

Para un `403 Origin not allowed` en un Deploy Preview, aplicar el
[runbook de orígenes de Functions](../CI_GATES_AND_FAILURE_RUNBOOKS.md#functions-preview-rechazado-por-origen).

El servidor limita a 3,5 MB cada original para respetar el máximo de respuesta
serverless (los mayores, hasta 30 MB, llegan desde Santiago), a 100 series/8000
instancias los metadatos y a 25 s su consulta. Las cuotas de metadatos (10/min) e
imágenes (1500/min) son independientes de la búsqueda RIS existente. Las respuestas
tienen `no-store`; no se registran identificadores, capacidades, cookies, originales
ni metadatos clínicos en telemetría.

### Radiografías completas desde Santiago (desde 2026-11-03)

A pedido del responsable, las radiografías se ven completas en el visor de HHR. Cloud Run admite
respuestas de hasta 32 MiB y Santiago llega a `visorammym.mmrad.cl`.

- **Función:** `mmradDicomSantiago`, HTTP de segunda generación en `southamerica-west1`
  (`functions/lib/mmrad/mmradDicomSantiagoFunction.js`). URL:
  `https://southamerica-west1-<proyecto>.cloudfunctions.net/mmradDicomSantiago`, que la CSP ya admite
  (`https://*.cloudfunctions.net`). Cuenta de servicio Appspot explícita, 1 GiB, 1 CPU, 4 solicitudes
  a la vez, 0 a 10 instancias y 180 s.
- **Qué recibe:** `POST {ticket}` con el Bearer Firebase de la sesión. Verifica el token con el Admin
  SDK y exige los mismos roles que `mmrad-search`, resueltos con la misma lógica que `checkUserRoleSantiago`.
  Solo admite orígenes de HHR (`hhr-hospitalizados.app`, `testinghhr.netlify.app`,
  `hhr-entorno-prueba.netlify.app` y sus deploy previews). Cuota por usuario: 60 originales por
  minuto en cada instancia.
- **Qué acepta:** solo la capacidad de instancia que emitió `mmrad-dicom` para Universitas, del mismo
  usuario y vigente. Firma y sesión sellada usan las mismas claves derivadas de `MMRAD_PASSWORD`
  (`functions/lib/mmrad/mmradInstanceAccess.js`); `mmradDicomTicketParity.test.ts` comprueba que lo
  que emite Netlify se verifica y se abre igual en Firebase, y que lo alterado, vencido, ajeno o del
  visor anterior se rechaza. Una capacidad vencida y auténtica responde `403` con
  `code: 'ticket-expired'`, como en Netlify, y el visor la renueva en silencio.
- **Qué trae:** solo la URL WADO fija del original en `visorammym.mmrad.cl`, con su cookie de sesión,
  sin redirecciones y con 60 s de plazo. Lee como máximo 30 MB, exige la marca `DICM` y responde
  `application/dicom` con `no-store`. No registra capacidades, cookies, sesiones, UID ni excepciones.
- **En el visor:** ante el 413 del puente, `mmradDicomService` pide el original a Santiago con 150 s
  de plazo y el mismo límite de lectura. Un fallo transitorio (429, 5xx, corte de la descarga) se
  reintenta como cualquier corte. Si Santiago rechaza el original o no responde (función ausente, sin
  CORS o sin permiso de invocación), se muestra el mensaje de siempre que remite al botón «MMRAD». La
  precarga no descarga un original que no cabe en su espacio. La verificación de `PatientID` y los
  tres UID de cada original sigue igual.
- **Configuración que exige:** el secreto `MMRAD_PASSWORD` en Secret Manager del proyecto, con el
  mismo valor exacto que en Netlify (sin salto de línea final), acceso de lectura para la cuenta de
  servicio Appspot y permiso de metadatos para la cuenta que despliega. Sin el secreto, el despliegue
  de Functions falla. Al crear la función, el permiso público de invocación lo configura un
  administrador, como en otros endpoints nuevos (ver el encabezado de `deploy-functions.yml`).

### Sesión RIS reutilizada (desde 2026-11-03)

Iniciar sesión en el RIS toma 1,4–2,2 s, y una búsqueda, 0,4–0,6 s. Una sesión sigue siendo válida
para pedidos posteriores. Por eso, cada instancia activa de `mmrad-search` y de `mmrad-dicom` reutiliza
su sesión de la cuenta de servicio hasta 10 minutos (`withMMRADSession`).

- Una página de resultados solo cuenta como sesión viva si trae el formulario de búsqueda
  (`idpaciente`) y no el de inicio de sesión. Una página sin sesión nunca se lee como «sin
  exámenes»: se inicia sesión de nuevo y la consulta se repite una vez.
- En Universitas, si la sesión venció, la página `abrirestudio` no trae el enlace corto, y la
  consulta también se repite.
- Los informes PDF, el comprobante portal y el visor heredado (`loadVendorStudyMetadata`) también
  reutilizan la sesión RIS mediante `withMMRADSession`: cuentan como sesión viva si el PDF trae
  `%PDF-` en los primeros 1024 bytes, si el comprobante HTML no trae `_58_login` y si la página del
  visor trae el `iframe` autorizado (el handshake SockJS queda fuera del reintento de sesión). Un
  PDF que supera el tamaño máximo devuelve 502 sin descartar la sesión.
- Medido con la cuenta de servicio: la segunda búsqueda bajó de 3,2 s a 1,5 s, y la segunda apertura
  de estudio, de 1,6 s a 0,65 s.

### Exámenes registrados con otro dígito verificador (desde 2026-11-03)

MMRAD a veces registra exámenes de un paciente con el mismo número de RUT pero un dígito verificador
mal digitado. El 2026-11-03 se encontraron así dos TC validados de un paciente. Las imágenes también
llevan ese RUT, y el RIS solo encuentra un ID exacto. Por decisión del responsable:

- El visor pide dos cosas a la vez. La búsqueda exacta (`?rut=`) responde en unos 1,5 s. La de los
  otros 10 dígitos verificadores (`?action=check-digit&rut=&name=`) corre en paralelo, en su propia
  instancia de la función y su propia sesión RIS, y sus exámenes se suman a la lista cuando llegan.
  Dentro de esa consulta se buscan **de a uno** (unos 4–5 s en total): varias búsquedas simultáneas en
  una misma sesión del RIS vuelven vacías al azar. En paralelo, hasta el RUT exacto respondió 0 de sus
  2 filas; de a una, todas fueron correctas (medido el 2026-11-03). Una fila se conserva solo si su ID
  tiene ese mismo número, con otro dígito, y si cada palabra del nombre más corto aparece en el otro.
  Ese nombre debe tener al menos dos palabras sin contar partículas como «de», «la» o «del». Un
  pasaporte nunca se lee como RUT, y una fila repetida se muestra una vez. La cuota por IP de
  `mmrad-search` subió de 10 a 20 por minuto porque cada búsqueda ahora son dos pedidos.
- Cada examen así marcado lleva `registered_patient_id` y `registered_patient_name`. La tarjeta y
  el visor muestran el RUT y el nombre con que lo registró MMRAD, para que una persona confirme que
  es el mismo paciente. Si falla
  la búsqueda de alguna variante, `check_digit_search: 'partial'` lo avisa, sin quitar exámenes.
- Para abrir el estudio, el visor envía también `registeredPatientId`. La función lo acepta solo
  si es el mismo número con otro dígito. Cada original debe traer ese ID como `PatientID`, con la
  misma verificación de UID de siempre. La caché de revisión y las capturas siguen usando el RUT
  del censo.
- Conviene pedir igualmente a MMRAD que corrija el registro.

## Verificación y continuidad

Pruebas: `src/tests/netlify/mmradDicom.test.ts`,
`src/tests/functions/mmradDicomSantiagoFunction.test.ts`,
`src/tests/functions/mmradDicomTicketParity.test.ts`,
`src/tests/services/radiology/mmradDicomLargeOriginal.test.ts`,
`src/tests/services/radiology/dicomGeometry.test.ts`,
`src/tests/services/radiology/dicomResampling.test.ts`,
`src/tests/services/radiology/dicomVolume.test.ts`,
`src/tests/services/radiology/dicomSeriesLoader.test.ts`,
`src/tests/services/radiology/saveDicomPng.test.ts`,
`src/tests/services/radiology/dicomMeasurementText.test.ts`,
`src/tests/services/radiology/dicomCalibration.test.ts`,
`src/tests/services/radiology/dicomMeasurementSession.test.ts`,
`src/tests/services/radiology/dicomMeasurementReport.test.ts`,
`src/tests/services/radiology/dicomVolumeEstimates.test.ts`,
`src/tests/services/radiology/dicomStackMeasurement.test.ts`,
`src/tests/features/clinical-library/clinicalFormAnnexes.test.ts` y
`e2e/dicom-viewer.spec.ts`. Los datos DICOM se generan en
`src/tests/fixtures/syntheticDicom.ts`; no proceden de los HAR.

Para la prueba del navegador usar el build E2E y el arnés de preview del repo:

```sh
PLAYWRIGHT_SKIP_PREVIEW_BUILD=1 npx playwright test -c playwright.preview.config.ts e2e/dicom-viewer.spec.ts --project=chromium
```

Esa prueba intercepta la conexión y ejercita el renderer real con imágenes
sintéticas. No acredita una consulta clínica de extremo a extremo al proveedor.
Una comprobación privada adicional recuperó un original MMRAD por HTTPS y verificó
sus tres UID y la presencia de píxeles. Confirmó que el ID del portal es interno.
Eso acredita la descarga directa; no acredita todavía el recorrido completo de un
estudio del proveedor dentro de un despliegue autenticado. Registrar esa prueba
aparte cuando se realice. No publicar HAR ni capturas reales en el repositorio o CI.

### Referencia MPR y presentación 3D

MPR mantiene los planos axial, coronal y sagital ortogonales. Con **Planos vinculados**
y **Punto de referencia**, pulsar un punto alinea los otros planos con la misma posición
física. La rueda y los botones de corte actualizan la referencia compartida. Se puede
mostrar como líneas cruzadas o punto compacto; sus coordenadas son LPS (izquierda,
posterior, superior) en milímetros del marco DICOM, no coordenadas de pantalla.
Mover/zoom cambian la presentación, sin rotar los planos ni alterar la geometría adquirida.

Distancia y ángulo son medidas transitorias en MPR. Se conservan al cambiar de modo o de serie
mientras el visor está abierto, y se eliminan con **Borrar medidas**, desde el panel de medidas
o al cerrar el visor (ver «Mediciones en Original y Comparar»). No se guardan en la historia ni
en telemetría. La captura PNG y la de **Añadir al informe** llevan las medidas visibles sobre la
imagen; la cruz y las líneas de referencia quedan fuera.

**Distancia** mide el segmento arrastrado, desde donde se pulsa hasta donde se suelta, en ese
plano. También admite dos clics. En Cornerstone 4.22 un clic deja una línea pendiente que sigue al
cursor, y el arrastre siguiente solo movía su extremo: medía desde el clic anterior, y en otro
plano no dibujaba nada. `dicomLengthGesture.ts` fija el inicio en el punto pulsado cuando el
arrastre supera la tolerancia de 3 px de Cornerstone, y descarta la línea pendiente si se pulsa
otro plano. Medido con el volumen sintético: un clic seguido de un arrastre de 28,8 mm marcaba
39,9 mm, con el inicio a 83 px del punto pulsado. La geometría no era la causa: sin clic previo
los extremos quedan a menos de 1 px del arrastre con densidad de píxeles 1 y 2, plano ampliado,
pantalla completa y ventana reducida.

3D permite elegir apariencia por modalidad (CT: hueso, tejidos blandos, músculo,
grasa, pulmón; RM: general/T2), ajustar opacidad e iluminación, y desplazar los umbrales
CT en HU. Son funciones de transferencia de intensidad, **no segmentación de órganos**.
El recorte por eje LPS y profundidad permite explorar el interior; puede invertirse
el lado o restablecerse completamente. Solo cambia el actor 3D en memoria: Original,
MPR, los píxeles fuente y las comprobaciones de identidad/geometría se conservan.
Los cambios se reinician al cambiar de modo. Las pruebas automatizadas usan exclusivamente
DICOM sintéticos y comprueban navegación enlazada, contenido renderizado y recuperación.

### Espacio de imagen y controles compactos

El visor ocupa la altura disponible y reserva el espacio restante a los planos.
La identificación del paciente y el selector de serie permanecen visibles. Las
herramientas de medidas, inversión y exportación usan iconos con nombre accesible
y ayuda al pasar el cursor. La información sobre medidas temporales se consulta
en el icono de información. **Ajustes 3D** abre un panel superpuesto de apariencia
y recorte; Escape cierra ese panel antes de cerrar el visor. En pantallas estrechas,
los planos se apilan y se recorren con desplazamiento vertical.

### Carga progresiva y espacio de trabajo

Original abre el corte central verificado sin esperar la serie completa. Una cola de
cuatro trabajadores prioriza el corte solicitado y luego sus vecinos; las peticiones
ya en curso terminan normalmente. El selector conserva todas las posiciones: un corte
pendiente muestra su estado y nunca se sustituye silenciosamente por otro disponible.
Se verifica paciente/Study/Series/SOP antes de decodificar y publicar cada imagen.
MPR y 3D esperan todas las imágenes y mantienen la validación geométrica existente.

La descarga continúa en memoria. Cerrar o cambiar de serie cancela la cola y libera
las imágenes cuando terminan las operaciones en curso. Un fallo de identidad o carga
invalida la sesión; no se reconstruyen volúmenes con huecos. La captura de Original
requiere un corte disponible, conserva su posición dentro de la serie completa y se
cancela si cambia la selección durante la captura. No hay persistencia de imágenes.

Cada plano MPR tiene un botón para ampliarlo y volver a los tres. Las otras vistas
permanecen montadas para conservar la referencia compartida. Pantalla completa usa
la API del navegador y permite volver con su botón o Escape; si el navegador la
rechaza, el visor permanece utilizable en su ventana normal.

### HU y ROI en MPR

**Contraste** activa ventana/nivel por arrastre. **HU** mide un punto y **ROI** permite
arrastrar una elipse con área en mm², promedio y desviación estándar (DE) en HU.
Las anotaciones son temporales: duran mientras el visor está abierto, se eliminan con
«Borrar medidas», desde el panel de medidas o al cerrarlo. Una captura PNG o un anexo
incluye las medidas visibles en ese momento; la captura no guarda las medidas en el visor.

Los controles cuantitativos se habilitan únicamente si todos los cortes volumétricos
son CT clásico monocromático, tienen espaciado físico válido y una conversión lineal
HU confirmada, aplicada por el decodificador con la pendiente/intercepto declarados.
HU puede ser explícito en Rescale Type o implícito únicamente en CT ORIGINAL no
localizador y no multienergía, según [DICOM PS3.3 C.8.2](https://dicom.nema.org/medical/Dicom/current/output/chtml/part03/sect_C.8.2.html).
No se asume HU por la modalidad solamente. Relleno de píxeles, LUT, mapas de valores
reales, grupos funcionales o calibración incompleta deshabilitan estas herramientas.
Las ROI vacías, fuera de imagen o no compatibles no muestran estadísticas inventadas.
En volúmenes remuestreados se mide el volumen interpolado, no los píxeles originales.

### Cine y MP4 local

En Original, Cine / MP4 permite seleccionar un intervalo inclusivo de la serie y
5, 10, 15, 20 o 30 cortes/s. Cine espera cada corte verificado y ralentiza la
reproducción si la descarga/render es más lento: no salta cortes para recuperar
el tiempo. Durante el trabajo se bloquea la interacción con la imagen; cancelar
permite volver a navegar. Cambiar de serie/paciente o cerrar aborta el trabajo.

MP4 se habilita al completar la verificación de toda la serie; cine admite carga
progresiva. MP4 usa H.264/WebCodecs con Mediabunny cargado bajo demanda. Se captura el canvas
de la imagen, con las medidas visibles en ese corte y sin la cruz ni otros overlays del DOM;
las medidas se leen en el cuadro de animación siguiente, cuando Cornerstone ya las redibujó
para ese corte. Se codifica un cuadro por posición con timestamps explícitos,
se valida el conteo y se finaliza antes de ofrecer el archivo. No usa grabación
de pantalla, audio ni servidor externo. Límite de 2048 cuadros y 64 MiB; no se guarda
un archivo parcial. Cambiar el tamaño de la vista durante el proceso exige reiniciarlo.
Si el navegador no codifica H.264 se explica la incompatibilidad, sin renombrar
WebM como MP4. El módulo de medios no forma parte del arranque del visor. Al terminar
o cancelar, Original vuelve al corte que mostraba antes del MP4.

En MPR y 3D, el botón **MP4** de la barra abre el mismo flujo:

- **MPR (barrido):** recorre corte a corte el plano activo (axial, coronal, sagital u
  oblicuo si se rotó) en el intervalo elegido, con los mismos pasos que la rueda. Usa el
  espesor y la proyección actuales (Promedio, MIP o MinIP): con MIP de 10 mm se obtiene el
  «barrido MIP». El panel muestra el plano, la proyección y el corte actual.
- **3D (giro):** gira la cámara 360° (sin repetir el primer cuadro) o un arco de 180°,
  90° o 45° centrado en la vista actual, con 4 a 360 cuadros, sobre el eje vertical u
  horizontal de la pantalla o el eje craneocaudal del paciente. Solo se mueve la cámara:
  apariencia, opacidad, umbral y recorte se conservan.

Cada cuadro espera `IMAGE_RENDERED`. Durante el trabajo se bloquea la interacción con las
vistas. Al terminar, cancelar o cerrar se devuelve la cámara guardada: el corte, la
orientación y el punto de referencia quedan como estaban. Si se pierde el contexto
gráfico a mitad del video, la recuperación restaura la cámara de antes del video.

Opciones comunes: **Secuencia** «Bucle» (inicio a fin) o «Ida y vuelta» (vuelve sin
repetir los extremos, para que el bucle no se detenga); **Velocidad** de 5 a 30 cuadros/s (20 por defecto en Original, MPR y 3D);
**Resolución** «Hasta 720p» (1280×720, por defecto) o «Hasta 1080p» (1920×1080). El cuadro
se ajusta a esa caja sin ampliar la vista, con dimensiones pares; una vista vertical usa
la caja girada. Mediabunny elige el nivel H.264 según tamaño y bitrate (3.1 hasta 720p y
4 hasta 1080p; 4 a 8 Mbps). Si el navegador no codifica 1080p, el video se genera en 720p
y la vista previa lo dice. Para un 1080p real conviene ampliar el plano o usar pantalla
completa antes de generar.

**Perfil anónimo** está activado por defecto (decisión del responsable). Cada cuadro lleva
solo datos no identificables, como el PNG: el corte (`Corte 12/24`) o el plano y la
proyección (`Coronal · MIP · 10 mm · Corte 12/64`, `Volumen 3D`) y las letras LPS en
Original y MPR. Al desactivarlo se agrega arriba a la izquierda el nombre, el RUT y la
fecha del examen. Las mediciones no se graban en el video. En ambos perfiles el archivo
no lleva fecha: Mediabunny 1.61.6 escribe la hora de codificación en los encabezados
`mvhd`, `tkhd` y `mdhd` y no permite omitirla (la 1.65 agrega esa opción), así que el
visor pone esos campos en cero antes de ofrecer el archivo y rechaza uno sin encabezado.
No se actualizó Mediabunny, por lo que el tamaño de los paquetes no cambia.

El video queda temporalmente en memoria con un URL blob revocable. La descarga
se activa cuando la vista previa puede reproducirse, sin aviso ni casilla de revisión.
El perfil anónimo sigue activado por defecto; los originales pueden contener texto
identificable incrustado en píxeles.
Descartar/cambiar/cerrar revoca el URL. El nombre de descarga es genérico
(`secuencia-dicom.mp4`, `barrido-mpr-dicom.mp4`, `giro-3d-dicom.mp4`); no se agregan
identificadores, credenciales ni metadatos clínicos al contenedor.
El MP4 es una copia con contraste fijo y compresión, no sustituye al DICOM.
La CSP permite medios self/blob únicamente para la previsualización local.

### Carga adaptativa y diagnóstico temporal

La sesión mantiene una cola única por índice de corte. El corte solicitado precede
al trabajo pendiente, seguido por vecinos con preferencia en la dirección del
scroll. Las solicitudes ya iniciadas terminan; no se cancelan para desperdiciar
transferencias al desplazarse. No hay peticiones duplicadas para un mismo corte.
Descarga y decodificación tienen capacidad separada: hasta 6 descargas por defecto,
un máximo ajustable entre 1 y 10, y 2 preparaciones simultáneas. Medido desde Chile el 2026-11-03,
Universitas entrega un original TC de 515 KB en unos 440 ms y mantiene ese ritmo hasta con 12 pedidos a
la vez: 7,5 originales/s con 4, 12,3/s con 8 y 16,1/s con 12. La cola de originales
por preparar está acotada; si se llena, deja de aceptar trabajo de fondo.

Ante red interrumpida, timeout, 408, 429, 500, 502, 503 o 504, la concurrencia se
reduce a la mitad (mínimo 1), se aplica una pausa global y se hacen como máximo dos
reintentos automáticos con backoff y jitter. Se respeta Retry-After; pausas superiores
a dos minutos requieren reintento manual, sin adelantar el plazo del servidor.
Ocho descargas correctas permiten recuperar un nivel de concurrencia hasta el límite.
Los errores de identidad, autenticación, estructura, decodificación o límites no se
reintentan: invalidan la sesión. El proxy distingue un original inválido/demasiado
grande (422) de un fallo transitorio de transporte. No se amplían roles ni cuotas.

Tras agotar reintentos transitorios, los cortes verificados siguen navegables.
«Reintentar cortes fallidos» solo vuelve a solicitar los fallidos; no vuelve a cargar
la serie. MPR, 3D y MP4 siguen exigiendo todos los cortes verificados. El cine parcial
requiere un intervalo continuo ya preparado, seleccionado explícitamente; no omite
huecos ni presenta ese intervalo como serie completa. Cerrar o cambiar de serie
aborta red y esperas, y libera los recursos después de drenar decodificaciones.

La caché es exclusiva de la sesión y solo en memoria: originales hasta 256 MiB,
máximo 128 millones de muestras y caché decodificada de Cornerstone de 512 MiB.
No hay persistencia en disco, Service Worker ni caché compartida entre pacientes.
El presupuesto de originales no representa toda la memoria GPU/volumen del navegador.

«Carga y conexión» muestra descargas, preparaciones, disponibilidad, reintentos,
concurrencia efectiva y tiempos sin UID, ticket, paciente, URL ni contenido de imagen.
Las métricas permanecen en memoria y no se envían a analítica ni consola. Son sumas de
trabajos que se solapan, no partes sumables de la duración total. La espera de respuesta
incluye autenticación, proxy y red; la transferencia al navegador se mide después de
las cabeceras. `Server-Timing: upstream;dur=...` mide el tramo MMRAD→proxy completo,
no el procesamiento interno de MMRAD. La preparación incluye espera del decodificador
y decodificación; la construcción del volumen se mide al solicitar MPR/3D. No se
atribuye una lentitud al proveedor ni se promete una aceleración del estudio real sin
medirlo en ese equipo/conexión.

### Controles compactos y precarga del estudio

Ventana, inversión de grises y cine comparten la barra. El icono de actividad abre
las métricas: la velocidad media es bytes recibidos por red / tiempo transcurrido
(MiB/s); reutilizar originales precargados no aumenta ese contador. El contador
principal representa imágenes preparadas. Los detalles separan descarga y preparación.

La cabecera muestra el nombre del paciente seleccionado, cuando está disponible,
su documento y fecha del estudio. El informe disponible se descarga solo al pulsar
su botón, con autenticación, `no-store`, nombre de archivo genérico y cancelación
al cerrar. Los datos de cabecera no se añaden a PNG ni MP4.

Tras completar la serie seleccionada, se precargan las otras series, priorizando
las descritas como AX, axial o transversal; el resto mantiene su orden. Este criterio
solo ordena solicitudes: no determina geometría ni excluye localizadores. La selección
inicial también prioriza las series CT con esas descripciones. Se usa una sola conexión
de fondo, que se cancela y drena al solicitar otra serie; no se crean volúmenes GPU.

Los originales verificados se conservan en una caché de revisión de paciente, solo en
memoria, de hasta 256 MiB compartidos entre estudios. Las claves usan paciente, estudio,
serie e instancia, nunca tickets renovables. Reabrir un estudio vuelve a consultar sus
metadatos autorizados y el cargador vuelve a comprobar cada original antes de mostrarlo.
La caché incluye descargas solicitadas y precargadas, sin consumirlas al leerlas.
Cambiar de paciente, cerrar Radiología/Imagenología o desmontar la revisión la elimina;
cerrar únicamente el visor permite volver a otro estudio del mismo paciente y regresar.

Las descargas solicitadas desalojan los originales menos utilizados al alcanzar el
límite; la precarga no desaloja imágenes y se detiene al llenarse o ante un error.
Los originales desalojados deben descargarse otra vez. Las series multicuadro siguen
requiriendo el visor externo y no se precargan. No hay almacenamiento persistente,
telemetría de contenido ni reutilización entre pacientes.

Con el foco en un plano: arriba/abajo recorre cortes, Re Pág/Av Pág avanza diez,
izquierda/derecha cambia el foco entre los tres planos, y Ctrl/⌘ Z elimina la última
medición de esa serie en la vista actual (Original, MPR o Comparar). El menú Teclado permite
desactivar estos atajos y ofrece el botón equivalente. Los campos de formulario conservan su
manejo de teclado nativo.

### Comparación de series

`Comparar` abre dos paneles cuando la serie principal está completa y verificada.
La opción inicial, `Misma serie · dos ventanas`, comparte los originales y las
imágenes decodificadas: no inicia otra descarga ni otro volumen. Cada panel
conserva su ventana, desplazamiento y zoom durante la navegación. El panel activo
se elige con clic, foco o rueda; las flechas arriba/abajo recorren cortes y las
flechas izquierda/derecha cambian el foco.

La segunda serie pertenece exclusivamente al mismo estudio verificado. Su carga
es progresiva, limitada a dos descargas simultáneas, con los mismos controles de
PatientID, Study/Series/SOP Instance UID, límites de memoria y reintentos del
cargador normal. La precarga especulativa se pausa durante la comparación.
Cambiar la segunda serie cancela y drena sus tareas; cerrar libera sus recursos.
No se persisten imágenes, tickets, posiciones ni preferencias del estudio.

El menú de cadena permite vincular posición (predeterminado), zoom y ventana
(ambos independientes inicialmente). La posición usa ImagePositionPatient,
ImageOrientationPatient, PixelSpacing y FrameOfReferenceUID, nunca el índice de
corte. Se espera a la geometría completa de la segunda serie para evitar elegir
un corte incorrecto durante una descarga parcial. Se rechazan datos incompletos,
marcos distintos, planos no paralelos, localizadores mezclados y posiciones fuera
de la cobertura; los paneles siguen navegables por separado. Esto no registra
estudios ni corrige movimiento del paciente. El zoom vinculado comparte escala
física sin copiar el centro anatómico de la cámara. La ventana entre series exige
TAC con calibración HU válida; la misma serie permite compartirla directamente.

Entre planos no paralelos del mismo marco se dibuja una línea discontinua de
intersección en coordenadas físicas, limitada al rectángulo de la imagen destino.
No se dibujan líneas para planos paralelos o marcos incompatibles. Las vistas MPR
vinculadas existentes continúan disponibles al salir de comparación. La comparación
no incorpora exportaciones combinadas: los controles de captura/cine y privacidad
permanecen en el visor individual.

Validación: geometría sintética (espaciados, orden inverso, matrices, cobertura,
marcos y líneas) y Chromium con dos ventanas sin nuevas solicitudes, navegación
bidireccional por coordenadas, enlace opcional de ventana/zoom, independencia de
marcos incompatibles y rechazo de una segunda serie de otro paciente.

### Mediciones en Original y Comparar

Original y cada panel de Comparar tienen **Distancia**, **Ángulo**,
**Densidad puntual** y ROI **elíptica**, **rectangular** y **circular** (área, promedio, DE,
mínimo y máximo). Son las herramientas de `@cornerstonejs/tools` 4.22.13 con nombres propios
(`dicomStackTools.ts`), para que sus dibujos no se mezclen con los de MPR en el mismo marco de
referencia. En Comparar la herramienta se elige por panel, como ventana, mover y zoom. Distancia
reutiliza `dicomLengthGesture.ts`: tras un clic que dejó una línea pendiente, un arrastre mide
desde donde se pulsó, también entre los dos paneles.

**Densidad.** HU aparece solo en imágenes que pasaron `hasDicomHuCalibration`: TC clásico con
la conversión lineal validada, igual que en MPR, pero imagen por imagen. Además, Cornerstone debe
informar HU. En un TC sin esa calibración la ROI muestra solo el área y «HU no disponible». En RX,
RM y otras modalidades se muestra «valor de píxel», sin unidad; en imágenes en color no se muestra
densidad. La línea **Cursor: … HU** de la barra de medidas da la HU bajo el puntero con las
mismas reglas; en MPR solo con corte fino ortogonal calibrado. Fuera de eso queda vacía. Se vuelve
a leer tras cada imagen dibujada, así que cambiar de corte, mover o ampliar no deja un valor viejo.

**Calibración en radiografías.** Las distancias siguen la clasificación de Cornerstone
(`getPixelSpacingInformation`) para radiografías de proyección. Un proveedor de metadatos de la
sesión (`dicomCalibration.ts`) entrega a Cornerstone ese espaciado y su etiqueta:

| Datos del original                                                          | Etiqueta de Cornerstone | Se muestra                                               |
| --------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------- |
| Imager Pixel Spacing con factor de magnificación (ERMF) o distancias fuente | ERMF                    | mm (en paciente, ERMF), espaciado dividido por el factor |
| Pixel Spacing menor que Imager Pixel Spacing, o calibración GEOMETRY        | ERMF                    | mm (en paciente, ERMF)                                   |
| Calibración FIDUCIAL                                                        | Calibrated              | mm (calibrada con referencia)                            |
| Solo Imager Pixel Spacing                                                   | Proj                    | mm (en detector)                                         |
| Solo Pixel Spacing                                                          | Unknown                 | mm (calibración no declarada)                            |
| Sin espaciado                                                               | —                       | px (sin calibrar)                                        |

TC y RM conservan su Pixel Spacing, sin etiqueta. Nunca se presentan píxeles como milímetros.

**Panel de medidas.** El botón con el número de medidas lista cada una con su serie, corte y
valor, de todas las series y vistas. Un clic lleva a su serie, a Original o MPR y a su corte;
en Comparar, al panel que la muestra. Cada medida se borra por separado o todas juntas.
**Copiar medidas** copia texto plano en español, una línea por corte, por ejemplo
«TC tórax, serie 3, corte 87: distancia 12,4 mm; ROI 35 UH (DE 8), área 1,2 cm²». Lleva solo el
nombre del examen, la serie, el corte y los valores: ningún identificador del paciente. Si el
navegador no permite copiar, el texto queda seleccionable en el panel.

**Volumen estimado.** Dos calculadoras, rotuladas como estimación y con su fórmula a la vista:
ABC/2 para hemorragia intracerebral (A diámetro mayor, B perpendicular en el mismo corte,
C = cortes con hemorragia × intervalo entre cortes) y elipsoide π/6·a·b·c con tres diámetros
ortogonales, que pueden medirse en MPR. Los diámetros se escriben o se toman de una distancia
medida en TC o RM; las distancias de radiografías no se ofrecen. El intervalo se propone desde
Image Position/Orientation de la serie abierta y se puede corregir; si los cortes no son
equidistantes, lo ingresa el usuario. Se avisa si A y B no están
en el mismo corte o no son perpendiculares (±15°). No reemplaza la volumetría.

**Duración.** Las medidas viven en la memoria del visor abierto (`dicomMeasurementStore.ts`):
se conservan al cambiar de serie, de modo, al entrar y salir de Comparar y tras una recuperación
gráfica, y desaparecen al cerrar el visor. No van a storage, preferencias, MMRAD ni telemetría.
Al volver a una serie, cada dibujo reaparece cuando su corte se vuelve a cargar y verificar.
**Borrar medidas** y Ctrl/⌘ Z actúan sobre la serie y vista actuales; el panel puede borrarlas
todas. Las medidas visibles se incluyen en PNG, anexos y MP4 (cine de Original y barrido MPR;
el giro 3D no tiene medidas). Si el navegador no permite dibujarlas, la captura o el cuadro
sale sin ellas en vez de fallar.

Cada canvas se redimensiona si su panel cambió de tamaño mientras cargaba la primera imagen.
Antes, un canvas estirado por CSS deformaba la imagen y las distancias medidas sobre ella.

### MPR oblicuo y espesor

El menú contextual «Reconstrucción MPR» activa los tiradores de rotación de las
líneas, conservando su intersección en coordenadas LPS. «Punto» sigue sirviendo
para trasladar la referencia; durante la rotación se usan líneas completas.
Cada pane identifica si su orientación es oblicua y actualiza las letras LPS.

El espesor se expresa como anchura **total** en milímetros (0: corte fino;
0,5–50 mm: promedio, MIP o MinIP), centrada en cada plano. Core 4.22 define
sus clipping planes como focalPoint ± slabThickness: se entrega la mitad del
valor de interfaz. Las proyecciones reutilizan el volumen en GPU sin nuevas
transferencias. «Parcial» indica que la franja solicitada excede el volumen en
el centro del plano; fuera de los límites adquiridos no se inventan muestras.
La cobertura puede variar hacia los bordes de un plano oblicuo.

Se conserva la validación física de `planDicomVolume`: marco compartido,
orientación ortonormal y consistente, espaciado positivo uniforme, ausencia de
cortes duplicados/huecos/desplazamiento lateral, y campo físico equivalente
para matrices heterogéneas. Una serie rechazada no obtiene controles ni una
reconstrucción aparentemente válida. No se añade corrección de gantry tilt.

Distancias y ángulos son medidas del plano central en espacio físico. HU y ROI
se bloquean y sus anotaciones se ocultan mientras exista un plano oblicuo o
una proyección con espesor: las estadísticas actuales de Cornerstone no son
estadísticas de una proyección ni de una elipse oblicua. Las anotaciones no se
borran y reaparecen al volver a corte fino ortogonal. Restablecer MPR recupera
orientaciones y espesor iniciales; el contraste se conserva. Las capturas
incluyen el modo/espesor y condición oblicua, sin incorporar las mediciones.
Datos y herramientas son transitorios; no cambian la verificación del paciente
ni se persisten datos adicionales. La prueba automatizada usa solo DICOM sintético.

### Continuidad y recursos gráficos

El motor ContextPool usa un contexto WebGL por motor (máximo dos mientras se compara),
en lugar de reservar siete por motor. El cierre destruye VTK y libera explícitamente
su contexto. Antes de quitar un grupo del registro se deshabilitan sus herramientas,
para retirar sus listeners y observadores. La rotación 3D utiliza el observador de tamaño
del visor, que conserva la posición, en lugar del observador de TrackballRotate 4.22
que recentra la cámara y puede afectar a un grupo posterior con el mismo identificador.
La comparación libera también su referencia al cerrarse. Las imágenes
verificadas y el volumen siguen perteneciendo a la sesión y se liberan al cerrarla.

La pérdida del contexto del canvas **offscreen**, distinto de los canvases 2D visibles,
activa una recuperación acotada a dos intentos por sesión gráfica. Se oculta la imagen
invalidada, se cancela cine/exportación y se reconstruye el motor reutilizando los datos
en memoria. La textura GPU anterior se libera con su render window y todos los cortes
se marcan para subirlos de nuevo desde la caché, sin transferencia de red.
Se restauran cámara, ventana y corte; en MPR también orientación, espesor
e intersección. La recuperación no cambia paciente, estudio ni validaciones geométricas.
Si falla, queda un error explícito y la imagen oculta. No hay bucles de reintentos.
Las mediciones temporales se retiran al reconstruir sus herramientas y vuelven a dibujarse desde
la memoria del visor; no se guardan.

La cámara y ventana de cada modo se conservan sólo durante esa serie. Nada de esta
continuidad se escribe en storage ni se envía a telemetría. Al cerrar o cambiar de
serie se retiran listeners, observadores y tareas pendientes. La exportación necesita
una nueva ejecución después de una pérdida gráfica; no continúa con cuadros obsoletos.

La prueba sintética de estabilidad provoca pérdidas de contexto, alterna seis veces
Original/MPR/3D/comparación, verifica posiciones y descargas únicas, mide heap tras GC
y comprueba cero contextos del visor activos tras cerrar. El límite de crecimiento es
32 MiB para ese fixture, y de la segunda a la sexta vuelta cada vuelta suma menos de 512 KiB;
no constituye una garantía de memoria para estudios reales.

Al cambiar de modo, el visor retira los viewports anteriores con `disableElement` antes de
`setViewports` (`removeDicomViewports`). En Cornerstone 4.22, `setViewports` conserva los
renderizadores VTK reemplazados, y su mapeador de volumen no libera al borrarse las texturas
de color, opacidad y contorno; sin este paso cada vuelta 3D/Original/Comparar/MPR retenía
~1 MB y un dibujo más lento hasta cerrar el visor (medido en 40 vueltas, 2026-11-15).

### Medición de arranque y fases de descarga (2026-10-18)

Al abrir explícitamente el visor, el código del motor gráfico se solicita en paralelo con los metadatos. Importar el módulo no inicia un runtime ni descarga imágenes: esas acciones siguen dependiendo de la identidad verificada del estudio. Se conserva el manejo de error al cargar el runtime y no se precarga desde el censo.

`Server-Timing` entrega únicamente duraciones numéricas: `auth` (autenticación/autorización del servidor), `upstream_headers` (espera de cabeceras MMRAD), `upstream_body` (lectura del cuerpo MMRAD) y `upstream` (total de esa solicitud a MMRAD). El panel muestra sus acumulados en el detalle existente. `upstream` incluye las dos subfases: no deben sumarse otra vez. Los acumulados de solicitudes concurrentes tampoco equivalen al tiempo de pared ni permiten atribuir todo el tiempo de respuesta a MMRAD. No se registran identidades, tickets, URLs de estudios, credenciales ni cuerpos clínicos.

El tiempo de serie queda fijado cuando todos los cortes están preparados. Revisar una serie ya cargada no reduce artificialmente su velocidad media. Esta velocidad incluye la espera y preparación del recorrido de carga; no representa exclusivamente el ancho de banda de la conexión.

#### Experimento sintético reproducible

Mac16,12, 24 GiB RAM, Node 22, Chromium headless con SwiftShader; build de producción, contexto nuevo por repetición, una suite a la vez. No se certifica rendimiento de GPU real ni se considera una medición de MMRAD. Fixture de 24 cortes con un corte JPEG2000 decodificado por el worker real. Se imponen 1500 ms a los metadatos, 1500 ms al módulo runtime y 100 ms a cada respuesta DICOM. Se conservan las mismas condiciones antes/después; no se controló el resto de la actividad del equipo. Tres repeticiones por versión.

| Métrica desde «Ver DICOM»                         | Antes, ms        | Después, ms      | Mediana antes → después |
| ------------------------------------------------- | ---------------- | ---------------- | ----------------------- |
| Primera vista utilizable (control PNG habilitado) | 5576, 5785, 4871 | 3848, 3953, 3870 | 5576 → 3870 (-30,6 %)   |
| Primera solicitud de imagen                       | 4060, 4254, 4201 | 2626, 2923, 2669 | 4201 → 2669 (-36,5 %)   |
| Serie preparada (MPR habilitado)                  | 5594, 5800, 5251 | 3864, 3969, 3886 | 5594 → 3886 (-30,5 %)   |

La prueba observa que el módulo empieza a solicitarse antes de terminar los metadatos, que ninguna instancia se solicita antes de recibirlos y que las 24 instancias se solicitan una sola vez. No mide velocidad sostenida del servidor: el beneficio observado procede del solapamiento durante arranque en frío; con el motor ya en caché se espera un beneficio mucho menor.

Repetir sobre el build actual:

```sh
DICOM_LOAD_BENCHMARK=1 npx playwright test -c playwright.preview.config.ts e2e/dicom-viewer.spec.ts --project=chromium --grep 'measures cold DICOM' --repeat-each=3
```

La prueba normal también queda en CI; la variable solo habilita la salida numérica del fixture sintético. Para una comparación real se requiere que el usuario seleccione/verifique el paciente y el mismo estudio, igual serie y límite de conexiones. Comparar primer corte, tiempo final, bytes transferidos, reintentos y fases del servidor; separar apertura fría, reapertura y datos reutilizados. No usar HAR, grabación ni capturas clínicas como artefactos. Aún no se atribuye una mejora cuantitativa a MMRAD real.

### Menús e informe dentro del visor

Pulsar fuera de un menú de herramientas lo cierra, tanto en Original como en MPR, 3D
y Comparar. Los controles internos conservan el menú abierto; Escape sigue cerrándolo.
El botón «Informe» abre el PDF original en un diálogo dentro de la pantalla, también
en pantalla completa, con las opciones de impresión del navegador y descarga explícita.
La consulta conserva autenticación, `no-store`, validación de PDF y cancelación al cerrar.
Cerrar el informe libera su URL temporal y vuelve al visor.
