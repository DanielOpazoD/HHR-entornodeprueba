# Red de acceso a HHR en pruebas

El filtro se ejecuta en Netlify antes de servir la aplicación. Configurar las variables en el ámbito de Functions del sitio de pruebas, incluidos los contextos de preview. Mantener el inventario real fuera de Git, del bundle y de las variables VITE.

| Variable         | Valor                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------- |
| HHR_NETWORK_MODE | `audit` registra solo la decisión, `enforce` bloquea, `off` desactiva explícitamente. |
| HHR_ALLOWED_IPS  | IP públicas exactas separadas por comas, por ejemplo `192.0.2.10,2001:db8::1`.        |

Sin `HHR_NETWORK_MODE` el filtro comienza en OFF y deja pasar la solicitud sin consultar el inventario. Un modo vacío o desconocido y una lista ausente o inválida en `audit` o `enforce` devuelven 403. Tras activar el filtro, proteger la variable de modo frente a eliminaciones accidentales. El filtro rechaza IP privadas, locales, de loopback y de NAT compartido. Validar en un deploy aislado con datos sintéticos antes de activar. Usar una salida institucional confirmada por TI y una IP pública verificada por cada conexión externa. Para IP dinámica, usar una VPN con salida fija y acceso individual. Revisar periódicamente la titularidad, vigencia y revocación.

Probar desde dos redes el inicio, los recursos estáticos, las rutas API y las funciones de Netlify. Repetir con cabeceras de proxy manipuladas. Comprobar las URL de preview y las rutas con caché. El filtro usa [la IP de conexión de Netlify](https://docs.netlify.com/build/edge-functions/api/) y [la declaración global de rutas](https://docs.netlify.com/build/edge-functions/declarations/).

Una salida compartida cubre todos los equipos que pasan por ella. Para identificar al equipo se requiere una credencial individual. Los endpoints directos de Firebase, las descargas por enlace y los datos locales requieren controles propios. Para revertir el filtro, restaurar la configuración previa desde el panel de Netlify y verificar la propagación.
