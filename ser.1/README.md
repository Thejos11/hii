# MotiRuta

Aplicación para el control y seguimiento de rutas de busetas en Cúcuta y su Área Metropolitana (AMC). Está pensada para quienes llevan las planillas en los puntos de control: registrar el paso de cada buseta, medir el intervalo entre vehículos y detectar a tiempo retrasos o busetas que van pegadas.

> **Estado:** en diseño. Este repositorio reúne la documentación, los datos base y el plan de desarrollo.

---

## Problema

Hoy el planillero registra a mano las horas de salida y de paso de cada buseta. Eso trae varios problemas:

- Registros lentos y propensos a error.
- Dificultad para saber si el servicio mantiene el intervalo esperado.
- Poca información sobre dónde va cada vehículo.
- Más carga de trabajo cuando varias busetas comparten ruta.

## Qué hace MotiRuta

| Función | Descripción |
|---|---|
| Registro de pasos | Un toque por buseta en cada punto de control, con hora automática. |
| Intervalo entre busetas | Calcula el tiempo respecto al vehículo anterior en el mismo punto. |
| Semáforo de servicio | Verde, amarillo o rojo según el intervalo objetivo de la ruta. |
| Planilla digital | Guarda salidas, pasos y novedades por día, ruta y vehículo. |
| Modo sin conexión | Funciona sin señal y sincroniza después. |
| Ubicación aproximada | Posición por GPS del celular y hora estimada al siguiente punto (fase 3). |
| Reportes | Puntualidad, rachas de busetas juntas y tiempos reales por tramo (fase 4). |

### Un detalle importante de diseño

El sistema de busetas de Cúcuta opera por **intervalos entre vehículos**, no por horarios fijos en cada paradero. Por eso MotiRuta mide el intervalo real contra un intervalo objetivo, y no solo la puntualidad frente a un horario. En el 38 % de las rutas con datos (35 de 93), el intervalo de ida y el de vuelta difieren en más de 50 %, así que el sistema no asume sentidos simétricos.

---

## Datos base

El diagnóstico oficial del AMC (Etapa II del Plan de Movilidad Sostenible y Segura) publica longitud, velocidad e intervalos por ruta. Con esos datos se calcularon tiempos de recorrido, tiempos de ciclo y flota requerida.

- 93 rutas con datos de la Tabla 5-18.
- 114 rutas autorizadas, 11 empresas y 2.013 vehículos autorizados (Tablas 5-6 y 5-9).
- Velocidad media oficial de 16,11 km/h. La calculada con estos datos es 15,98 km/h.

**Advertencia de vigencia:** los datos son de hacia 2022. Hubo reestructuraciones posteriores y existe una Resolución 066 de 2026 cuyo texto aún no se ha obtenido. Hay que refrescar los datos con el AMC antes de usar la aplicación en producción.

Archivos previstos:

```
data/
  rutas_amc_calculo.csv    # 93 rutas con tiempos, ciclo, intervalo y flota calculados
scripts/
  calculo_rutas_amc.py     # script de cálculo (la holgura de terminales es un parámetro)
```

### Fórmulas

| Magnitud | Fórmula |
|---|---|
| Tiempo de viaje ida y vuelta | `T = L / V × 60` (minutos) |
| Tiempo de un sentido | `T_ida ≈ T / 2` |
| Tiempo de ciclo | `C = T × (1 + h)`, con h = holgura en terminales (10 % por defecto) |
| Flujo medio | `q = (60/i_ida + 60/i_vuelta) / 2` (vehículos por hora) |
| Intervalo medio | `H = 60 / q` (minutos) |
| Flota requerida en pico | `N = C / H` |
| Hora esperada en un punto de control | `t = d / V × 60`, con d en km desde el origen |

Supuestos: "longitud total" es ida más vuelta; la holgura del 10 % es un parámetro; las velocidades son medias de recorrido y no distinguen franjas horarias.

### Reglas iniciales de servicio

Los umbrales son un punto de partida y deben calibrarse con los planilleros.

