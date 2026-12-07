# `src/features/cudyr`

## Propósito

Feature de categorización CUDYR para enfermería, con vista web, exportación y soporte de impresión/PDF para entrega de turno nocturno.

## Carpetas

- `components/`, `hooks/`, `controllers/`: pantallas, estado React y decisiones de la vista.
- `report/`: lectura del período, control diario, exclusiones, diagnóstico y corrección del administrador.
- `export/`: Excel esencial que se descarga desde la vista CUDYR, con las hojas de la fuente Eloísa.
- `indicator/`: indicador compacto del censo y su acumulado anual.
- `recovery/`: recuperación mensual y su planilla.
- `reconciliation/`: conciliación histórica y revisión de vínculos.

Lo que también usan otras áreas o el servidor se queda en `src/services/cudyr`: el parser que
compila Functions (`cudyrSourceServerEntry.ts` y lo que importa), el Excel del explorador con su
cargador y su modelo (los usa también el respaldo mensual), la cola del archivo (Eloísa) y el resumen de la entrega.

## Contratos relevantes

- `cudyrUpdatedAt`
  Último timestamp persistido cuando se modifica un puntaje CUDYR principal o de cuna RN.

## Regla de presentación del tiempo CUDYR

- La web muestra `Últ. mod.` usando `cudyrUpdatedAt`.
- La web muestra además `cudyrUpdatedBy`; al completarse, conserva responsable y hora de cierre.
- El PDF de entrega de turno nocturno debe usar la fecha/hora fija de aplicación del instrumento nocturno (`día siguiente, 01:00`).
- La tabla CUDYR incluida al final de la entrega de turno nocturna debe respetar la misma elegibilidad clínica, excluir cálculos para filas bloqueadas y reflejar también cunas RN elegibles.
- El formateo horario compartido se resuelve vía `formatClinicalClock` en `src/utils/clinicalTimeFormat.ts` y `formatDateTimeCL` en `src/utils/dateDisplayUtils.ts`.

## Regla de elegibilidad nocturna

- El instrumento nocturno usa como referencia fija las `01:00` del día siguiente al `record.date`.
- Solo se categoriza a pacientes con al menos `8` horas de hospitalización a ese corte.
- Ingresos del mismo `record.date` sin `admissionTime` se consideran elegibles por supuesto clínico conservador.
- Ingresos del día siguiente (`X + 1`) se bloquean para CUDYR aunque no exista `admissionTime`.
- Pacientes excluidos siguen visibles en la tabla, pero con nombre bloqueado y puntajes de solo lectura.

## Regla de edición

- Ya no existe botón manual de `Bloqueado/Desbloqueado` en la UI CUDYR.
- El CUDYR pertenece a la fecha de inicio del turno noche: turno del día `D` va de `20:00 D` a `08:00 D + 1`.
- Una medición realizada durante la madrugada o mañana siguiente (`00:00`–`11:59`, incluido el horario diferido de `08:00` a `11:59` de matronas o enfermería) se persiste en el registro `D` (`X-1`), aunque una sincronización diferida se ejecute después o con el censo `D + 1` visible.
- Eloísa es la fuente autoritativa del CUDYR importado: una sincronización reemplaza una copia histórica antigua o mal fechada; no se limita a completar casillas vacías.
- HHR permite completar durante `D + 1` la sincronización pendiente del registro `D`; la hora de sincronización no cambia la fecha dueña.
- La fecha dueña viaja en la mutación (`shiftDate = record.date`) y nunca se recalcula desde la hora posterior de sincronización.
- Cuando todos los pacientes elegibles tienen sus 14 campos, el CUDYR queda cerrado y enfermería pasa a solo lectura.
- El controlador de mutación y los invariantes de conflicto impiden que una pestaña antigua de enfermería modifique o reabra un CUDYR ya cerrado.
- Un CUDYR completado no se corrige desde la grilla habitual; cualquier recuperación excepcional debe usar el flujo administrativo auditado de versiones.

## Visor del instrumento

- `Ver Instrumento CUDYR` abre el PDF dentro de un visor modal interno.
- No debe abrirse en una ventana externa salvo que cambie explícitamente el contrato de UX.

## Exportación contextual del explorador

- **Excel para Estadística** es el perfil habitual: detalle de 30 columnas, nombre
  completo, cama en una celda y fecha/hora de ingreso y alta real unificadas. Las
  horas desconocidas se indican, nunca se completan con medianoche.
- Conserva autor del CUDYR, sincronizador, fechas de evaluación y captura, egreso
  del sistema y alta física como hechos separados. Los instantes se presentan en
  Rapa Nui; el perfil de auditoría conserva los valores ISO originales.
- **Excel de auditoría** conserva las 54 columnas originales y todas las hojas de
  versiones, capturas, contextos, asignaciones, movimientos, ítems y correcciones.
- Ambos usan el mismo dataset y los mismos resúmenes mensual/diarios, con exclusión
  diaria de cunas/CMA y medias/intermedias independientes de UPC. Los filtros web
  no reducen el período exportado.
- El respaldo mensual sigue siendo consultivo. En Estadística usa 10 columnas y
  referencias legibles hacia Archivos complementarios; en Auditoría conserva sus
  22 columnas y huellas/IDs. Las versiones nunca se suman al resumen principal.
- Exportar no sincroniza Eloísa ni modifica los registros guardados en HHR.

## Conciliación histórica en lectura

El explorador incluye una sección plegable para inventariar HHR y cotejar una versión
mensual de categorización y altas administrativas locales. La selección se descarta
al cambiar sesión/período; no modifica registros, elegibilidad, totales ni Excel.
Los estados se resuelven en `cudyrMonthlyComparison`, sin vinculación clínica implícita
por RUT o categoría. Ver [flujo y bloques](../../../docs/features/cudyr/CUDYR_HISTORICAL_RECONCILIATION.md).

## Indicador compacto del censo

- El selector ofrece meses desde agosto de 2026 hasta el mes actual de Rapa Nui.
  Cambiarlo no cambia el día del censo. El mes del censo vuelve a seleccionarse al
  cambiar de mes en la navegación principal.
- Reutiliza `useCudyrReport`: copia de sesión y datos guardados en Firebase, sin
  consultar Eloísa. Los meses oficiales usan la proyección mensual ya guardada.
- El acumulado anual suma CUDYR registrados y pacientes-día elegibles del año
  hasta el mes elegido. Es una tasa ponderada, no el promedio de porcentajes.
  En 2026 empieza en agosto; el período y los conteos se consultan al pasar sobre el acumulado.
- Se conservan las exclusiones de días actuales y ventanas de aplicación abiertas.
  Un mes que falta leer impide mostrar el porcentaje anual; copias sin verificar
  conservan una indicación compacta de lectura local. El resumen no añade etiquetas de provisionalidad.
- Se lee primero el mes elegido y como máximo un mes adicional en segundo plano;
  los lectores cargados permanecen montados al recorrer el historial.
