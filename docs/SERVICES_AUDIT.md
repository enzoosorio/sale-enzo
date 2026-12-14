# Auditoría de servicios de sale-enzo (solo lectura)

Fecha: 3 de diciembre de 2026 · Producción: `https://sale-enzo.vercel.app` · Código: `master` en `f47eb07`; mientras se auditaba, otra sesión confirmó el arreglo del worker (`889e12b`). El 404 del worker anotado abajo es anterior a verificar ese arreglo en producción.

La auditoría no modificó código, base de datos, cron, storage ni paneles, y no hizo llamadas de IA de pago. **Después**, a pedido del dueño, se actualizaron los modelos de OpenAI en el código local: ver la sección 6c. Las secciones 1 a 6b describen el estado anterior a ese cambio.

## 0. Resumen

- **Servicios realmente en uso:** Supabase (base, Auth, Storage antiguo, Realtime, pg_cron), Cloudflare R2 (configurado, todavía vacío), Vercel, OpenAI, Gemini (solo planchado), IMG.LY (modelo de fondo, en el navegador) y enlaces de WhatsApp.
- **Inactivos:** Mercado Pago, Replicate, PhotoRoom, Apify, endpoint de conciliación de pagos. No hay Edge Functions ni webhooks de base de datos.
- **El cron hoy no hace nada útil:** 0 pedidos, 0 reservas y 0 opciones de entrega. Ejecutó 91 967 veces desde el 30 de septiembre y ya ocupa 16 MB de los 33 MB de la base.
- **No está confirmado que el cron evite la pausa de Supabase.** La documentación oficial habla de actividad de usuario y no menciona pg_cron.
- **Urgente:** OpenAI marca como obsoletos `gpt-4o-mini` (la instantánea `gpt-4o-mini-2024-07-18` se apaga el **14 de enero de 2027**) y `gpt-4o-transcribe` (**26 de febrero de 2027**). **El código local ya usa sus reemplazos (sección 6c); producción no, hasta desplegar y revisar las variables de Vercel.**
- **Otros hallazgos:** los inicios de sesión anónimos están desactivados en el Supabase remoto (el carrito de invitado no puede funcionar), 4 tablas sin RLS, y si el plan de Vercel es Hobby no permite uso comercial.

## 1. Cómo se comprobó

| Fuente | Qué se hizo |
|---|---|
| Código y migraciones | CodeGraph, búsquedas y lectura |
| Base remota | Solo `SELECT`, con `supabase db query --linked` (ejecutado desde una carpeta temporal). Para conectarse, el CLI prepara su propio rol temporal (`Initialising login role`); es el único efecto fuera de las lecturas |
| Supabase CLI | `functions list`, `backups list`; endpoint público `/auth/v1/settings` |
| R2 | Listado de objetos y preflight CORS (`OPTIONS`) |
| Producción | `GET /home`, `GET /workers/image-worker.js`, `POST` sin datos ni credenciales a `/api/checkout` (503) y `/api/payments/reconcile` (401) |
| Precios y límites | Páginas oficiales leídas hoy (enlaces al final). Las marcadas "(resumen)" salieron de un resumen de una página truncada: confírmalas |

**No se vieron los paneles** de Supabase, Cloudflare ni Vercel. Lo que depende de ellos está en la sección 8.

## 2. El cron, en sencillo

### Qué es

Un temporizador **dentro de la base de datos** (extensión `pg_cron`). Cada minuto ejecuta una función que busca pedidos con pago pendiente cuya reserva de 15 minutos venció, y los cancela.

| Dato | Valor (leído de `cron.job`) |
|---|---|
| Creado en | `supabase/migrations/20260926000001_checkout_hardening.sql:347-355` |
| Nombre / id | `release-expired-reservations` / 1, activo, usuario `postgres` |
| Frecuencia | `* * * * *` (cada minuto, 1 440 al día) |
| Orden | `SELECT public.release_expired_reservations()` |
| Función | Mismo archivo, líneas 206-219. El cuerpo desplegado coincide. (Hubo una primera versión en `20260925000001_checkout.sql:208-220`, reemplazada) |

### Qué hace la función

1. Recorre `orders` con `status = 'pending'`, pago no completado y `reservation_expires_at <= now()` (con `FOR UPDATE SKIP LOCKED`).
2. Por cada uno llama a `_release_order` (líneas 64-75): marca el pedido `cancelled`, pasa sus filas de `item_reservations` de `active` a `released` y sube el contador en `cart_signals` de los carritos que tienen esas prendas, para que Realtime les avise.
3. Devuelve cuántos pedidos canceló.

Tablas que toca: `orders`, `item_reservations`, `cart_signals` (y lee `shopping_cart_items`). **Nunca toca `product_items`.**

### Quién crea reservas

- Solo `prepare_checkout`, llamada desde `POST /api/checkout` (`src/app/api/checkout/route.ts:17`).
- Con Mercado Pago apagado, esa ruta responde 503 antes de llegar a la base (comprobado en producción).
- La función SQL sigue disponible para cualquier usuario con sesión que la llame directamente, pero exige una opción de entrega activa y hay **0**. Si creas una, ese camino se abre aunque Mercado Pago siga apagado.
- La venta por WhatsApp (`admin_record_whatsapp_sale`) **no crea reservas**: crea el pedido ya pagado y descuenta stock.

### ¿Sirve de algo hoy?

**No.** Hay 0 pedidos y 0 reservas, así que siempre cancela cero.

Incluso con pagos activos, no es lo que impide la doble venta: el checkout y el carrito ya ignoran las reservas vencidas (`expires_at > now()`). El cron solo limpia estados (pedidos que quedarían "pendientes" en el panel) y empuja el aviso en vivo a otros carritos.

### Qué significa `completed: 1 row`

