# Laboratorio de planchado

Inicia el laboratorio con `npm run iron:lab` y abre `http://127.0.0.1:4387`. La simulaciÃ³n es el modo inicial. Los resultados se guardan en `ingest/iron-lab/simulacion/` del checkout principal y el laboratorio funciona sin credenciales.

1. AÃ±ade las fotos de **Ajuste** y reserva unas diez fotos distintas en **ValidaciÃ³n**. Puedes seleccionar JPEG, PNG o WebP. Adjunta un recorte WebP o PNG con transparencia para evaluar el modo protegido.
2. Selecciona hasta cinco fotos del mismo grupo. El **Prompt actual** corresponde al de captura. Puedes editar el **Prompt revisado** y la guÃ­a de **Planchado protegido**. Cuando una foto tiene un recorte adjunto, los tres mÃ©todos usan ese recorte como referencia.
3. Inicia la tanda, abre la comparaciÃ³n para acercar logos, texto y huecos, y califica cada resultado. Puedes volver a evaluar una foto con otra versiÃ³n del prompt. Un fallo individual queda registrado y se puede reintentar en una tanda posterior.
4. Guarda un mÃ©todo y prompt con algÃºn resultado aprobado y ejecÃºtalo con las fotos reservadas. La elecciÃ³n queda fijada al iniciar la primera tanda de validaciÃ³n. Descarga el informe JSON con fotos, versiones, resultados, veredictos y gasto estimado.

Para simular un fallo individual, aÃ±ade una foto con un nombre que empiece por `falla-` y selecciÃ³nala junto con otras fotos en la misma tanda.

## Evaluar con Gemini

Usa `--live` solo cuando tengas la clave y hayas decidido el presupuesto. La clave se lee del entorno o de `.env.local` o `.env` del checkout principal. Define el tope y los costos estimados por llamada en USD. En PowerShell usa `npm.cmd` para pasar argumentos al script.

```powershell
npm.cmd run iron:lab -- --live --budget-usd <tope> --image-usd <generacion> --detection-usd <deteccion>
```

Cuando hay un recorte, junto a cada resultado quedan la imagen que devolviÃ³ Gemini (`.guide.jpg`) y, en modo protegido, las zonas detectadas (`.boxes.json`), para ajustar la mezcla sin volver a pagar.

## CÃ³mo plancha el modo protegido

Gemini devuelve una foto planchada (la guÃ­a), pero no se usa su tela. `src/lib/retouch/lightGain.ts` compara la guÃ­a con el recorte y mide cuÃ¡nta luz sobra o falta en cada arruga (una banda de unos 4 px, mucho mÃ¡s ancha que la trama). Ese factor suave multiplica los pÃ­xeles **originales**, igual en rojo, verde y azul. Por eso la trama, el color y el desgaste son los de la foto y no aparecen parches.

No se toca nada en estas zonas: las cajas que detectÃ³ el modelo (logos, texto, manchas, huecos), un margen junto a la silueta, los bordes semitransparentes y donde la guÃ­a cambiÃ³ el color de la tela. Un pÃ­xel nunca gana ni pierde mÃ¡s de Ã—1,8 / Ã—0,55 de luz. Los tests estÃ¡n en `src/lib/retouch/protectedIron.test.ts`.

LÃ­mites: lo que el detector no vea solo lo protegen la regla de color y ese tope, de modo que un hueco que Gemini borrara se aclararÃ­a, pero no desaparecerÃ­a. Las arrugas muy profundas se atenÃºan, no se eliminan. Se validÃ³ con cinco prendas de la tanda 2 y cuatro mÃ¡s reservadas (1639, 1600, 1588, 1675): logos, bordes y zonas detectadas quedaron idÃ©nticos. En tela roja muy saturada (1588) los pliegues grandes pueden dejar lÃ­neas rojo oscuro, porque H solo mueve luz y no corrige el color de la sombra. Las fotos de mÃ¡s de 9 millones de pÃ­xeles se rechazan.

### Intensidades, ajuste personalizado y zonas a mano

`applyProtectedIron` acepta un ajuste (`src/lib/retouch/tuning.ts`): un nombre de preset o números propios.

| | `standard` (por defecto) | `strong` (reintento) | rango del personalizado |
|---|---|---|---|
| Luz máxima por arruga (`limit`) | 0,6 → ×1,8 / ×0,55 | 1,0 → ×2,7 / ×0,37 | 0,2 a 1,2 |
| Color: empieza a proteger / protege del todo (`chromaFade`) | 0,05 / 0,12 | 0,12 / 0,30 | 0,02–0,2 / 0,05–0,4 (la segunda al menos 0,02 mayor) |
| Margen junto a la silueta (`edgeMargin`, px) | 14 | 6 | 2 a 30 |

`strong` deja pasar más luz, confía más en el color de la guía y llega más cerca de la silueta. Las cajas detectadas, la transparencia, los bordes suaves y el marco siguen intactos (hay tests), pero **la regla de color es más laxa**: una mancha que Gemini hubiera repintado y que el detector no viera se corrige con más facilidad. En 1588 deja los pliegues rojos más vivos que `standard`. Los rangos del personalizado se validan: no se puede aflojar más allá de ellos.

**Zonas a mano.** Además de las cajas del modelo, se pueden marcar rectángulos que no se tocan (`[ymin, xmin, ymax, xmax]` de 0 a 1000 sobre el recorte, hasta 20). Sirven para un hueco o una mancha que el detector no vio: quedan byte a byte iguales, con la misma rampa suave alrededor que las cajas del modelo.

**Laboratorio (sin costo).** En el inspector de un resultado protegido terminado aparece «Ajuste manual»: eliges base (Estándar, Strong o Personalizado), mueves los números, dibujas zonas arrastrando sobre la imagen (rojas: las del modelo; verdes: las tuyas) y pulsas «Aplicar sin costo». Se vuelve a planchar con la guía de Gemini que ya se guardó, así que no llama a Gemini (unos 3 s). El resultado queda en `<id>.tune.webp` junto a su ajuste `<id>.tune.json`, con un enlace para descargarlo. Solo funciona con corridas hechas desde que el laboratorio guarda la guía y las cajas. Cambiar el **prompt** sí cuesta una generación nueva: se hace con una tanda nueva, como siempre.

**Ruta de la app.** `POST /api/admin/retouch` acepta `strength` (`standard`, `strong` o `custom`, por defecto `standard`), `custom` (los cuatro números) y `zones`. Cada llamada **sí** genera con Gemini otra vez, porque la app todavía no guarda la guía ni las cajas; cuando S6 las guarde (dos archivos por foto), el ajuste podrá repetirse gratis como en el laboratorio. No hay interfaz todavía: la conectará S6. El planchado directo de Gemini (modos `current` y `revised` del laboratorio) sigue solo en el laboratorio, porque su imagen no trae transparencia y cambia logos y textos pequeños (adidas «SPORTSWEAR», The North Face).
Cada foto protegida reserva el costo de una generaciÃ³n mÃ¡s una detecciÃ³n. Los cargos reservados se mantienen cuando una ejecuciÃ³n falla o se interrumpe. El tope limita el gasto estimado en el laboratorio. Consulta el cargo real en Gemini. Los resultados reales se guardan en `ingest/iron-lab/real/`.
