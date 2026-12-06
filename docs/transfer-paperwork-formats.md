# Formularios de traslado por destino

El Censo abre los documentos desde **Trasladar → Preparar formularios**. Preparación,
revisión documental, registro de envío y confirmación del egreso siguen siendo acciones
separadas. El borrador pertenece al episodio clínico y se conserva al registrar el traslado.

## Formatos incorporados

| Destino                                 | Documentos                                          | Formato de descarga | Referencia de correspondencia HHR                                          |
| --------------------------------------- | --------------------------------------------------- | ------------------- | -------------------------------------------------------------------------- |
| Hospital del Salvador                   | IAAS, encuesta COVID, ambulancia, solicitud de cama | XLSX y DOCX         | 25 de noviembre de 2026; comparación IAAS del 4 de noviembre               |
| Instituto Nacional del Tórax            | Solicitud de cama, IAAS, ambulancia                 | DOCX, PDF, DOCX     | Formatos vacíos del 2 de diciembre de 2026; ambulancia del 23 de noviembre |
| Hospital Dr. Luis Calvo Mackenna        | Solicitud de cama, IAAS                             | DOCX y XLSX         | 1 de diciembre de 2026; comparación con agosto y marzo                     |
| Instituto de Neurocirugía               | Solicitud de cama, IAAS e instructivo               | DOCX                | 18 de octubre y 9 de abril de 2026                                         |
| Hospital de Urgencia Asistencia Pública | Antecedentes IAAS de la red SSMC y directorio       | PDF, dos páginas    | Formato vacío recibido el 27 de agosto de 2026                             |

Luis Tisné queda fuera de esta ampliación. La coincidencia de destinos usa nombres y
abreviaturas explícitos; un hospital desconocido no recibe plantillas de otro centro.

La planilla IAAS enviada en los casos de Calvo Mackenna lleva membrete de Salvador.
Se conserva el archivo recibido y el panel lo advierte; no se presenta como un formato
oficial exclusivo de Calvo Mackenna. El directorio de la segunda página de HUAP se conserva
como parte del original, sin convertir sus contactos en valores automáticos.

## Fidelidad del documento

Se rellenan las plantillas originales: logos, fuentes, estilos, tablas, márgenes, tamaños
de papel y áreas de impresión. Las cartas usan el original de cada destino. En los PDF
se conserva el contenido gráfico original y se añaden respuestas en las casillas originales;
no se reconstruye el formulario en HTML ni se reemplaza por un resumen. La capa interactiva
vacía de INT se retira para evitar que oculte las respuestas impresas. HUAP conserva sus
fuentes originales y añade Calibri embebida para las respuestas con caracteres españoles.

El exportador PDF rechaza texto que no cabe en la casilla o caracteres no disponibles,
sin truncar datos ni reducir la tipografía. HUAP dispone de un resumen de diagnóstico para
el formulario; el diagnóstico completo del Censo permanece intacto. Word y Excel conservan
su edición nativa y deben imprimirse desde esos archivos, con su configuración de página.

Los adjuntos clínicos originales permanecen fuera del repositorio. Las plantillas nuevas
eliminan identificadores, respuestas, fechas y responsables de los casos usados como ejemplo,
además de propiedades personales y vínculos externos. Las pruebas usan pacientes ficticios.

## Datos compartidos y administración

- Nombre, identificación, diagnóstico, ingreso, fecha del Censo y destino proceden del
  episodio correspondiente. Se reutilizan respuestas comunes entre sus documentos.
- Las fechas de colonización/infección y las casillas Sí/No de INT se guardan por separado;
  cambiar de destino no convierte ni sobrescribe esas respuestas distintas.
- Las respuestas clínicas no confirmadas se muestran como **Por aclarar**. No se transforman
  automáticamente en «No» ni se memorizan como constantes para pacientes posteriores.
- Los detalles condicionales se conservan en el borrador, pero no se exportan cuando su
  pregunta principal deja de aplicarse. Solo los documentos afectados pierden su revisión.
- Administración puede ocultar campos opcionales y fijar texto institucional permitido.
  Identidad, datos importados protegidos y campos obligatorios no se pueden ocultar.
- **Usar datos institucionales sugeridos** prepara cambios sin publicarlos. Incluye datos
  repetidos de HHR, como Hospitalizados, sus contactos institucionales y Gestión de Camas.
  Los nombres personales, respuestas clínicas y fechas requieren confirmación individual.
- **Guardar configuración** publica en Firebase. Enfermería recibe la revisión completa en
  otra sesión del Censo, sin depender del almacenamiento local del equipo administrador.

## Persistencia y reglas

La configuración publicada sigue en
`hospitals/{hospitalId}/settings/transferPaperworkPolicy`. Para respetar el límite de
expresiones de Firestore, cada publicación valida primero cinco documentos inmutables bajo
`versions/{validationId}/destinations/{packId}` en solicitudes separadas. El cambio atómico
de revisión en la raíz exige que todos existan, coincidan exactamente y pertenezcan al mismo
administrador y revisión. Una publicación incompleta no aparece en el Censo. Una revisión
desactualizada no sustituye la configuración vigente. Solo administración puede escribir.

Las reglas validan las listas de campos, el tipo y longitud del texto institucional, y
prohíben fijar datos clínicos. El cliente conserva compatibilidad con la configuración
anterior de Salvador y usa el protocolo de publicación nuevo para los cinco destinos.

## Comprobaciones

Pruebas de generación de todos los formatos, conservación de páginas y contenido gráfico
PDF, glifos españoles, desbordes, campos condicionales, sugerencias y revisión del borrador.
Pruebas de reglas con configuración completa de los cinco destinos, rechazos de enfermería,
publicación incompleta, revisión anterior, datos clínicos fijos y valores malformados.
Renderizado visual con datos ficticios y comprobación de estilos, logos y geometría de impresión.
Prueba del Censo con el módulo activado y desactivado; prueba de administración y enfermería
en navegadores independientes contra Auth y Firestore emulados.
