# MotiRuta

Aplicación para el control y seguimiento de rutas de busetas en Cúcuta y su Área Metropolitana (AMC). Está pensada para quienes llevan la planilla en los puntos de control: registrar el paso de cada buseta, medir el intervalo entre vehículos y detectar a tiempo retrasos o busetas que van pegadas.

> **Estado:** prototipo funcional. Los datos de rutas incluidos son de demostración y no reemplazan los datos oficiales del AMC.

---

## Qué incluye

| Función | Descripción |
|---|---|
| Registro de pasos | Registro en un toque por buseta y punto de control, con hora oficial del servidor. |
| Intervalo entre busetas | Tiempo transcurrido respecto al vehículo anterior en el mismo punto y sentido. |
| Semáforo de servicio | Clasifica cada paso como `BIEN`, `MUY_JUNTO`, `HUECO` o `SIN_REFERENCIA`. |
| Planilla digital | Agrupa pasos por punto de control y jornada (fecha de Bogotá). |
| Modo sin conexión | Guarda pasos en IndexedDB y los sincroniza en lote cuando vuelve la señal. |
| Despacho de viajes | Registra salidas y calcula ETA al siguiente punto de control. |
| Mapa y GPS | Posición simulada o reportada por el conductor (no usa mapas externos). |
| Reportes y GTFS | Cumplimiento de intervalo, novedades, auditoría y exportación GTFS/CSV. |
| Autenticación | Inicio de sesión con contraseña (scrypt) y tokens de sesión opacos de 12 horas. |

---

## Requisitos

- **Node.js 22.13 o superior** (probado con Node 24.19). Se usa `node:sqlite`, estable desde Node 24.2 y disponible sin banderas desde 22.13.
- No requiere instalar dependencias: el proyecto usa solo módulos nativos de Node.

## Arranque

```bash
npm start
```

Por defecto el servidor escucha en `http://127.0.0.1:3000` y crea la base de datos en `data/motiruta.db`.

### Variables de entorno

| Variable | Valor por defecto | Uso |
|---|---|---|
| `PORT` | `3000` | Puerto HTTP. |
| `MOTIRUTA_HOST` | `127.0.0.1` | Interfaz de escucha. Usa `0.0.0.0` solo detrás de un proxy/red confiable. |
| `MOTIRUTA_DB_PATH` | `data/motiruta.db` | Ruta de la base SQLite. |
| `MOTIRUTA_DEMO_PASSWORD` | `demo1234` | Contraseña asignada a las cuentas demo al sembrar la base. |
| `MOTIRUTA_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Lista separada por comas de orígenes CORS permitidos. |

### Cuentas demo

| Usuario | Rol |
|---|---|
| `planillero.atalaya` | Planillero |
| `despachador.centro` | Despachador |
| `coord.amc` | Coordinador AMC (acceso a todas las empresas) |

Contraseña: `demo1234` (o el valor de `MOTIRUTA_DEMO_PASSWORD`).

> **Producción:** cambia la contraseña demo, define `MOTIRUTA_DEMO_PASSWORD` antes del primer arranque, sirve la aplicación detrás de HTTPS y restringe `MOTIRUTA_ORIGINS` a tu dominio real.

---

## Uso

1. Abre `http://127.0.0.1:3000/`.
2. Inicia sesión con una cuenta demo.
3. En **Control** selecciona ruta, sentido y punto de control; registra el paso de una buseta.
4. En **Mapa en Vivo** observa la flota simulada o los pulsos GPS.
5. En **Rutas y AMC** revisa/edita franjas y recalibra la velocidad media.
6. En **Reportes** consulta indicadores y descarga GTFS o la planilla CSV.

El botón de conexión de la barra superior permite simular pérdida de señal para probar la cola offline.

