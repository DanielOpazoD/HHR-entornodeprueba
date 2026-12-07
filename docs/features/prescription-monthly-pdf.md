# PDF mensual de recetas

El visor de recetas permite imprimir en PDF todas las recetas disponibles del mes seleccionado, desde el primer dia del mes hasta el ultimo dia con respaldo cargado.

## Niveles de calidad de imagen

- Media: usa la imagen original. Es el valor predeterminado.
- Reducida: baja el peso manteniendo buena legibilidad.
- Compacta: aplica mas compresion y suele ser la recomendada para meses completos.
- Baja: busca maximo ahorro de tamano; revisar legibilidad antes de archivar o compartir.

Los niveles reducida, compacta y baja pasan por la Cloud Function `prescriptionImageProxySantiago` (`functions/lib/prescriptions/prescriptionImageProxySantiagoFunction.js`), que descarga la imagen autorizada de Firebase Storage y genera un JPEG optimizado. Si la optimización falla, el proxy devuelve la imagen original para no romper la impresión.

Cuando ocurre ese fallback, el visor muestra una advertencia no bloqueante, por ejemplo: `1 imagen se imprimirá en calidad original por error de optimización.` El PDF se sigue generando.

El navegador prepara las imágenes optimizadas con un límite de concurrencia y timeout por imagen. Si el proxy demora demasiado, esa receta cae a imagen original y suma a la misma advertencia no bloqueante.

La última configuración usada se guarda localmente en el navegador: recetas por página, color/B/N y calidad. Esto solo afecta la próxima impresión en ese equipo.
