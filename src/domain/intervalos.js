/**
 * MotiRuta — Motor puro de dominio: intervalos, clasificación, ETA, fórmulas AMC y GTFS.
 * Todas las comparaciones de umbrales se ejecutan en segundos exactos sin redondear antes.
 */

export const UMBRAL_INFERIOR_DEFECTO = 0.5;
export const UMBRAL_SUPERIOR_DEFECTO = 1.5;

export const ESTADO_INTERVALO = {
  BIEN: 'BIEN',
  MUY_JUNTO: 'MUY_JUNTO',
  HUECO: 'HUECO',
  SIN_REFERENCIA: 'SIN_REFERENCIA',
};

/**
 * Clasifica un intervalo real `hSeg` frente a un objetivo `objetivoSeg`.
 * @param {number|null|undefined} hSeg Intervalo real en segundos (>= 0)
 * @param {number|null|undefined} objetivoSeg Intervalo objetivo H en segundos (> 0)
 * @param {number} inferior Multiplicador inferior (por defecto 0.5)
 * @param {number} superior Multiplicador superior (por defecto 1.5)
 * @returns {'BIEN'|'MUY_JUNTO'|'HUECO'|'SIN_REFERENCIA'}
 */
export function clasificarIntervalo(
  hSeg,
  objetivoSeg,
  inferior = UMBRAL_INFERIOR_DEFECTO,
  superior = UMBRAL_SUPERIOR_DEFECTO
) {
  if (hSeg === null || hSeg === undefined || Number.isNaN(hSeg)) {
    return ESTADO_INTERVALO.SIN_REFERENCIA;
  }
  if (hSeg < 0) {
    throw new Error(`El intervalo real no puede ser negativo (${hSeg}s)`);
  }
  if (objetivoSeg === null || objetivoSeg === undefined || Number.isNaN(objetivoSeg) || objetivoSeg <= 0) {
    return ESTADO_INTERVALO.SIN_REFERENCIA;
  }
  if (hSeg < objetivoSeg * inferior) {
    return ESTADO_INTERVALO.MUY_JUNTO;
  }
  if (hSeg > objetivoSeg * superior) {
    return ESTADO_INTERVALO.HUECO;
  }
  return ESTADO_INTERVALO.BIEN;
}

/**
 * Ordena una lista de pasos por `horaEventoMs` (UTC) y `uuid` como desempate estable,
 * ignorando los pasos anulados al calcular el predecesor válido.
 * @param {Array<object>} pasos
 * @returns {Array<object>} Pasos actualizados con `intervaloSeg` y `estadoIntervalo`
 */
export function recalcularSecuencia(pasos) {
  const ordenados = [...pasos].sort((a, b) => {
    const diff = a.horaEventoMs - b.horaEventoMs;
    if (diff !== 0) return diff;
    return String(a.uuid || a.id).localeCompare(String(b.uuid || b.id));
  });

  let anteriorValido = null;
  return ordenados.map((paso) => {
    if (paso.estadoRegistro === 'ANULADO') {
      return {
        ...paso,
        intervaloSeg: null,
        estadoIntervalo: ESTADO_INTERVALO.SIN_REFERENCIA,
        esPosibleDuplicado: false,
      };
    }

    const intervaloSeg = anteriorValido
      ? Math.max(0, Math.round((paso.horaEventoMs - anteriorValido.horaEventoMs) / 1000))
      : null;

    const estadoIntervalo = clasificarIntervalo(
      intervaloSeg,
      paso.objetivoSegAplicado,
      paso.umbralInferior ?? UMBRAL_INFERIOR_DEFECTO,
      paso.umbralSuperior ?? UMBRAL_SUPERIOR_DEFECTO
    );

    const esPosibleDuplicado =
      anteriorValido !== null &&
      intervaloSeg === 0 &&
      anteriorValido.vehiculoId === paso.vehiculoId;

    anteriorValido = paso;
    return {
      ...paso,
      intervaloSeg,
      estadoIntervalo,
      esPosibleDuplicado,
    };
  });
}

/**
 * Detecta rachas de pasos consecutivos en un mismo estado dentro de un flujo
 * (por ejemplo, un punto de control y un sentido). Una racha es un grupo de
 * `minimo` o más pasos consecutivos en el estado indicado; los pasos anulados
 * se ignoran y rompen la racha.
 *
 * @param {Array<object>} pasos Pasos del flujo, en cualquier orden.
 * @param {{estado?: string, minimo?: number}} opciones
 * @returns {{
 *   totalRachas: number,
 *   pasosEnRacha: number,
 *   rachaMasLarga: object|null,
 *   rachaActual: object|null,
 *   rachas: Array<object>
 * }}
 */