Que el `SELECT` devolvió **una fila**: la que contiene el resultado de la función (hoy, el número 0). No significa que se modificara una fila. Las 91 967 ejecuciones registradas terminaron `succeeded` con `1 row`.

### El ítem `reserved` que no se libera

Ítem `0f6073c5-f72f-4b4e-8d3c-e25e3b684489` (S/ 120, stock 1, creado el 9 de febrero de 2026): 0 reservas, 0 líneas de pedido, en 0 carritos.

- Su estado vive en `product_items.status`, una **etiqueta manual** (el formulario de admin permite elegir "Reservado").
- El cron trabaja sobre `item_reservations` y pedidos pendientes. No hay nada de eso asociado y la función nunca cambia `product_items.status`.
- Es anterior al sistema de checkout (25 de septiembre), así que viene de carga manual o de datos antiguos.
- Efecto: se muestra en la tienda y en la búsqueda, pero no se puede añadir al carrito ni registrar como venta por WhatsApp (ambos exigen `available`).
- Arreglo: cambiar su estado desde la edición del producto en el admin.

### ¿Evita que Supabase pause el proyecto?

| | |
|---|---|
| **Confirmado (documentación)** | Solo se pausan proyectos Free con poca actividad en 7 días. La guía habla de "user database activity" y "user queries". El FAQ dice que abrir el panel o enviar peticiones reales desde tu app cuenta, y que unas pocas al día suelen bastar, sin garantía. Avisan por correo ~1 semana antes. Un proyecto pausado se puede restaurar hasta 1 año. Pro nunca se pausa por inactividad |
| **No dice** | Ninguna página oficial consultada afirma ni niega que los jobs internos de pg_cron cuenten |
| **Observado en tu base** | Postgres no se reinicia desde el 24 de septiembre 20:39 UTC, y el cron no tiene huecos de más de 10 minutos desde que existe (30 de septiembre 17:44 UTC). O sea, no hubo pausa en ese periodo |
| **Por qué no prueba nada** | También hubo tráfico real: desde el 24 de septiembre, unas 5 600 consultas de los roles de la API (`anon` 1 708, `authenticated` 1 190, `service_role` 802, `authenticator` 1 902), que incluyen pruebas de desarrollo y de QA. El cron, en cambio, corre como `postgres` desde dentro. No se puede separar qué mantuvo vivo el proyecto |
| **Suposición** | Por la redacción "actividad de usuario", es probable que el cron **no** cuente. Trátalo como no fiable para eso |

### Crecimiento de `cron.job_run_details`

Cada ejecución deja una fila y **Supabase no las borra solo**, ni siquiera al quitar el job.

| Frecuencia | Filas/día | Crecimiento aproximado (a ~180 bytes/fila) |
|---|---|---|
| Cada minuto (hoy) | 1 440 | ~260 KB/día, ~95 MB/año. El límite Free de 500 MB se alcanzaría en unos 5 años solo con esto |
| Cada 15 minutos | 96 | ~6 MB/año |
| Cada 15 min + borrar lo de más de 7 días | 96 | Deja de crecer (el espacio ya reservado se reutiliza) |

Además, cada ejecución deja dos líneas en los logs de Postgres, que tapan lo importante.

### Recomendación: bajar a cada 15 minutos y añadir limpieza

| Opción | Consecuencias |
|---|---|
| Mantener cada minuto | Ningún beneficio hoy; historial y logs creciendo |
| **Cada 15 min + limpieza (recomendada)** | Con pagos activos, un pedido vencido tardaría hasta ~30 min desde su creación en verse cancelado. No permite doble venta. Si el cron sí contara como actividad, seguiría habiendo 96 ejecuciones al día |
| Quitarlo | Sin efecto hoy. Si activas Mercado Pago y olvidas reponerlo: pedidos "pendientes" acumulados y sin aviso en vivo (salvo que programes `/api/payments/reconcile`, que también llama a la función). Si el cron fuera lo que evita la pausa (no confirmado), perderías eso |

Contra la pausa: no dependas del cron. Haz que haya peticiones reales cada día (visitas, o un monitor externo que consulte la base a través de la API), vigila el correo de aviso o pasa a Pro.

SQL para aplicarlo **tú**, si lo aceptas (modifica la base; no se ejecutó):

```sql
-- Bajar la frecuencia (mismo nombre = actualiza el job)
select cron.schedule('release-expired-reservations', '*/15 * * * *',
  'SELECT public.release_expired_reservations()');

-- Limpieza diaria del historial
select cron.schedule('delete-job-run-details', '0 3 * * *',
  $$delete from cron.job_run_details where coalesce(end_time, start_time) < now() - interval '7 days'$$);

-- Alternativa: quitar el job
-- select cron.unschedule('release-expired-reservations');
```

Borrar filas libera espacio para reutilizar; el tamaño en disco puede no bajar de inmediato. La migración seguirá diciendo "cada minuto": conviene reflejar el cambio en una migración nueva.

Consultas de solo lectura para revisarlo tú:

```sql
select jobid, jobname, schedule, command, active from cron.job;
select status, return_message, count(*), min(start_time), max(start_time)
from cron.job_run_details group by 1, 2;
select pg_size_pretty(pg_total_relation_size('cron.job_run_details'));
```

## 3. Supabase

Proyecto `hdbhvgxogazmawphpcnj`, región `sa-east-1`. Sin respaldos ni PITR (`backups list`), coherente con **plan Free** (deducción: confirma en Billing).

Límites Free: 500 MB de base (usas 33 MB), 1 GB de archivos (usas ~5,2 MB), 5 GB de salida, 50 000 usuarios activos/mes, 500 000 invocaciones de Edge Functions, 200 conexiones Realtime, 2 proyectos activos, **sin respaldos automáticos**, pausa por inactividad. Pro: desde US$25/mes.

