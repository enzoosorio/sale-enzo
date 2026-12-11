# Laboratorio de planchado

Inicia el laboratorio con `npm run iron:lab` y abre `http://127.0.0.1:4387`. La simulación es el modo inicial. Los resultados se guardan en `ingest/iron-lab/simulacion/` del checkout principal y el laboratorio funciona sin credenciales.

1. Añade las fotos de **Ajuste** y reserva unas diez fotos distintas en **Validación**. Puedes seleccionar JPEG, PNG o WebP. Adjunta un recorte WebP o PNG con transparencia para evaluar el modo protegido.
2. Selecciona hasta cinco fotos del mismo grupo. El **Prompt actual** corresponde al de captura. Puedes editar el **Prompt revisado** y la guía de **Planchado protegido**. Cuando una foto tiene un recorte adjunto, los tres métodos usan ese recorte como referencia.
3. Inicia la tanda, abre la comparación para acercar logos, texto y huecos, y califica cada resultado. Puedes volver a evaluar una foto con otra versión del prompt. Un fallo individual queda registrado y se puede reintentar en una tanda posterior.
4. Guarda un método y prompt con algún resultado aprobado y ejecútalo con las fotos reservadas. La elección queda fijada al iniciar la primera tanda de validación. Descarga el informe JSON con fotos, versiones, resultados, veredictos y gasto estimado.

Para simular un fallo individual, añade una foto con un nombre que empiece por `falla-` y selecciónala junto con otras fotos en la misma tanda.

## Evaluar con Gemini

Usa `--live` solo cuando tengas la clave y hayas decidido el presupuesto. La clave se lee del entorno o de `.env.local` o `.env` del checkout principal. Define el tope y los costos estimados por llamada en USD. En PowerShell usa `npm.cmd` para pasar argumentos al script.

```powershell
npm.cmd run iron:lab -- --live --budget-usd <tope> --image-usd <generacion> --detection-usd <deteccion>
```

Cuando hay un recorte, junto a cada resultado quedan la imagen que devolvió Gemini (`.guide.jpg`) y, en modo protegido, las zonas detectadas (`.boxes.json`), para ajustar la mezcla sin volver a pagar.

## Cómo plancha el modo protegido

Gemini devuelve una foto planchada (la guía), pero no se usa su tela. `src/lib/retouch/lightGain.ts` compara la guía con el recorte y mide cuánta luz sobra o falta en cada arruga (una banda de unos 4 px, mucho más ancha que la trama). Ese factor suave multiplica los píxeles **originales**, igual en rojo, verde y azul. Por eso la trama, el color y el desgaste son los de la foto y no aparecen parches.

No se toca nada en estas zonas: las cajas que detectó el modelo (logos, texto, manchas, huecos), un margen junto a la silueta, los bordes semitransparentes y donde la guía cambió el color de la tela. Un píxel nunca gana ni pierde más de ×1,8 / ×0,55 de luz. Los tests están en `src/lib/retouch/protectedIron.test.ts`.

Límites: lo que el detector no vea solo lo protegen la regla de color y ese tope, de modo que un hueco que Gemini borrara se aclararía, pero no desaparecería. Las arrugas muy profundas se atenúan, no se eliminan. Se validó con cinco prendas de la tanda 2. Las fotos de más de 9 millones de píxeles se rechazan.

Cada foto protegida reserva el costo de una generación más una detección. Los cargos reservados se mantienen cuando una ejecución falla o se interrumpe. El tope limita el gasto estimado en el laboratorio. Consulta el cargo real en Gemini. Los resultados reales se guardan en `ingest/iron-lab/real/`.