export function detectarRachas(pasos, { estado = ESTADO_INTERVALO.MUY_JUNTO, minimo = 2 } = {}) {
  if (!Number.isInteger(minimo) || minimo < 1) {
    throw new Error(`La longitud mínima de una racha debe ser un entero >= 1 (${minimo})`);
  }

  const ordenados = [...pasos]
    .filter((p) => p.estadoRegistro !== 'ANULADO')
    .sort((a, b) => {
      const diff = a.horaEventoMs - b.horaEventoMs;
      if (diff !== 0) return diff;
      return String(a.uuid || a.id).localeCompare(String(b.uuid || b.id));
    });

  const grupos = [];
  let actual = [];
  const cerrar = () => {
    if (actual.length >= minimo) grupos.push(actual.slice());
    actual = [];
  };

  for (const paso of ordenados) {
    if (paso.estadoIntervalo === estado) {
      actual.push(paso);
    } else {
      cerrar();
    }
  }
  cerrar();

  const rachas = grupos.map((grupo) => {
    const inicio = grupo[0];
    const fin = grupo[grupo.length - 1];
    return {
      longitud: grupo.length,
      inicioMs: inicio.horaEventoMs,
      finMs: fin.horaEventoMs,
      duracionSeg: Math.max(0, Math.round((fin.horaEventoMs - inicio.horaEventoMs) / 1000)),
      vehiculos: grupo.map((p) => p.numeroInterno ?? p.vehiculoInterno ?? p.vehiculoId ?? null),
      pasos: grupo,
    };
  });

  const rachaMasLarga = rachas.reduce(
    (mejor, r) => (!mejor || r.longitud > mejor.longitud ? r : mejor),
    null
  );
  const ultimoPaso = ordenados[ordenados.length - 1];
  const ultimaRacha = rachas[rachas.length - 1] || null;
  const rachaActual =
    ultimaRacha && ultimoPaso && ultimaRacha.finMs === ultimoPaso.horaEventoMs ? ultimaRacha : null;

  return {
    totalRachas: rachas.length,
    pasosEnRacha: rachas.reduce((acc, r) => acc + r.longitud, 0),
    rachaMasLarga,
    rachaActual,
    rachas,
  };
}

/**
 * Calcula la hora estimada de llegada (ETA) en milisegundos UTC.
 * Fórmula del README: t = d / V × 60 (minutos) => (d / V) * 3600 * 1000 ms.
 * @param {number} horaSalidaMs Timestamp UTC de salida del viaje
 * @param {number} distanciaKm Distancia desde origen (o desde despacho) en km
 * @param {number} velocidadKmH Velocidad media esperada en km/h
 * @returns {number|null}
 */
export function calcularETA(horaSalidaMs, distanciaKm, velocidadKmH) {
  if (!horaSalidaMs || distanciaKm == null || distanciaKm < 0 || !velocidadKmH || velocidadKmH <= 0) {
    return null;
  }
  const tiempoSegundos = Math.round((distanciaKm / velocidadKmH) * 3600);
  return horaSalidaMs + tiempoSegundos * 1000;
}

/**
 * Calcula métricas de planeación del AMC según las fórmulas oficiales del README:
 * - T = L / V × 60 (min)
 * - T_ida ≈ T / 2 (min)
 * - C = T × (1 + h) (min)
 * - q = (60 / i_ida + 60 / i_vuelta) / 2 (veh/h)
 * - H = 60 / q (min)
 * - N = C / H (flota requerida en pico)
 */
export function calcularMetricasAMC({
  longitudKm,
  velocidadKmH,
  intervaloIdaMin,
  intervaloVueltaMin,
  holgura = 0.10,
  distanciaControlKm = null,
}) {
  const L = Number(longitudKm);
  const V = Number(velocidadKmH);
  const iIda = Number(intervaloIdaMin);
  const iVuelta = Number(intervaloVueltaMin);
  const h = Number(holgura);

  if (!(L > 0) || !(V > 0) || !(iIda > 0) || !(iVuelta > 0)) {
    throw new Error('Longitud, velocidad e intervalos deben ser mayores que cero');
  }

  const T = (L / V) * 60;
  const T_ida = T / 2;
  const C = T * (1 + h);
  const q = (60 / iIda + 60 / iVuelta) / 2;
  const H = 60 / q;
  const N = C / H;
  const diferenciaSentidosPct = (Math.abs(iIda - iVuelta) / Math.min(iIda, iVuelta)) * 100;
  const d = distanciaControlKm !== null && distanciaControlKm !== undefined ? Number(distanciaControlKm) : T_ida > 0 ? L / 4 : 0;
  const tiempoPuntoMin = (d / V) * 60;

  return {
    tiempoViajeMin: Number(T.toFixed(2)),
    tiempoSentidoMin: Number(T_ida.toFixed(2)),
    tiempoCicloMin: Number(C.toFixed(2)),
    flujoMedioVehH: Number(q.toFixed(2)),
    intervaloMedioMin: Number(H.toFixed(2)),
    flotaRequerida: Number(N.toFixed(2)),
    flotaEntera: Math.ceil(N),
    diferenciaSentidosPct: Number(diferenciaSentidosPct.toFixed(1)),
    esAsimetrica: diferenciaSentidosPct > 50,
    tiempoPuntoMin: Number(tiempoPuntoMin.toFixed(2)),
  };
}