| Subservicio | Para qué | Dónde | Estado y comprobación | Si se apaga | Recomendación |
|---|---|---|---|---|---|
| Base Postgres | Catálogo, usuarios, carritos, pedidos, staging, perfiles de búsqueda | `src/utils/supabase/*`, `supabase/migrations` | ✅ Activa. 86 productos, 86 ítems, 15 perfiles, 6 borradores, 0 pedidos | Todo el sitio | Mantener. Hacer volcados manuales (`docs/DATABASE_RECOVERY.md`) |
| Auth · correo | Registro e inicio de sesión | `src/actions/register.ts`, `login.ts`, `app/auth/callback` | ✅ Habilitado, registro abierto, exige confirmar correo. 4 usuarios (1 admin según QA) | Nadie entra, tampoco al admin | Mantener. Revisar SMTP (abajo) |
| Auth · Google | Entrar con Google | `login.ts:125-146`, páginas de login y registro | ✅ Habilitado; último uso 30 sep | Los usuarios de Google no entran | Mantener |
| Auth · Facebook | Entrar con Facebook | Los mismos | 🟡 Habilitado; 1 identidad, último uso 31 ene. No probado | Esa cuenta no entra por ahí; el botón fallaría | Quitar (botón y proveedor) si no lo quieres mantener |
| Auth · anónimo | Carrito de invitado | `src/app/api/cart/route.ts:19-27` | 🔴 **Desactivado en remoto** (`anonymous_users: false`). `config.toml` local lo tiene activo | Ya está apagado: un invitado que pulse "Añadir al carrito" debería recibir "No se pudo iniciar el carrito" (deducido; no se pulsó) | Decidir: activarlo (con CAPTCHA y limpieza; límite 30/hora por IP) u ocultar el carrito mientras vendas por WhatsApp |
| Auth · correo saliente | Confirmación y recuperación | Panel de Supabase (no está en el código) | ❓ No se pudo ver si hay SMTP propio | Sin correos no se confirman cuentas nuevas | **Revisar:** el SMTP por defecto solo envía a miembros del equipo y a 2 correos/hora |
| Storage `variant-images` | Fotos antiguas | Ver sección 4 | ✅ 16 objetos, 5,3 MB, última subida 11 feb. Lectura pública; escritura solo admin | Se rompen 4 fotos principales y 10 de galería | Mantener hasta migrar a R2 (`npm run migrate:r2`), luego quitar |
| Storage `subcategory-images` | Nada | `src/actions/subcategoryImages.ts` | ⚫ 0 objetos. El código apunta a una tabla `subcategory_images` que **no existe**, y el componente no se usa | Nada | Quitar bucket y código |
| Storage `category-images` | Imágenes de categoría desde el admin | `src/actions/categoryImages.ts:21`, `CategoryImageManager.tsx` | 🔴 El bucket **no existe**; la tabla `category_images` tiene 0 filas. Subir fallaría (deducido) | Ya no funciona. La tienda usa imágenes estáticas del repo (`src/lib/categories.ts`) | Quitar la pantalla o migrarla a R2 |
| RPCs | Lógica en la base | Ver lista abajo | ✅ Presentes | Catálogo, búsqueda, carrito, admin | Mantener; `get_products_for_grid` (v1) y `handle_new_auth_user` no se usan |
| Realtime | Actualizar el carrito en vivo | `src/components/cart/useCart.ts:34-36` | ✅ Publica `shopping_carts` y `cart_signals`; 0 carritos | El carrito se actualiza solo al recargar | Mantener (gratis a este volumen) |
| pg_cron | La sección 2 | | ✅ Activo | | Bajar frecuencia |
| Triggers | `on_auth_user_created` → perfil en `users`; `on_auth_user_email_verified`; `updated_at` en perfiles y staging; `shopping_carts_signal` | Migraciones | ✅ Presentes | Sin el primero, un registro nuevo no tendría perfil | Mantener |
| Event trigger `ensure_rls` | Activa RLS en tablas nuevas de `public` | `rls_auto_enable` | ✅ Presente | Tablas nuevas sin protección | Mantener |
| Webhooks de base | — | — | ⚫ No hay (`supabase_functions` y `pg_net` ausentes) | — | — |
| Edge Functions | — | No existe `supabase/functions` | ⚫ **Ninguna desplegada** (`functions list` → vacío). `edge_runtime` en `config.toml` solo afecta al entorno local | — | — |
| CLI / entorno local | Desarrollo y pruebas | `supabase/config.toml`, `scripts/restore-supabase-snapshot.ps1` | Solo desarrollo (requiere Docker) | Nada en producción | Mantener |

**RPCs que usa el código:** `is_admin`, `get_category_filters_payload`, `get_products_for_grid_v2`, `search_products_hybrid`, `cart_snapshot`, `cart_change`, `cart_merge_verified`, `prepare_checkout`, `order_by_token`, `settle_payment`, `release_expired_reservations`, `admin_record_whatsapp_sale`, `admin_transition_order`.

**Extensiones:** `pg_cron`, `vector` (búsqueda semántica), `pg_trgm` y `unaccent` (búsqueda por texto), `uuid-ossp`, `pgcrypto`, `pg_stat_statements`, `supabase_vault`, `pg_graphql` (el código no usa GraphQL), `plpgsql`.

**RLS desactivado** (confirmado hoy): `variant_colors`, `variant_color_categories`, `user_features`, `user_interactions`. El detalle del riesgo está en `docs/QA_PIPELINE_REPORT.md` §6.

## 4. Imágenes: R2 y Supabase

### Reparto actual

