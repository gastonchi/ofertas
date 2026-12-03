# Ofertas

App Next.js para seguir productos de supermercado, detectar ofertas y avisar por email.

Una sola app: panel de usuario + job de scraping. Un `package.json`, un `node_modules`.

## Qué hace

1. Cargás productos (nombre, EAN, precio objetivo, tiendas)
2. En Configuración elegís tiendas, días y horarios de alerta
3. Un job consulta esas cadenas (cruzadas con las del producto)
4. Si hay oferta (precio ≤ objetivo, descuento de lista o promo), te llega un mail
5. En el panel ves productos, alertas y configuración

## Estructura

```
src/
  app/                 rutas (Inicio, Productos, Alertas, Configuración)
  components/          UI por dominio
  lib/                 auth, db, tipos compartidos
  modules/             acciones de productos / alertas / settings
  scraping/            clientes VTEX, reglas de oferta, email
  jobs/                CLI: npm run check
supabase/              schema SQL
.cursor/rules/         arquitectura y UI responsive (agentes / Cursor)
```

En desktop las listas anchas van en tabla; en celular (< 768px) la misma info se muestra en cards. Detalle en `.cursor/rules/`.

## Setup

```bash
npm install
cp .env.example .env.local
```

Variables:

| Variable | Uso |
|---|---|
| `SUPABASE_URL` | URL del proyecto |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role |
| `ADMIN_PASSWORD` | contraseña de Gastón en el panel |
| `MICAELA_PASSWORD` | contraseña de Micaela en el panel |
| `GMAIL_USER` | Gmail SMTP |
| `GMAIL_APP_PASSWORD` | App Password |
| `ALERT_TO_EMAIL` | destino de alertas (fallback) |

En Supabase SQL Editor:

1. `supabase/schema.sql` (si ya tenías la DB, volvé a ejecutarlo: agrega `alert_days` y `alert_hours`)
2. (opcional) `supabase/seed-products.sql`

```bash
npm run dev          # panel en http://localhost:3000
npm run check:dry    # scraping sin email
npm run check        # scraping + historial + mail
```

En cada `npm run check` (y `check:dry`) se guardan las respuestas crudas de las APIs en `logs/api-responses/<YYYY-MM-DD>/<tienda>.jsonl` (fecha Argentina, un JSON por línea). Sirve para auditar promos y buscar patrones. Desactivar con `API_RESPONSE_LOG=false`.

## Vercel

**Root Directory:** vacío (la raíz del repo, no `admin/`).

Si ya habías importado con Root Directory `admin`, cambialo a `.` o dejalo vacío y redesplegá.

Mismas env vars que arriba.

## GitHub Actions

Dos workflows en `.github/workflows/`:

- **Check offers:** 3 veces al día (≈08:00, 14:00 y 20:00 Argentina). Cada corrida consulta un tercio de los productos; solo persiste si hubo cambio respecto a lo último en base.
- **Send alert emails:** muchas corridas entre 07:00 y 22:00 Argentina; envía **como mucho un mail por día** con todas las ofertas pendientes. Respeta los días habilitados en Configuración.

Un run manual de “Send alert emails” ignora la ventana horaria (`IGNORE_SCHEDULE`) para poder probar.