/**
 * Recalibración de velocidad por media móvil de las últimas N pasadas con tiempo real de tramo.
 * Recibe las muestras de la más reciente a la más antigua y usa las primeras N válidas.
 * @param {Array<{distanciaKm: number, duracionSeg: number}>} muestras
 * @param {number} n Ventana móvil (por defecto N = 20)
 * @returns {{velocidadKmH: number|null, muestrasUsadas: number}}
 */
export function recalibrarVelocidadMediaMovil(muestras, n = 20) {
  const validas = muestras
    .filter((m) => m.distanciaKm > 0 && m.duracionSeg > 30)
    .slice(0, n)
    .map((m) => (m.distanciaKm / (m.duracionSeg / 3600)))
    .filter((v) => v >= 5 && v <= 60);

  if (validas.length === 0) {
    return { velocidadKmH: null, muestrasUsadas: 0 };
  }
  const suma = validas.reduce((acc, v) => acc + v, 0);
  return {
    velocidadKmH: Number((suma / validas.length).toFixed(2)),
    muestrasUsadas: validas.length,
  };
}

/**
 * Convierte segundos desde medianoche en HH:MM:SS para GTFS frequencies.txt.
 */
function formatoHoraGTFS(segundos) {
  const hh = String(Math.floor(segundos / 3600)).padStart(2, '0');
  const mm = String(Math.floor((segundos % 3600) / 60)).padStart(2, '0');
  const ss = String(segundos % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Genera un feed GTFS completo a partir del modelo de datos de MotiRuta.
 * Incluye agency.txt, calendar.txt, stops.txt, routes.txt, trips.txt,
 * stop_times.txt, frequencies.txt, feed_info.txt y shapes.txt cuando hay
 * coordenadas de los puntos de control.
 *
 * @param {{
 *   rutas: Array<object>,
 *   sentidos: Array<object>,
 *   configuraciones: Array<object>,
 *   puntosControl: Array<object>,
 *   relojes?: Array<object>,
 *   agencia?: object,
 *   fechaInicio?: string,
 *   fechaFin?: string,
 *   version?: string
 * }} datos
 */
export function generarGTFS({
  rutas,
  sentidos,
  configuraciones,
  puntosControl,
  relojes = [],
  agencia = {},
  fechaInicio = '20260101',
  fechaFin = '20261231',
  version = 'demo-2022',
}) {
  const agency = {
    id: 'AMC',
    nombre: 'Área Metropolitana de Cúcuta',
    url: 'https://www.amc.gov.co',
    zonaHoraria: 'America/Bogota',
    idioma: 'es',
    ...agencia,
  };

  const escapar = (valor) => String(valor ?? '').replace(/"/g, '""');

  const agencyHeader = 'agency_id,agency_name,agency_url,agency_timezone,agency_lang';
  const agencyRows = [
    [agency.id, `"${escapar(agency.nombre)}"`, `"${escapar(agency.url)}"`, agency.zonaHoraria, agency.idioma].join(','),
  ];

  const calendarHeader =
    'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date';
  const calendarRows = [`HABILES,1,1,1,1,1,1,1,${fechaInicio},${fechaFin}`];

  const stopsHeader = 'stop_id,stop_name,stop_lat,stop_lon';
  const stopsRows = puntosControl.map(
    (p) => `PC_${p.id},"${escapar(p.nombre)}",${p.lat},${p.lon}`
  );

  const routesHeader = 'route_id,agency_id,route_short_name,route_long_name,route_type';
  const routesRows = rutas.map(
    (r) => `${r.codigo},${agency.id},${r.codigo},"${escapar(r.nombre)}",3`
  );

  // Primera salida y velocidad de referencia por sentido (la franja más temprana).
  const referenciaPorSentido = new Map();
  for (const c of configuraciones) {
    const clave = `${c.rutaCodigo}_${c.sentido}`;
    const previa = referenciaPorSentido.get(clave);
    if (!previa || c.segundoInicio < previa.segundoInicio) {
      referenciaPorSentido.set(clave, c);
    }
  }

  const stopsPorSentido = new Map();
  for (const r of relojes) {
    if (r.lat === null || r.lat === undefined || r.lon === null || r.lon === undefined) continue;
    const clave = `${r.rutaCodigo}_${r.sentido}`;
    if (!stopsPorSentido.has(clave)) stopsPorSentido.set(clave, []);
    stopsPorSentido.get(clave).push(r);
  }
  for (const lista of stopsPorSentido.values()) {
    lista.sort((a, b) => Number(a.orden) - Number(b.orden));
  }

  const shapes = [];
  const tripsHeader = 'route_id,service_id,trip_id,direction_id,trip_headsign,shape_id';
  const tripsRows = sentidos.map((s) => {
    const clave = `${s.rutaCodigo}_${s.sentido}`;
    const dirId = s.sentido === 'IDA' ? 0 : 1;
    const headsign = escapar(s.destinoNombre || s.sentido);
    const paradas = stopsPorSentido.get(clave) || [];
    const shapeId = paradas.length >= 2 ? `${clave}_shape` : '';
    if (paradas.length >= 2) {
      let distancia = 0;
      paradas.forEach((p, idx) => {
        if (idx > 0) {
          const prev = paradas[idx - 1];
          const dLat = Number(p.lat) - Number(prev.lat);
          const dLon = Number(p.lon) - Number(prev.lon);
          distancia += Math.sqrt(dLat * dLat + dLon * dLon) * 111;
        }
        shapes.push(
          `${shapeId},${p.lat},${p.lon},${idx + 1},${distancia.toFixed(3)}`
        );
      });
    }
    return `${s.rutaCodigo},HABILES,${clave},${dirId},"${headsign}",${shapeId}`;
  });

  const freqHeader = 'trip_id,start_time,end_time,headway_secs,exact_times';
  const freqRows = configuraciones.map((c) => {
    return `${c.rutaCodigo}_${c.sentido},${formatoHoraGTFS(c.segundoInicio)},${formatoHoraGTFS(c.segundoFin)},${c.intervaloSeg},0`;
  });

  const stopTimesHeader =
    'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type';
  const stopTimesRows = [];
  for (const s of sentidos) {
    const clave = `${s.rutaCodigo}_${s.sentido}`;
    const paradas = stopsPorSentido.get(clave) || [];
    if (paradas.length === 0) continue;
    const referencia = referenciaPorSentido.get(clave);
    const inicioSeg = referencia ? referencia.segundoInicio : 0;
    const velocidadKmH =
      (referencia && Number(referencia.velocidadKmH)) ||
      Number(s.velocidadEsperadaKmH) ||
      16;
    let ultimoSeg = -1;
    paradas.forEach((p, idx) => {
      const distanciaKm = Number(p.distanciaOrigenKm) || 0;
      let segundo = inicioSeg + Math.round((distanciaKm / velocidadKmH) * 3600);
      if (segundo <= ultimoSeg) segundo = ultimoSeg + 60;
      ultimoSeg = segundo;
      stopTimesRows.push(
        `${clave},${formatoHoraGTFS(segundo)},${formatoHoraGTFS(segundo)},PC_${p.puntoControlId},${idx + 1},0,0`
      );
    });
  }

  const feedHeader =
    'feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version';
  const feedRows = [
    `"MotiRuta AMC","https://www.amc.gov.co","es",${fechaInicio},${fechaFin},"${escapar(version)}"`,
  ];

  const archivos = {
    'agency.txt': [agencyHeader, ...agencyRows].join('\n'),
    'calendar.txt': [calendarHeader, ...calendarRows].join('\n'),
    'stops.txt': [stopsHeader, ...stopsRows].join('\n'),
    'routes.txt': [routesHeader, ...routesRows].join('\n'),
    'trips.txt': [tripsHeader, ...tripsRows].join('\n'),
    'stop_times.txt': [stopTimesHeader, ...stopTimesRows].join('\n'),
    'frequencies.txt': [freqHeader, ...freqRows].join('\n'),
    'feed_info.txt': [feedHeader, ...feedRows].join('\n'),
  };

  if (shapes.length > 0) {
    archivos['shapes.txt'] = [
      'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled',
      ...shapes,
    ].join('\n');
  }

  return archivos;
}