| Origen | Cantidad | Comprobación |
|---|---|---|
| R2 `sale-enzo-originals` (privado) | **0 objetos** | Listado hoy |
| R2 `sale-enzo-media` (público) | **0 objetos** | Listado hoy |
| Supabase `variant-images` | 16 objetos; referenciados por 4 `product_variants.main_img_url` y 10 `variant_images.image_url` | SQL |
| Enlaces a Pexels | 71 imágenes principales | SQL |
| Enlaces a Unsplash | 11 imágenes principales | SQL |
| Archivos del repo (`public/`) | Imágenes de categorías y de interfaz | Código |
| Avatares de Google y Facebook | 2 enlaces externos en `users.avatar_url` | SQL |

R2 es el destino previsto, pero **hoy no sirve ninguna imagen**.

**Quién lee `variant-images`:** todo lo que muestre `main_img_url` o `variant_images` (listados, detalle, búsqueda, carrito, pedidos nuevos como copia de la URL); `next.config.ts:27-32` y `src/lib/images/media.ts:21-26` autorizan ese host; `src/lib/storage/variantImages.ts:41-58` borra objetos antiguos; `scripts/migrate-storage-to-r2.ts` y `copy-supabase-storage.mjs` los copian.

### Qué va a cada bucket de R2

| Bucket | Prefijos (`src/lib/storage/keys.ts`) | Quién escribe |
|---|---|---|
| originals (privado, URL firmada) | `originals/{categoría}/{sku}/{n}.jpg` | Captura en el celular |
| media (público) | `cutout/`, `web/`, `ironed/`, `ironed-web/` | Captura y planchado |
| media | `variants/{variantId}/…` | Formulario manual de admin y `/admin/images` |
| media | `seed/products/…` | `scripts/seed-r2-media.ts` (no cargado en esta base) |

| | |
|---|---|
| Dónde en el código | `src/lib/r2.ts`, `/api/admin/r2/{presign,original,download}`, `/api/admin/retouch` |
| Estado | 🟡 Credenciales válidas, buckets vacíos. **CORS ya responde 204** para producción (en el informe QA anterior daba 403). Escritura no probada |
| Dominio público | `*.r2.dev`. Cloudflare lo limita en velocidad y lo declara solo para desarrollo |
| Plan gratuito | 10 GB-mes, 1 M operaciones clase A, 10 M clase B, salida gratis. Después US$0,015/GB-mes |
| Si se apaga | No se puede capturar ni subir fotos; desaparecerían las futuras fotos propias |
| Recomendación | **Mantener**; poner dominio propio antes de lanzar |

El token no permite listar otros buckets de la cuenta (`AccessDenied`): revisa en el panel si hay más.

## 5. Resto de servicios

| Servicio | Para qué | Dónde en el código | Estado y comprobación | Costo / límite | Si se apaga | Recomendación |
|---|---|---|---|---|---|---|
| **Vercel** (hosting) | Sitio y API | `next.config.ts`; no hay `vercel.json` ni `.vercel/` | ✅ `/home` 200. Cabecera `gru1::iad1`: borde en São Paulo, función aparentemente en EE. UU. este, lejos de la base | Hobby: 100 GB de transferencia, 1 M invocaciones, 4 h de CPU activa, 5 000 transformaciones de imagen/mes, funciones hasta 300 s. **Los términos limitan Hobby a uso personal o no comercial** | Se cae el sitio | Mantener. Confirmar plan: para vender necesitas Pro u otro hosting. Valorar la región `gru1` para las funciones |
| Vercel Cron | — | No definido | ⚫ Sin crons en el repo | Hobby: mínimo una vez al día | — | No hace falta hoy |
| Variables en Vercel | Configuración de producción | | ❓ No vistas | | | Revisar (sección 8) |
| **OpenAI** | Visión, dictado, extracción, verificación web, textos, embeddings | Sección 6 | ✅ Clave y modelos válidos (QA). Ninguna llamada de pago hecha | `gpt-4o-mini` US$0,15 / 0,60 por 1M tokens; `gpt-4o-transcribe` US$0,006/min; `text-embedding-3-small` US$0,02/1M; búsqueda web US$10/1000 llamadas + 8 000 tokens de entrada por llamada (~US$0,011) | Captura con IA, publicación en búsqueda y búsqueda semántica | Cambiar de modelos antes del 14 ene 2027 (opciones en 6b) |
| **Gemini** | Planchado de fotos | `src/lib/retouch/gemini.ts`, `/api/admin/retouch` | 🟡 Clave y modelo `gemini-nano-banana-2.1` válidos (QA); nunca generó imagen aquí | ~US$0,034 por imagen 1K (resumen). Los modelos de imagen no tienen nivel gratuito: requiere facturación | Sin planchado; lo demás sigue | Mantener |
| **Replicate** | Respaldo para quitar fondo y "rehacer recorte" | `src/lib/bg/replicateServer.ts`, `/api/admin/bg`, `src/lib/bg/types.ts:17` | ⚫ Token vacío en local → la ruta responde 501. Vercel no visto | Pago por uso (según tiempo o salida) | Ya está apagado. El botón de rehacer recorte, que usa solo Replicate (según QA), falla | **Quitar** (decidido): dejar variables vacías y, en un cambio aparte, eliminar ruta y botón |
| **PhotoRoom** | Alternativa de planchado | `src/lib/retouch/photoroom.ts` | ⚫ Clave vacía; `RETOUCH_PROVIDER=gemini` | US$0,10 por imagen (Image Editing, plan mensual) | Nada | **Quitar** |
| **IMG.LY** (`@imgly/background-removal` 1.7.0) | Quitar fondo en el dispositivo | `src/lib/bg/imgly.ts`, worker de captura | 🔴 El worker sigue en 404 en producción (otra sesión lo está arreglando) | Gratis bajo **AGPL-3.0** (otra licencia se negocia con IMG.LY). El modelo se descarga de `staticimgly.com/@imgly/background-removal-data/…` | Sin recorte, y sin Replicate no queda alternativa | Mantener solo en el admin; tener presente la AGPL. Riesgo: dependes de su CDN |
| **Mercado Pago** | Pago en línea | `src/lib/checkout/*`, `/api/checkout`, `/api/payments/mercado-pago/webhook` | ⚫ Apagado: `POST /api/checkout` → 503 en producción; credenciales vacías en local | Comisión por venta (no verificada) | Nada hoy | Mantener apagado; conservar el código |
| **`CHECKOUT_CRON_SECRET` y `/api/payments/reconcile`** | Reconciliar pagos y liberar reservas | `src/app/api/payments/reconcile/route.ts` | ⚫ 401 sin credencial; vacío en local; ningún programador en el repo (no se descarta uno externo) | — | Nada hoy | Dejar sin configurar hasta activar pagos; entonces programarlo cada pocos minutos (`docs/CHECKOUT_SETUP.md`) |
| `CART_MERGE_SECRET` | Pasar el carrito de invitado a la cuenta | `src/lib/checkout/guestCookie.ts` | ⚫ Vacío en local; irrelevante mientras el acceso anónimo esté apagado | — | El carrito de invitado no se fusiona | Configurar si activas invitados |
| **Google Cloud (OAuth)** | Credencial del inicio con Google | La guarda el panel de Supabase | ✅ Proveedor habilitado | Gratis | Sin login con Google | Mantener. El código no lee `GOOGLE_CLIENT_ID/SECRET` |
| **Meta (Facebook OAuth)** | Inicio con Facebook | Panel de Supabase | 🟡 Habilitado; estado de la app en Meta no visto | Gratis | Sin login con Facebook | Ver sección 3 |
| **Correo** | Solo el de Supabase Auth | No hay Resend, SendGrid ni Nodemailer | ❓ SMTP no visto | Ver sección 3 | Registro por correo | Configurar SMTP propio antes de lanzar |
| **WhatsApp** (`wa.me`) | Cerrar ventas | `src/lib/checkout/whatsapp.ts`, `ProductPurchaseActions.tsx` | ✅ Hay enlaces `wa.me` en producción; vacío en `.env` local | Gratis, sin API | No hay forma de comprar | Mantener; añadir el número al `.env` local |
| **Apify** | — | Ninguna referencia en código ni dependencias | ⚫ Solo `APIFY_TOKEN` en `.env` | — | Nada | **Quitar** la variable y revocar el token |
| **color-name.com / colorkit.co** | Raspar nombres de color | `src/actions/admin/clustering-scraping.ts` | ⚫ Su único componente (`ClusterScrapeControls`) no se usa en ninguna página | Sin contrato | Nada | Quitar |
| **Pexels / Unsplash** | Fotos de relleno | `next.config.ts:33-42`, datos | ✅ 82 variantes enlazan directo | Gratis | Esas fotos desaparecen | Quitar el catálogo de relleno antes de vender |
| Lottie (`dotlottie`) | Mascota del login | `SillyMascot.tsx`, `scripts/build-worker.mjs` | Se sirve desde tu propio dominio, sin CDN; 404 en producción según QA | Gratis | Solo la animación | Mantener |