| Regla | Condición | Valor inicial |
|---|---|---|
| Busetas juntas | `h < 0,5 × H objetivo` | 50 % |
| Hueco en el servicio | `h > 1,5 × H objetivo` | 150 % |
| Próxima salida sugerida | `t_salida_anterior + H objetivo` | automática |
| Recalibración de velocidad | media móvil de las últimas N pasadas por tramo y franja | N = 20 |

---

## Arquitectura propuesta

Es una propuesta, no una decisión cerrada. Otra pila puede servir si cumple los mismos requisitos.

| Capa | Propuesta | Motivo |
|---|---|---|
| Cliente | Aplicación web instalable (PWA), almacenamiento local y cola de sincronización | El punto de despacho puede no tener buena señal |
| Mapas | MapLibre GL con datos de OpenStreetMap | Evita costos de licencias comerciales |
| Backend | API REST y actualización en vivo (WebSocket o SSE) | Un planillero ve lo que registra otro |
| Base de datos | PostgreSQL con PostGIS | Distancias y trazas de rutas |
| Reloj | La hora oficial la fija el servidor | Evita registros con hora manipulada |
| Seguridad | Roles, bitácora de cambios y protección de datos personales | Hay datos de conductores |

### Modelo de datos

`empresa`, `ruta`, `ruta_sentido`, `punto_control`, `config_intervalo`, `vehiculo`, `viaje`, `paso`, `novedad`, `usuario`.

Conviene diseñar las tablas para exportar a **GTFS**. Su archivo `frequencies.txt` está pensado para rutas que operan por intervalo, y permitiría integrar las rutas con mapas de terceros o con el SETP.

### Pantalla del planillero

- Botones grandes, alto contraste y uso con una mano, a pleno sol.
- Lista de vehículos esperados con su hora estimada y registro por placa o número de interno.
- Semáforo por intervalo, con el valor en minutos.
- Corrección de un registro equivocado en un toque.
- Indicador visible de registros pendientes de sincronizar.

---

## Plan de desarrollo

1. **MVP del planillero (sin GPS):** registro de pasos, intervalo contra el vehículo anterior, semáforo, planilla digital y modo sin conexión.
2. **Configuración por ruta:** puntos de control con distancia desde el origen, intervalo objetivo por franja y velocidad esperada, sembrados con el CSV de datos base.
3. **GPS del celular del conductor:** posición aproximada, hora estimada al siguiente punto y mapa.
4. **Reportes:** puntualidad, rachas, tiempos por tramo y exportación para empresas y AMC.

## Pendientes y vacíos

| Pendiente | Acción |
|---|---|
| Texto de la Resolución 066 de 2026 y rutas vigentes | Derecho de petición al AMC (Ventanilla Única) |
| Trazado geográfico de cada ruta | Pedir los archivos al AMC o trazar con GPS en campo |
| Intervalos y velocidades actuales | Medir en campo en hora pico (6:30 a 7:30 a. m.), valle y fin de semana |
| Función real del planillero y de los "relojes" | Entrevistar a 3 o 4 planilleros y ver planillas reales |
| Horario diario de operación | Preguntar a las empresas |
| Rutas por nombre frente a rutas por código | Pedir al AMC la tabla de equivalencias |

## Fuentes

- Diagnóstico Etapa II, Plan de Movilidad Sostenible y Segura del AMC (Tablas 5-5 a 5-14 y 5-18): cucuta.gov.co
- PMSS Tomo 1 e infografía del SETP: cucuta.gov.co
- Área Metropolitana de Cúcuta: amc.gov.co
- La Opinión, cobertura de tarifas y rutas de busetas: laopinion.co
- Artículo de la UFPS sobre un sistema de información de rutas del AMC: acofipapers.org

## Cómo contribuir

1. Crea una rama a partir de `main`.
2. Haz cambios pequeños y descríbelos en el commit.
3. Abre un pull request y pide revisión a alguien del equipo.

Si cambias un dato de rutas, indica la fuente y la fecha en el pull request.

## Licencia

Por definir.