### API principal

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/api/auth/login` | Inicia sesión y devuelve un token Bearer. |
| `GET` | `/api/auth/me` | Devuelve el usuario de la sesión. |
| `POST` | `/api/auth/logout` | Revoca el token actual. |
| `GET` | `/api/tiempo-servidor` | Hora del servidor (público). |
| `GET` | `/api/eventos?token=…` | Stream SSE de cambios en vivo. |
| `GET` | `/api/bootstrap` | Catálogos iniciales (filtrados por empresa). |
| `GET` | `/api/control/estado` | Estado de un punto de control. |
| `POST` | `/api/pasos` | Registra un paso (online). |
| `POST` | `/api/pasos/sincronizar` | Sincroniza un lote offline. |
| `PATCH` | `/api/pasos/:id` | Corrige hora/vehículo con auditoría. |
| `POST` | `/api/pasos/:id/anular` | Anula un paso con auditoría. |
| `POST` | `/api/viajes/despachar` | Despacha un viaje. |
| `POST` | `/api/planillas/cerrar` | Cierra la planilla del turno. |
| `POST` | `/api/novedades` | Registra una novedad. |
| `GET` | `/api/rutas` | Catálogo de rutas, sentidos, relojes y franjas. |
| `POST` | `/api/rutas/:id/config-intervalo` | Actualiza una franja horaria. |
| `POST` | `/api/rutas/:id/relojes` | Agrega un reloj a un sentido. |
| `POST` | `/api/rutas/:id/recalibrar` | Recalibra la velocidad con media móvil. |
| `GET` | `/api/gps/flota` | Posiciones y trazados. |
| `POST` | `/api/gps/pulso` | Reporta una posición GPS. |
| `GET` | `/api/reportes/resumen` | Indicadores agregados. |
| `GET` | `/api/export/gtfs` | Archivos GTFS. |
| `GET` | `/api/export/planilla.csv` | Planilla en CSV. |

Todas las rutas `/api/*` (salvo login y hora del servidor) requieren `Authorization: Bearer <token>`. Los roles limitan las operaciones: el planillero registra pasos; el despachador además despacha viajes; solo administradores y coordinador AMC cambian configuración. Las lecturas se restringen a la empresa del usuario, excepto para el coordinador AMC.

---

## Datos y cálculos

- `data/rutas_amc_calculo.csv` contiene **22 rutas sintéticas de demostración** generadas por `scripts/calculo_rutas_amc.mjs`.
- De esas 22 rutas, **12 (54.5 %)** tienen intervalos de ida y vuelta que difieren más de 50 %.
- Las fórmulas de tiempo de viaje, ciclo, flota e intervalo se implementan en `src/domain/intervalos.js`.
- La base se siembra de forma idempotente con empresas, rutas, puntos de control, relojes, vehículos y cuentas demo.

## Pruebas

```bash
npm test
```

La suite cubre clasificación de intervalos, recálculo de secuencia, fórmulas AMC, recalibración, GTFS y una integración HTTP con autenticación, idempotencia, sincronización offline, auditoría y exportaciones.

---

## Estructura

```
src/
  auth/          Contraseñas (scrypt) y sesiones (tokens opacos)
  db/            Esquema SQLite, semilla y consultas
  domain/        Fórmulas puras de intervalos, ETA, GTFS
  server.js      Servidor HTTP, rutas, SSE y simulador
public/
  index.html     Shell de la aplicación
  js/            Cliente API, vistas, cola offline y utilidades
  styles.css     Temas claro, sol pleno y oscuro
tests/           Pruebas con node:test
data/            CSV base y base SQLite local (ignorada por git)
scripts/         Generación del CSV de rutas
```

## Limitaciones conocidas

- El CSV de rutas es demostrativo; no pretende reproducir el universo completo de rutas del AMC.
- El mapa dibuja los puntos de control en SVG; no integra teselas ni un SIG real.
- La posición GPS del conductor es aproximada y no sustituye un dispositivo certificado.
- SQLite está pensado para una instancia única; para varias réplicas se necesita un motor cliente-servidor.