**Librerías locales, sin servicio detrás:** GSAP, `sharp`, `idb-keyval`, `@jsquash/webp`, fuentes `@fontsource`, `exceljs` (importación desde Excel), Radix, Embla, Zustand, Zod. No se encontró analítica ni monitoreo de errores.

## 6. Inventario: usos de OpenAI a migrar para capturar solo con Gemini

No se implementó nada.

| # | Uso | Archivo | API / modelo actual | Equivalente en Gemini | Qué cambia y qué vigilar |
|---|---|---|---|---|---|
| 1 | Análisis de fotos | `/api/admin/analyze-photos` → `src/lib/catalog/visionExtract.ts:294` | Chat Completions con JSON estricto; `OPENAI_VISION_MODEL` o `gpt-4o-mini` ⚠️ | Flash / Flash-Lite multimodal con salida estructurada | Traducir el esquema JSON. Hoy se pasan URLs firmadas de R2; probablemente haya que enviar los bytes (ya existe `getObjectBytes`) |
| 2 | Dictado | `/api/admin/transcribe/route.ts:39` | `gpt-4o-transcribe` ⚠️, `es`, vocabulario de marcas | `gemini-3.5-transcribe` o Flash con audio | El celular graba `audio/mp4` primero (`useVoiceCapture.ts:11`) y la lista de formatos de audio de Gemini incluye M4A y WebM, **no MP4**: probar. 20 MB en línea |
| 3 | Extracción desde texto o dictado | `/api/admin/extract` → `src/lib/catalog/extract.ts:503`; también `scripts/import-xlsx.ts` | Chat Completions con JSON estricto; `OPENAI_CHAT_MODEL` ⚠️ | Flash-Lite con salida estructurada | Opcional: unir con el #2 en una sola llamada |
| 4 | Verificar en la web | `/api/admin/verify-title` → `src/lib/catalog/verifyTitle.ts:127` | Responses API + `web_search`; `OPENAI_WEB_MODEL` o chat ⚠️ | Grounding con Google Search | Las fuentes salen hoy de `url_citation` (`collectSources`): reescribir. Confirmar que el modelo elegido admite grounding junto con salida JSON |
| 5 | Texto público | `/api/admin/copy` → `src/lib/catalog/copywriter.ts:116` | Chat Completions ⚠️ | Flash-Lite | Directo |
| 6 | Mejorar descripción (formulario manual) | `src/actions/ai/enhance-description.ts:51,91` | 2 llamadas de chat ⚠️ | Flash-Lite, o eliminar | No comprueba admin (QA §6) |
| 7 | **Embedding al publicar o editar** | `src/lib/rag/productRag.ts:94` (vía `productWrites.ts`) | `text-embedding-3-small`, 1536 | `gemini-embedding-001` o `-2` con salida 1536 | **Obliga a reindexar** |
| 8 | **Embedding de cada búsqueda** (público) | `src/lib/search/embedQuery.ts:22` | El mismo | El mismo que el #7 | Debe cambiar a la vez que el #7 |
| 9 | Scripts de embeddings | `scripts/reindex-search.ts:161`, `spike-embeddings.ts` | El mismo | El mismo | Necesarios para reindexar |
| — | Código muerto | `enhanceDescriptionWithLLM` (`productRag.ts:34`) | Sin llamadores | — | Borrar |

