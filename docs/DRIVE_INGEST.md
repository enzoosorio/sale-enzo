# Preparar un lote de Drive

Deja el ZIP en `ingest/inbox/` del checkout principal. El comando prepara las fotos de forma local y deja el ZIP disponible con los originales. También acepta una carpeta de fotos.

```sh
npm run ingest:prepare -- ingest/inbox/fotos-diciembre.zip
```

Desde un worktree pasa la ruta absoluta del ZIP. En PowerShell, usa `npm.cmd run ingest:prepare --% -- RUTA_DEL_ZIP`.

- `ingest/fotos-diciembre/inventario.json` resume formatos, dimensiones por orientación, fechas disponibles y errores.
- `ingest/fotos-diciembre/contactos.html` abre las miniaturas por orden de captura. Puedes abrir cada copia a tamaño completo.
- `manifest.json` registra las huellas del archivo original y de su copia JPEG, el nombre en la fuente, la fecha EXIF cuando existe y la descripción. Los JPEG quedan orientados para revisión y sueltos en `sin-asignar/` hasta el agrupado. El ZIP conserva los HEIC originales.

## Describir y agrupar

Con la autorización para usar OpenAI, pasa `--describe 5` para empezar con hasta cinco solicitudes. Sube el máximo para continuar con el resto. El comando usa `OPENAI_API_KEY` y `OPENAI_VISION_MODEL` del entorno o del checkout principal. Envía una copia reducida por solicitud y guarda el estado por huella antes de continuar. Si una solicitud falla, la foto queda visible con su error y fuera del cobro automático de otro intento.

Cuando estén registradas las descripciones, ejecuta el mismo comando con `--group`. Las propuestas quedan en `prendas/NNN-nombre/`. Las fotos ambiguas y las que tuvieron errores quedan en `sin-asignar/`. La hoja indica coincidencias dudosas y prendas a las que les falta la foto de detalle que exige el análisis.

El agrupado supone que **cada prenda se fotografía de corrido, empezando por el frente**:

- Cada foto se une al frente anterior si pasaron como máximo 120 segundos desde la última foto de esa prenda.
- No se une si la descripción lo contradice: otra marca, otra clase de prenda (arriba, abajo, medias) o un color cálido frente a uno frío. Los primeros planos cambian el tono, así que gris, azul o negro no cuentan como contradicción.
- Una foto que rompe el orden solo se asigna si los rasgos señalan una única prenda. Si no, queda en `sin-asignar/`.
- Una espalda lisa o una etiqueta descrita como "frente" se queda con la prenda anterior, con un aviso en la hoja.

El agrupado se aplica una sola vez por lote. Las descripciones ya guardadas no se vuelven a pedir.

Para corregir un grupo, mueve los archivos entre carpetas. Para corregir un rol, usa `front.jpg`, `back.jpg`, `detail.jpg`, `label.jpg` o `defect.jpg`. Vuelve a ejecutar el comando inicial para actualizar la hoja y el manifest según las ubicaciones actuales. Los cambios manuales se conservan.

## Importar a revisión

Revisa las carpetas en `prendas/` y ejecuta la previsualización. Usa el nombre del lote o una ruta absoluta.

```sh
npm run ingest:import -- fotos-diciembre --dry-run --limit 3
```

La previsualización imprime el borrador propuesto, el nombre sugerido, los roles y el tratamiento de cada foto. Necesita frente y detalle para habilitar el análisis. Las fotos en `sin-asignar/` se quedan en disco. Una foto con nombre libre dentro de una prenda sigue en esa prenda, con la casilla sin asignar.

Cuando hayas confirmado las carpetas y el entorno de destino, usa `--apply` con la misma selección. Puedes seleccionar carpetas concretas repitiendo `--folder <carpeta>`. El comando lee las credenciales R2 y la cuenta de administrador del procesador S2. Usa `--env-file <ruta>` para cargar el archivo del entorno de prueba. En PowerShell puedes usar `npm.cmd run ingest:import --% -- fotos-diciembre --dry-run --limit 3`.

- **Subida.** Cada carpeta crea un borrador en **Por revisar**. Las fotos quedan en el bucket privado de originales y pendientes en la cola de S2. Ejecuta `npm run photos:process` en el mismo entorno para procesarlas con BiRefNet Lite.
- **Análisis.** Agrega `--analyze` a `--apply` para analizar los borradores que ya tienen frente y detalle. Usa el mismo análisis del Admin y puede generar cargos de OpenAI. Un borrador sin el detalle queda en revisión.
- **Reintentos.** Ejecuta el mismo comando para retomar una subida incompleta. La huella del conjunto de archivos evita duplicar el borrador y se conservan los originales ya registrados. Los nombres y posiciones asignados en la primera reserva se conservan en los reintentos. Cambiar el conjunto de archivos genera otra huella.
- **Revisión.** Abre `/admin/staging`. El nombre de respaldo se ofrece para aceptar en el paso **Producto**. La publicación requiere que se registren todos los originales y que se procese la cola.