Apoyo que también habría que tocar: `src/lib/openai.ts` (cliente, elección de modelos y vocabulario de dictado), las pruebas que simulan el cliente de OpenAI (`extract`, `visionExtract`, `copywriter`, `verifyTitle`, `embedQuery`), `.env.example` y las variables de Vercel.

⚠️ = por defecto usa un modelo que OpenAI marca como obsoleto. `text-embedding-3-small` **no** aparece como obsoleto.

### Embeddings: la decisión aparte

- Los vectores de modelos distintos **no son comparables** (Google lo dice incluso entre `gemini-embedding-001` y `-2`). Cambiar de modelo obliga a recalcular todos los perfiles y a cambiar la consulta al mismo tiempo.
- La columna `vector(1536)` y su índice pueden quedarse si pides 1536 dimensiones.
- Pasos: cambiar código → `npm run search:reindex -- --all` (primero con `--dry-run`) → `npm run search:eval`. Mientras tanto, la búsqueda semántica queda inconsistente.
- Hoy solo hay **15 perfiles para 86 ítems**, y habrá que reindexar de todos modos (QA §8): es el momento más barato.
- Alternativa: mover primero #1 a #6 (los que tienen fecha de apagado) y dejar embeddings en OpenAI. "Captura solo con Gemini" no se cumple del todo, porque publicar sigue llamando al #7.

### Precios de referencia en Gemini (resumen de la página oficial, confirmar)

`gemini-3.5-flash-lite` US$0,30 / 2,50 por 1M tokens; `gemini-3.1-flash-lite` US$0,25 / 1,50; embeddings US$0,15 (`-001`) o US$0,20 (`-2`) por 1M; grounding 5 000 búsquedas gratis/mes y luego US$14/1000. Flash-Lite es **más caro por token** que `gpt-4o-mini`; a tu volumen son centavos. Antes de usar el nivel gratuito, revisa sus términos de uso de datos.

## 6b. ¿Actualizar modelos en OpenAI o pasar todo a Gemini?

Premisa del dueño (3 dic): los datos actuales se borrarán para empezar de cero. Así, **reindexar deja de ser un costo** en cualquiera de las dos opciones.

### Modelos candidatos (US$ por 1M tokens, entrada / salida)

| Modelo | Precio | Nota |
|---|---|---|
| `gpt-6-luna` | 0,10 / 0,50 | Reemplazo oficial de `gpt-4o-mini` |
| `gpt-5.4-mini` | 0,75 / 4,50 | Vigente, más caro |
| `gpt-5-mini` | 0,25 / 2,00 | **Se apaga el 11 de diciembre de 2026.** No usar |
| `gpt-transcribe` | US$0,0045/min | Reemplazo del dictado; mismo endpoint; acepta mp4, m4a y webm. No existe un "gpt-5-transcribe" en las páginas consultadas |
| `gemini-3.5-flash-lite` | 0,30 / 2,50 | Sin fecha de retiro |
| `gemini-3.1-flash-lite` | 0,25 / 1,50 | Se apaga el 7 de mayo de 2027. No usar |
| `gemini-3.6-flash`, `-3.8-flash` | 0,75 / 3,75 | **Se duplica el 1 de enero de 2027** |
| `gemini-3.5-transcribe` | ~US$0,005/min | La lista de audio incluye M4A y WebM, no `audio/mp4` |
| Embeddings | OpenAI 0,02; Gemini 0,15 (`-001`) o 0,20 (`-2`) | |

### Costo estimado por prenda (US$)

Supuestos: 3 fotos de 3024×4032, ~4 000 tokens de instrucciones, ~1 000 de respuesta (+500 de razonamiento en los modelos nuevos), un dictado de 30 s. OpenAI no publica cómo cuenta imágenes `gpt-6-luna`; se asumió ~3 000 tokens por foto, como en `gpt-5.6-luna`. Gemini 3 cobra 1 120 por foto. Es una estimación: no hubo llamadas.

| Paso | Hoy | OpenAI actualizado (`luna` + `gpt-transcribe`) | Gemini (`3.5-flash-lite` + `transcribe`) | Gemini `3.8-flash` en 2027 |
|---|---|---|---|---|
| Análisis de fotos | 0,013 | 0,002 | 0,006 | 0,022 |
| Dictado | 0,003 | 0,002 | 0,003 | 0,003 |
| Extracción | 0,001 | 0,001 | 0,004 | 0,013 |
| Texto público | <0,001 | <0,001 | 0,001 | 0,005 |
| **Total** | **~0,017** | **~0,006** | **~0,014** | **~0,043** |
| **350 prendas** | ~6 | ~2 | ~5 | ~15 |

Aparte: verificar en la web cada prenda suma ~US$4 por 350 en OpenAI (US$10/1000 búsquedas + tokens) y ~US$1 en Gemini (5 000 búsquedas gratis al mes, luego US$14/1000). Planchar el frente suma ~US$12 por 350 (Gemini). Embeddings: centavos en ambos.

### Ventajas y desventajas

| | OpenAI actualizado (planchado sigue en Gemini) | Todo Gemini |
|---|---|---|
| Trabajo | Poco: mismo SDK, esquemas, endpoint de dictado, `web_search` y citas. `language` pasa a `languages` | Reescribir llamadas, esquemas, dictado y citas |
| Cuentas | Dos claves y dos facturas | Una (posible del todo si también se mueven los embeddings) |
| Costo | El más bajo | Algo mayor; la diferencia son pocos dólares |
| Verificar en la web | Como hoy | Los [términos](https://aistudio.google.com/docs/terms) exigen mostrar las sugerencias de búsqueda y limitan guardar o reutilizar resultados. Salida estructurada + búsqueda está en vista previa |
| Dictado desde iPhone | `mp4` aceptado | `audio/mp4` no listado: probar |
| Datos | API: no se usan para entrenar salvo que lo actives | Nivel de pago: no. Nivel gratuito: sí, con posible revisión humana |
| Por probar | Fotos de etiqueta y audio de iPhone (resultados en 6c) | Formatos, esquemas y calidad |
| Calidad con tus prendas | Sin probar | Sin probar |

La capa de Gemini compatible con el SDK de OpenAI está en beta: cubre chat, imágenes, salida estructurada y embeddings, pero no documenta el endpoint de transcripción ni la Responses API.

### Recomendación

Por costo y riesgo: **actualizar en OpenAI** (`gpt-6-luna`, `gpt-transcribe`, mismos embeddings) y dejar Gemini para planchar. Elige todo Gemini si valoras más tener un solo proveedor, o si en una prueba con 5 a 10 prendas reales identifica claramente mejor. Esa prueba (ambos modelos, menos de US$1) debería decidirlo.

## 6c. Cambio aplicado: modelos de OpenAI actualizados (3 dic)

Decisión del dueño: mantener la separación OpenAI (captura y búsqueda) y Gemini (planchado), y pasar a los reemplazos vigentes de gpt-4o.

| Uso | Antes | Ahora | Parámetros |
|---|---|---|---|
| Análisis de fotos, extracción, texto público, verificar en la web | `gpt-4o-mini` | `gpt-6-luna` | Esfuerzo de razonamiento `low`; sin `temperature` |
| Mejorar descripción (y la función sin uso de `productRag.ts`) | `gpt-4o-mini` | `gpt-6-luna` | Esfuerzo `none`; `max_completion_tokens` |
| Dictado | `gpt-4o-transcribe` | `gpt-transcribe` | `languages: ["es"]` en lugar de `language`; mismo vocabulario en `prompt` |
| Embeddings y planchado | `text-embedding-3-small`, Gemini | Sin cambios | — |

- Los nombres y parámetros viven en `src/lib/openaiModels.ts`. Los parámetros siguen al modelo que se llama: si alguna variable aún fija un `gpt-4o`, se le envían los de antes.
- Local: `OPENAI_CHAT_MODEL` en `.env` y los cuatro modelos en `.env.example` ya apuntan a los nuevos.
- **Vercel (pendiente, dueño):** las variables mandan sobre el código. Si existen `OPENAI_CHAT_MODEL`, `OPENAI_VISION_MODEL`, `OPENAI_WEB_MODEL` u `OPENAI_TRANSCRIBE_MODEL`, cambiarlas a los valores nuevos o borrarlas, y volver a desplegar.
- Comprobado: 338 pruebas, tipos y lint sin errores.
- La documentación oficial no dice si `gpt-6-luna` admite `temperature` (por eso no se envía).
- Confirmado en `master` como `a0e1b35` y subido el 3 dic, a pedido del dueño. Minutos después producción servía un build nuevo (`/home` 200; la ruta de dictado sin sesión responde 401). No se confirmó en el panel de Vercel qué commit es ni qué variables `OPENAI_*` usa.

### Prueba con llamadas reales (3 dic, autorizada por el dueño; gasto estimado US$0,066)

Se usaron las funciones de la app con el catálogo real, solo lectura; nada se escribió en la base ni en R2. La API aceptó todos los parámetros.

| Uso | Resultado | Tiempo y costo medidos |
|---|---|---|
| Análisis de fotos, 7 imágenes (6 de octubre + 1 del catálogo por URL pública) | Esquema estricto aceptado. Subcategoría razonable en las 7 | 5–8 s; US$0,0007 (con caché) a 0,0026 por imagen |
| Mismo análisis con `gpt-4o-mini`, 4 de esas fotos | Subcategoría equivocada en las 4 (Blusas ×2, Camisas, Pantalones) | 7–9 s; US$0,0063 a 0,0082 |
| Dictado (voz sintética de Windows, mp4 fragmentado y webm) | En 2 muestras, texto prácticamente igual al de `gpt-4o-transcribe`, marcas incluidas. Una tercera muestra salió con "Nike Dri-FIT" mal; la causa probable es la voz sintética | 1–2 s; ~US$0,001 por 14 s |
| Extracción desde dictado | Talla, "le queda como", estado 8,5, precio y mancha correctos | 5 s; US$0,003 |
| Texto público y mejorar descripción | Sin avisos de `auditCopy`; sin nota de estado cuando no se conoce | 1–3 s; < US$0,0002 |
| Verificar en la web | Coincidencia con 3 fuentes. Hizo 2 búsquedas | 12 s; US$0,022 (el doble de lo estimado en 6b) |

Calidad en las 6 fotos de octubre (muestra pequeña, solo frente): marca correcta en 5; en la Under Armour Rush leyó "RUSH" como marca, que quedó sin rellenar y con aviso. No sacó el equipo "Yankees" del jersey de mujer (`gpt-4o-mini` puso "New York"). Ninguno de los dos rellenó el género.

**Corregido a raíz de la prueba:** `gpt-6-luna` escribía enlaces de cita dentro de los valores de la verificación web, que "Aplicar" habría copiado al borrador. `verifyTitle` ahora los quita; las fuentes se siguen mostrando.

**Sin probar:** fotos de etiqueta (lectura de talla), análisis con varias fotos, URL firmada de R2, un audio real del iPhone y el flujo dentro de la app desplegada.

## 7. Variables de entorno (`.env` local, sin valores)

| Grupo | Variables | Nota |
|---|---|---|
| En uso | `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_ORIGINALS`, `R2_BUCKET_MEDIA`, `NEXT_PUBLIC_R2_PUBLIC_BASE_URL`, `GEMINI_API_KEY`, `GEMINI_IMAGE_MODEL`, `RETOUCH_PROVIDER`, `NEXT_PUBLIC_BG_PROVIDER`, `MERCADO_PAGO_CHECKOUT_ENABLED` | |
| Vacías | `REPLICATE_API_TOKEN`, `PHOTOROOM_API_KEY`, `MERCADO_PAGO_*` (token, webhook, collector), `SITE_URL`, `CHECKOUT_CRON_SECRET`, `CART_MERGE_SECRET`, `NEXT_PUBLIC_WHATSAPP_NUMBER` | |
| Leídas por el código pero ausentes | `OPENAI_VISION_MODEL`, `OPENAI_WEB_MODEL`, `OPENAI_TRANSCRIBE_MODEL`, `REPLICATE_BG_VERSION`, `NEXT_PUBLIC_SITE_URL`, `ANALYZE`, `SEARCH_EVAL_URL`, `SUPABASE_SERVICE_ROLE_KEY` (script antiguo) | Tienen valor por defecto o son opcionales |
| Sin uso en el código | `APIFY_TOKEN`, `R2_TOKEN_VALUE`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `CHUNK_SIZE`, `CHUNK_OVERLAP`, `MAX_TOKENS`, `TEMPERATURE`, `SIMILARITY_TOP_K`, `SIMILARITY_THRESHOLD` | Limpiar; revocar los secretos que no necesites |

## 8. Lo que debes revisar tú en los paneles (solo mirar)

| Panel | Ruta | Qué anotar |
|---|---|---|
| Supabase | Organization → Billing | Plan real |
| Supabase | Reports → API (o Logs → API) | Peticiones reales por día: indica si el sitio tiene actividad sin el cron |
| Supabase | Authentication → Emails → SMTP Settings | Si hay SMTP propio |
| Supabase | Authentication → URL Configuration | Que la URL del sitio y los redireccionamientos sean los de producción |
| Cloudflare | R2 → lista de buckets; cada bucket → Settings | Otros buckets, CORS, acceso público, dominio |
| Cloudflare | Billing | Que no haya cargos |
| Vercel | Settings → General / Billing | Plan (Hobby o Pro) |
| Vercel | Settings → Environment Variables | Que estén las "en uso"; `CART_MERGE_SECRET`, número de WhatsApp; borrar las sin uso. Ver si hay token de Replicate o secreto de cron |
| Vercel | Settings → Functions (región) y Cron Jobs | Región y que no haya crons |
| Google AI Studio | Billing del proyecto de la clave | Facturación activa |
| OpenAI | Usage y Limits | Gasto y tope mensual (`/api/search` es público y sin límite de uso) |
| Apify / Replicate / PhotoRoom | Cuenta | Cancelar planes y revocar claves |

## 9. Orden sugerido

1. Antes del 14 de enero de 2027: confirmar los cambios de modelos (sección 6c), actualizar las variables de Vercel, desplegar y probar desde el iPhone con fotos de etiqueta.
2. Aplicar la frecuencia y limpieza del cron.
3. Confirmar planes de Vercel (uso comercial) y Supabase (respaldos, pausa).
4. Decidir el carrito de invitado y configurar SMTP.
5. Activar RLS en las 4 tablas (QA §6).
6. Migrar las fotos de `variant-images` a R2 y desactivar el catálogo de relleno.
7. Limpiar Replicate, PhotoRoom, Apify, raspado de colores, gestores de imágenes rotos y variables sin uso.

## 10. Límites de esta auditoría

- No se vieron paneles, variables de Vercel ni facturación.
- No se probó inicio de sesión, carrito, escritura en R2, ni ninguna llamada de IA.
- "El botón X fallaría" es lectura de código y de configuración, salvo donde se indica una prueba.
- Los precios y fechas de retiro cambian: confírmalos antes de decidir.
- La carpeta es compartida; otras sesiones cambiaron archivos y la configuración CORS durante el día.

## Fuentes

- Supabase: [pausa de proyectos (FAQ)](https://supabase.com/kb/faqs/platform/free-project-pausing), [guía de pausa](https://supabase.com/docs/guides/platform/free-project-pausing), [paso a producción](https://supabase.com/docs/guides/deployment/going-into-prod), [Cron](https://supabase.com/docs/guides/cron/quickstart), [precios](https://supabase.com/pricing), [SMTP](https://supabase.com/docs/guides/auth/auth-smtp), [acceso anónimo](https://supabase.com/docs/guides/auth/auth-anonymous)
- Cloudflare: [precios R2](https://developers.cloudflare.com/r2/pricing/), [buckets públicos](https://developers.cloudflare.com/r2/buckets/public-buckets/)
- Vercel: [Hobby](https://vercel.com/docs/plans/hobby), [cron](https://vercel.com/docs/cron-jobs/usage-and-pricing), [términos](https://vercel.com/legal/terms)
- OpenAI: [precios](https://developers.openai.com/api/docs/pricing), [retiros](https://developers.openai.com/api/docs/deprecations)
- Google: [precios](https://aistudio.google.com/docs/pricing), [embeddings](https://aistudio.google.com/docs/embeddings), [audio](https://aistudio.google.com/docs/audio), [modelos](https://aistudio.google.com/docs/models)
- Otros: [Replicate](https://replicate.com/pricing), [PhotoRoom](https://www.photoroom.com/api/pricing), [IMG.LY](https://github.com/imgly/background-removal-js)
