import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  crearBaseDatos,
  recalcularSecuenciaEnDB,
  resolverConfigVigente,
  PASSWORD_DEMO,
} from './db/database.js';
import { hashPassword, verificarPassword } from './auth/passwords.js';
import {
  crearSesion,
  resolverSesion,
  revocarSesion,
  limpiarSesiones,
} from './auth/sessions.js';
import {
  calcularETA,
  calcularMetricasAMC,
  detectarRachas,
  generarGTFS,
  recalibrarVelocidadMediaMovil,
  UMBRAL_INFERIOR_DEFECTO,
  UMBRAL_SUPERIOR_DEFECTO,
} from './domain/intervalos.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const LIMITE_CUERPO_BYTES = 256 * 1024;
const MAX_DIAS_OFFLINE = 30;
const MAX_DESFASE_FUTURO_MS = 5 * 60 * 1000;
// Hash señuelo para igualar el costo de verificación cuando el usuario no existe.
const HASH_FALSO = hashPassword('motiruta-usuario-inexistente');

const ROLES_LECTURA = ['PLANILLERO', 'DESPACHADOR', 'ADMIN_EMPRESA', 'COORDINADOR_AMC'];
const ROLES_REGISTRO = ['PLANILLERO', 'DESPACHADOR', 'ADMIN_EMPRESA', 'COORDINADOR_AMC'];
const ROLES_DESPACHO = ['DESPACHADOR', 'ADMIN_EMPRESA', 'COORDINADOR_AMC'];
const ROLES_CONFIG = ['ADMIN_EMPRESA', 'COORDINADOR_AMC'];

class HttpError extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

function hashPayload(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function leerBodyJson(req, limite = LIMITE_CUERPO_BYTES) {
  return new Promise((resolve, reject) => {
    const trozos = [];
    let total = 0;
    let fallado = false;

    const fallar = (status, mensaje) => {
      if (fallado) return;
      fallado = true;
      reject(new HttpError(status, mensaje));
    };

    req.on('data', (chunk) => {
      if (fallado) return;
      total += chunk.length;
      if (total > limite) {
        fallar(413, 'Carga demasiado grande');
        return;
      }
      trozos.push(chunk);
    });

    req.on('end', () => {
      if (fallado) return;
      if (trozos.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(trozos).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'JSON inválido'));
      }
    });

    req.on('error', (err) => {
      if (!fallado) reject(err);
    });
  });
}

function origenesPermitidos() {
  const raw = process.env.MOTIRUTA_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000';
  return raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

const ORIGENES_PERMITIDOS = origenesPermitidos();

function cabecerasCors(req) {
  const origen = req.headers.origin;
  if (!origen) return {};
  const permitido =
    ORIGENES_PERMITIDOS.includes('*') || ORIGENES_PERMITIDOS.includes(origen);
  if (!permitido) return {};
  return {
    'Access-Control-Allow-Origin': origen,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

const CABECERAS_SEGURIDAD = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(self)',
};

const CSP_HTML =
  "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; " +
  "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  "font-src 'self'; connect-src 'self' http://localhost:3000 http://127.0.0.1:3000";

function enviarJson(res, status, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...CABECERAS_SEGURIDAD,
    ...(res.cors || {}),
  });
  res.end(body);
}

function extraerToken(req, urlObj) {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  return urlObj.searchParams.get('token') || null;
}

function esNumero(valor) {
  return typeof valor === 'number' && Number.isFinite(valor);
}

function numeroEntero(valor) {
  const n = Number(valor);
  return Number.isInteger(n) ? n : null;
}

function texto(valor, { min = 1, max = 500 } = {}) {
  if (typeof valor !== 'string') return null;
  const t = valor.trim();
  if (t.length < min || t.length > max) return null;
  return t;
}

function fechaJornadaBogota(ms) {
  return new Date(ms - 5 * 3600 * 1000).toISOString().slice(0, 10);
}

function inicioJornadaMs(ms) {
  const fecha = fechaJornadaBogota(ms);
  return Date.parse(`${fecha}T00:00:00.000Z`) + 5 * 3600 * 1000;
}

function puedeOperarEmpresa(usuario, empresaId) {
  if (!usuario) return false;
  if (usuario.rol === 'COORDINADOR_AMC') return true;
  if (usuario.empresaId === null || usuario.empresaId === undefined) return false;
  return Number(usuario.empresaId) === Number(empresaId);
}

/** Empresa a la que se restringe la lectura, o null para el coordinador AMC. */
function empresaAlcance(usuario) {
  return usuario?.rol === 'COORDINADOR_AMC' ? null : usuario?.empresaId ?? -1;
}

function exigirRol(usuario, roles) {
  if (!usuario || !roles.includes(usuario.rol)) {
    throw new HttpError(403, 'No tiene permisos para esta operación');
  }
}

/**
 * Escapa un campo CSV y neutraliza fórmulas de hoja de cálculo.
 */
export function csvCampo(valor) {
  const textoValor = String(valor ?? '');
  const seguro = /^[=+\-@\t\r]/.test(textoValor) ? `'${textoValor}` : textoValor;
  return `"${seguro.replace(/"/g, '""')}"`;
}


/**
 * Crea la instancia del servidor HTTP de MotiRuta (reutilizable en pruebas).
 */
export function crearAplicacion({
  dbPath = process.env.MOTIRUTA_DB_PATH || path.join(rootDir, 'data', 'motiruta.db'),
  habilitarSimulador = true,
} = {}) {
  const db = crearBaseDatos(dbPath);
  const clientesSse = new Set();
  const intentosLogin = new Map();

  function enTransaccion(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const resultado = fn();
      db.exec('COMMIT');
      return resultado;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // La transacción ya pudo haberse cerrado
      }
      throw err;
    }
  }

  function emitirEvento(tipo, detalle = {}) {
    const payload = `event: ${tipo}\ndata: ${JSON.stringify({ tipo, ...detalle, ts: Date.now() })}\n\n`;
    for (const res of clientesSse) {
      if (res.writableEnded || res.destroyed) {
        clientesSse.delete(res);
        continue;
      }
      // Un usuario de empresa no recibe eventos de otras empresas.
      if (
        res.rol !== 'COORDINADOR_AMC' &&
        detalle.empresaId !== undefined &&
        Number(res.empresaId) !== Number(detalle.empresaId)
      ) {
        continue;
      }
      try {
        res.write(payload);
      } catch {
        clientesSse.delete(res);
      }
    }
  }

  function obtenerOCrearPlanillaAbierta(usuarioId, rutaPuntoControlId, ahoraMs) {
    const fechaJornada = fechaJornadaBogota(ahoraMs);
    let planilla = db
      .prepare(
        `SELECT * FROM planilla
         WHERE ruta_punto_control_id = ? AND estado = 'ABIERTA' AND fecha_jornada = ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(rutaPuntoControlId, fechaJornada);

    if (!planilla) {
      // Cierra planillas abiertas de jornadas anteriores para no mezclar días.
      db.prepare(
        `UPDATE planilla
         SET estado = 'CERRADA', cerrada_en_ms = ?,
             observaciones = COALESCE(observaciones, 'Cierre automático por cambio de jornada')
         WHERE ruta_punto_control_id = ? AND estado = 'ABIERTA' AND fecha_jornada < ?`
      ).run(ahoraMs, rutaPuntoControlId, fechaJornada);

      const info = db
        .prepare(
          `INSERT INTO planilla (usuario_id, ruta_punto_control_id, fecha_jornada, estado, abierta_en_ms)
           VALUES (?, ?, ?, 'ABIERTA', ?)`
        )
        .run(usuarioId || 1, rutaPuntoControlId, fechaJornada, ahoraMs);
      planilla = db.prepare('SELECT * FROM planilla WHERE id = ?').get(Number(info.lastInsertRowid));
    }
    return planilla;
  }

  function registrarPasoInterno(body, usuario) {
    const ahora = Date.now();
    const rutaPuntoControlId = numeroEntero(body.rutaPuntoControlId);
    const vehiculoId = numeroEntero(body.vehiculoId);
    const origenRegistro = body.origenRegistro === 'OFFLINE' ? 'OFFLINE' : 'ONLINE';
    const uuid = texto(body.uuid, { min: 1, max: 100 }) || crypto.randomUUID();
    const opUuid = texto(body.opUuid, { min: 1, max: 100 }) || uuid;

    if (!rutaPuntoControlId || rutaPuntoControlId <= 0) {
      throw new HttpError(400, 'rutaPuntoControlId es obligatorio');
    }
    if (!vehiculoId || vehiculoId <= 0) {
      throw new HttpError(400, 'vehiculoId es obligatorio');
    }

    const rpc = db
      .prepare(
        `SELECT rpc.*, rs.ruta_id, rs.sentido, rs.velocidad_esperada_kmh, rs.intervalo_base_min,
                r.empresa_id, r.codigo AS ruta_codigo, pc.nombre AS punto_nombre
         FROM ruta_punto_control rpc
         JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
         JOIN ruta r ON r.id = rs.ruta_id
         JOIN punto_control pc ON pc.id = rpc.punto_control_id
         WHERE rpc.id = ?`
      )
      .get(rutaPuntoControlId);

    if (!rpc) throw new HttpError(404, 'Punto de control no encontrado');
    exigirRol(usuario, ROLES_REGISTRO);
    if (!puedeOperarEmpresa(usuario, rpc.empresa_id)) {
      throw new HttpError(403, 'No puede registrar pasos de una empresa ajena');
    }

    const vehiculo = db.prepare('SELECT * FROM vehiculo WHERE id = ?').get(vehiculoId);
    if (!vehiculo) throw new HttpError(404, 'Vehículo no encontrado');
    if (!vehiculo.activo) throw new HttpError(409, 'El vehículo está inactivo');
    if (Number(vehiculo.empresa_id) !== Number(rpc.empresa_id)) {
      throw new HttpError(400, 'El vehículo no pertenece a la empresa de la ruta');
    }

    // Hora oficial: el servidor manda en ONLINE. En OFFLINE se acepta la hora
    // declarada por el dispositivo, pero acotada para evitar datos imposibles.
    let horaEventoMs = ahora;
    if (origenRegistro === 'OFFLINE') {
      const declarada = Number(body.horaEventoMs);
      if (!Number.isFinite(declarada)) {
        throw new HttpError(400, 'horaEventoMs inválida para un registro offline');
      }
      const minimo = ahora - MAX_DIAS_OFFLINE * 24 * 3600 * 1000;
      const maximo = ahora + MAX_DESFASE_FUTURO_MS;
      if (declarada < minimo || declarada > maximo) {
        throw new HttpError(400, `La hora offline debe estar entre ${MAX_DIAS_OFFLINE} días atrás y 5 minutos en el futuro`);
      }
      horaEventoMs = Math.round(declarada);
    }

    const payloadCanonico = {
      rutaPuntoControlId,
      vehiculoId,
      horaEventoMs: origenRegistro === 'OFFLINE' ? horaEventoMs : undefined,
    };
    const pHash = hashPayload(payloadCanonico);

    // Idempotencia RN10: mismo opUuid y mismo payload => repetir; distinto => 409.
    const existente = db.prepare('SELECT * FROM paso WHERE op_uuid = ?').get(opUuid);
    if (existente) {
      if (existente.payload_hash !== pHash) {
        return {
          status: 409,
          data: {
            error: 'Conflicto de idempotencia: opUuid ya usado con otra carga',
            pasoId: existente.id,
          },
        };
      }
      return { status: 200, data: { paso: existente, idempotente: true } };
    }

    const cfg = resolverConfigVigente(db, rpc.ruta_sentido_id, rutaPuntoControlId, horaEventoMs);
    const objetivoSeg = cfg ? cfg.intervalo_seg : Math.round(rpc.intervalo_base_min * 60);
    const umbralInf = cfg ? cfg.umbral_inferior : UMBRAL_INFERIOR_DEFECTO;
    const umbralSup = cfg ? cfg.umbral_superior : UMBRAL_SUPERIOR_DEFECTO;

    let viaje = null;
    if (body.viajeId !== undefined && body.viajeId !== null) {
      const viajeId = numeroEntero(body.viajeId);
      if (!viajeId || viajeId <= 0) throw new HttpError(400, 'viajeId inválido');
      viaje = db.prepare('SELECT * FROM viaje WHERE id = ?').get(viajeId);
      if (!viaje) throw new HttpError(400, 'El viaje indicado no existe');
      if (
        Number(viaje.vehiculo_id) !== vehiculoId ||
        Number(viaje.ruta_sentido_id) !== Number(rpc.ruta_sentido_id)
      ) {
        throw new HttpError(400, 'El viaje no corresponde al vehículo y sentido del paso');
      }
    } else {
      viaje = db
        .prepare(
          `SELECT * FROM viaje
           WHERE ruta_sentido_id = ? AND vehiculo_id = ? AND estado = 'EN_RUTA' AND hora_salida_ms <= ?
           ORDER BY hora_salida_ms DESC LIMIT 1`
        )
        .get(rpc.ruta_sentido_id, vehiculoId, horaEventoMs);
    }

    let nuevoId;
    try {
      nuevoId = enTransaccion(() => {
        const planilla = obtenerOCrearPlanillaAbierta(usuario.usuarioId, rutaPuntoControlId, horaEventoMs);
        const info = db
          .prepare(
            `INSERT INTO paso
              (uuid, op_uuid, payload_hash, planilla_id, ruta_punto_control_id, vehiculo_id, viaje_id, usuario_id,
               hora_evento_ms, hora_recepcion_ms, origen_registro, objetivo_seg_aplicado, umbral_inferior, umbral_superior)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            uuid,
            opUuid,
            pHash,
            planilla.id,
            rutaPuntoControlId,
            vehiculoId,
            viaje ? viaje.id : null,
            usuario.usuarioId,
            horaEventoMs,
            ahora,
            origenRegistro,
            objetivoSeg,
            umbralInf,
            umbralSup
          );

        const id = Number(info.lastInsertRowid);
        recalcularSecuenciaEnDB(db, rutaPuntoControlId, horaEventoMs);

        if (viaje && rpc.tipo === 'LLEGADA') {
          db.prepare("UPDATE viaje SET estado = 'FINALIZADO' WHERE id = ?").run(viaje.id);
        }
        return id;
      });
    } catch (err) {
      if (String(err?.message || '').includes('UNIQUE constraint failed')) {
        return { status: 409, data: { error: 'El paso ya existe (uuid u opUuid duplicado)' } };
      }
      throw err;
    }

    const pasoFinal = db
      .prepare(
        `SELECT p.*, v.placa, v.numero_interno AS numeroInterno
         FROM paso p JOIN vehiculo v ON v.id = p.vehiculo_id
         WHERE p.id = ?`
      )
      .get(nuevoId);

    emitirEvento('paso_registrado', {
      empresaId: rpc.empresa_id,
      rutaPuntoControlId,
      pasoId: nuevoId,
      estadoIntervalo: pasoFinal.estado_intervalo,
      numeroInterno: pasoFinal.numeroInterno,
    });

    return { status: 201, data: { paso: pasoFinal, idempotente: false } };
  }

  function obtenerEstadoControl(rutaPuntoControlId) {
    const rpc = db
      .prepare(
        `SELECT rpc.id AS rutaPuntoControlId, rpc.orden, rpc.distancia_origen_km AS distanciaOrigenKm, rpc.tipo,
                pc.id AS puntoControlId, pc.nombre AS puntoNombre, pc.zona, pc.lat, pc.lon,
                rs.id AS rutaSentidoId, rs.sentido, rs.origen_nombre AS origenNombre, rs.destino_nombre AS destinoNombre,
                rs.intervalo_base_min AS intervaloBaseMin, rs.velocidad_esperada_kmh AS velocidadEsperadaKmH,
                r.id AS rutaId, r.codigo AS rutaCodigo, r.nombre AS rutaNombre, r.empresa_id AS empresaId,
                e.nombre AS empresaNombre
         FROM ruta_punto_control rpc
         JOIN punto_control pc ON pc.id = rpc.punto_control_id
         JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
         JOIN ruta r ON r.id = rs.ruta_id
         JOIN empresa e ON e.id = r.empresa_id
         WHERE rpc.id = ?`
      )
      .get(rutaPuntoControlId);

    if (!rpc) return null;

    const ahora = Date.now();
    const fechaJornada = fechaJornadaBogota(ahora);
    const inicioDia = inicioJornadaMs(ahora);
    const cfg = resolverConfigVigente(db, rpc.rutaSentidoId, rutaPuntoControlId, ahora);
    const objetivoSeg = cfg ? cfg.intervalo_seg : Math.round(rpc.intervaloBaseMin * 60);
    const velocidadKmH = cfg ? cfg.velocidad_kmh : rpc.velocidadEsperadaKmH;
    const nombreFranja = cfg ? cfg.nombre_franja : 'Base';

    const planilla = db
      .prepare(
        `SELECT * FROM planilla
         WHERE ruta_punto_control_id = ? AND fecha_jornada = ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(rutaPuntoControlId, fechaJornada);

    const pasos = db
      .prepare(
        `SELECT p.id, p.uuid, p.op_uuid AS opUuid, p.vehiculo_id AS vehiculoId, p.viaje_id AS viajeId,
                p.hora_evento_ms AS horaEventoMs, p.hora_recepcion_ms AS horaRecepcionMs,
                p.origen_registro AS origenRegistro, p.intervalo_seg AS intervaloSeg,
                p.objetivo_seg_aplicado AS objetivoSegAplicado, p.umbral_inferior AS umbralInferior,
                p.umbral_superior AS umbralSuperior, p.estado_intervalo AS estadoIntervalo,
                p.estado_registro AS estadoRegistro, p.motivo_cambio AS motivoCambio, p.version,
                v.placa, v.numero_interno AS numeroInterno
         FROM paso p
         JOIN vehiculo v ON v.id = p.vehiculo_id
         WHERE p.ruta_punto_control_id = ? AND p.hora_evento_ms >= ?
         ORDER BY p.hora_evento_ms DESC, p.uuid DESC
         LIMIT 50`
      )
      .all(rutaPuntoControlId, inicioDia);

    const pasosValidos = pasos.filter((p) => p.estadoRegistro === 'VALIDO');
    const ultimoPaso = pasosValidos[0] || null;

    // Vehículos esperados: viajes EN_RUTA en este sentido que aún no tienen paso válido en este reloj
    const viajesActivos = db
      .prepare(
        `SELECT vj.id AS viajeId, vj.vehiculo_id AS vehiculoId, vj.hora_salida_ms AS horaSalidaMs,
                v.placa, v.numero_interno AS numeroInterno
         FROM viaje vj
         JOIN vehiculo v ON v.id = vj.vehiculo_id
         WHERE vj.ruta_sentido_id = ? AND vj.estado = 'EN_RUTA'
           AND NOT EXISTS (
             SELECT 1 FROM paso p
             WHERE p.viaje_id = vj.id AND p.ruta_punto_control_id = ? AND p.estado_registro = 'VALIDO'
           )
         ORDER BY vj.hora_salida_ms ASC`
      )
      .all(rpc.rutaSentidoId, rutaPuntoControlId);

    const esperados = viajesActivos.map((vj) => {
      const etaMs = calcularETA(vj.horaSalidaMs, rpc.distanciaOrigenKm, velocidadKmH);
      return {
        ...vj,
        etaMs,
        faltanSeg: etaMs ? Math.round((etaMs - ahora) / 1000) : null,
      };
    });

    const ultimoViaje = db
      .prepare(
        `SELECT hora_salida_ms AS horaSalidaMs FROM viaje
         WHERE ruta_sentido_id = ? ORDER BY hora_salida_ms DESC LIMIT 1`
      )
      .get(rpc.rutaSentidoId);

    const proximaSalidaSugeridaMs = ultimoViaje
      ? ultimoViaje.horaSalidaMs + objetivoSeg * 1000
      : ahora;

    const vehiculosEmpresa = db
      .prepare(
        `SELECT id, placa, numero_interno AS numeroInterno
         FROM vehiculo WHERE empresa_id = ? AND activo = 1 ORDER BY numero_interno ASC`
      )
      .all(rpc.empresaId);

    const novedades = db
      .prepare(
        `SELECT n.*, v.numero_interno AS numeroInterno, pc.nombre AS puntoNombre
         FROM novedad n
         LEFT JOIN vehiculo v ON v.id = n.vehiculo_id
         LEFT JOIN punto_control pc ON pc.id = n.punto_control_id
         WHERE n.ruta_sentido_id = ?
         ORDER BY n.creado_en_ms DESC LIMIT 10`
      )
      .all(rpc.rutaSentidoId);

    const conteos = {
      totalValidos: pasosValidos.length,
      bien: pasosValidos.filter((p) => p.estadoIntervalo === 'BIEN').length,
      muyJunto: pasosValidos.filter((p) => p.estadoIntervalo === 'MUY_JUNTO').length,
      hueco: pasosValidos.filter((p) => p.estadoIntervalo === 'HUECO').length,
      sinReferencia: pasosValidos.filter((p) => p.estadoIntervalo === 'SIN_REFERENCIA').length,
      anulados: pasos.filter((p) => p.estadoRegistro === 'ANULADO').length,
    };

    const conIntervalo = pasosValidos.filter((p) => p.intervaloSeg !== null && p.objetivoSegAplicado > 0);
    const intervaloPromedioSeg = conIntervalo.length
      ? Math.round(conIntervalo.reduce((acc, p) => acc + p.intervaloSeg, 0) / conIntervalo.length)
      : null;

    return {
      servidorMs: ahora,
      reloj: rpc,
      configuracionVigente: {
        nombreFranja,
        objetivoSeg,
        velocidadKmH,
        umbralInferior: cfg ? cfg.umbral_inferior : UMBRAL_INFERIOR_DEFECTO,
        umbralSuperior: cfg ? cfg.umbral_superior : UMBRAL_SUPERIOR_DEFECTO,
      },
      planilla,
      ultimoPaso,
      pasos,
      esperados,
      proximaSalidaSugeridaMs,
      vehiculosEmpresa,
      novedades,
      resumen: {
        ...conteos,
        intervaloPromedioSeg,
      },
    };
  }

  // Simulador suave de GPS para los vehículos EN_RUTA
  let timerSimulador = null;
  if (habilitarSimulador) {
    timerSimulador = setInterval(() => {
      try {
        const posiciones = db.prepare('SELECT * FROM gps_posicion').all();
        if (posiciones.length === 0) return;

        const rpcsPorSentido = new Map();
        const rpcsRows = db
          .prepare(
            `SELECT rpc.ruta_sentido_id AS sentidoId, rpc.orden, pc.lat, pc.lon
             FROM ruta_punto_control rpc
             JOIN punto_control pc ON pc.id = rpc.punto_control_id
             ORDER BY rpc.ruta_sentido_id, rpc.orden`
          )
          .all();

        for (const r of rpcsRows) {
          if (!rpcsPorSentido.has(r.sentidoId)) rpcsPorSentido.set(r.sentidoId, []);
          rpcsPorSentido.get(r.sentidoId).push(r);
        }

        const upd = db.prepare(
          `UPDATE gps_posicion SET lat = ?, lon = ?, progreso_ruta = ?, actualizado_en_ms = ?
           WHERE vehiculo_id = ? AND fuente = 'SIMULADOR'`
        );
        const ahora = Date.now();
        for (const pos of posiciones) {
          if (pos.fuente !== 'SIMULADOR') continue;
          const puntos = rpcsPorSentido.get(pos.ruta_sentido_id);
          if (!puntos || puntos.length < 2) continue;

          let nuevoProgreso = pos.progreso_ruta + 0.018;
          if (nuevoProgreso > 0.96) nuevoProgreso = 0.04;

          const maxIdx = puntos.length - 1;
          const posExacta = nuevoProgreso * maxIdx;
          const idx = Math.min(maxIdx - 1, Math.floor(posExacta));
          const frac = posExacta - idx;
          const pA = puntos[idx];
          const pB = puntos[idx + 1];
          const lat = Number((pA.lat + (pB.lat - pA.lat) * frac).toFixed(5));
          const lon = Number((pA.lon + (pB.lon - pA.lon) * frac).toFixed(5));
          upd.run(lat, lon, Number(nuevoProgreso.toFixed(3)), ahora, pos.vehiculo_id);
        }
        emitirEvento('gps_tick', { total: posiciones.length });
      } catch {
        // Ignorar errores transitorios del simulador
      }
    }, 5000);
    timerSimulador.unref();
  }

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    res.cors = cabecerasCors(req);
    const pathname = urlObj.pathname;

    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...CABECERAS_SEGURIDAD, ...res.cors });
        return res.end();
      }

      if (req.method === 'GET' && pathname === '/api/tiempo-servidor') {
        return enviarJson(res, 200, { servidorMs: Date.now() });
      }

      // Autenticación: usuario/contraseña -> token opaco de sesión
      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await leerBodyJson(req);
        const username = texto(body.username, { min: 3, max: 80 });
        const password = typeof body.password === 'string' ? body.password : '';
        if (!username || password.length < 8) {
          return enviarJson(res, 400, { error: 'Usuario y contraseña son obligatorios' });
        }

        const ip = req.socket.remoteAddress || 'desconocida';
        const clave = `${ip}|${username.toLowerCase()}`;
        const ahoraLogin = Date.now();
        const registro = intentosLogin.get(clave);
        if (registro && registro.intentos >= 10 && ahoraLogin < registro.expira) {
          return enviarJson(res, 429, { error: 'Demasiados intentos. Intente más tarde.' });
        }
        if (intentosLogin.size > 5000) intentosLogin.clear();

        const cuenta = db
          .prepare('SELECT * FROM usuario WHERE username = ? AND activo = 1')
          .get(username);
        const valida = verificarPassword(password, cuenta?.password_hash || HASH_FALSO);
        if (!cuenta || !valida) {
          const previo = registro && ahoraLogin < registro.expira ? registro.intentos : 0;
          intentosLogin.set(clave, { intentos: previo + 1, expira: ahoraLogin + 15 * 60 * 1000 });
          return enviarJson(res, 401, { error: 'Credenciales inválidas' });
        }

        intentosLogin.delete(clave);
        limpiarSesiones(db);
        const { token, expiraEnMs } = crearSesion(db, cuenta.id);
        return enviarJson(res, 200, {
          token,
          expiraEnMs,
          usuario: {
            id: cuenta.id,
            empresaId: cuenta.empresa_id,
            username: cuenta.username,
            nombreCompleto: cuenta.nombre_completo,
            rol: cuenta.rol,
          },
        });
      }

      // SSE: EventSource no permite cabeceras, así que el token va por query.
      if (req.method === 'GET' && pathname === '/api/eventos') {
        const tokenSse = extraerToken(req, urlObj);
        const usuarioSse = resolverSesion(db, tokenSse);
        if (!usuarioSse) return enviarJson(res, 401, { error: 'No autenticado' });

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          ...CABECERAS_SEGURIDAD,
          ...res.cors,
        });
        res.write(`event: conectado\ndata: ${JSON.stringify({ servidorMs: Date.now() })}\n\n`);
        res.rol = usuarioSse.rol;
        res.empresaId = usuarioSse.empresaId;
        res.token = tokenSse;
        clientesSse.add(res);
        const latido = setInterval(() => {
          if (res.writableEnded || res.destroyed) return;
          // Si la sesión fue revocada o expiró, cerramos el stream.
          if (!resolverSesion(db, res.token)) {
            clearInterval(latido);
            try {
              res.end();
            } catch {}
            clientesSse.delete(res);
            return;
          }
          try {
            res.write(': latido\n\n');
          } catch {
            clearInterval(latido);
          }
        }, 25000);
        latido.unref?.();
        req.on('close', () => {
          clearInterval(latido);
          clientesSse.delete(res);
        });
        return;
      }

      // A partir de aquí toda la API exige sesión válida.
      const token = extraerToken(req, urlObj);
      const usuario = resolverSesion(db, token);
      if (pathname.startsWith('/api/') && !usuario) {
        return enviarJson(res, 401, { error: 'No autenticado' });
      }

      if (req.method === 'GET' && pathname === '/api/auth/me') {
        return enviarJson(res, 200, { usuario });
      }

      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        revocarSesion(db, token);
        // Cierra cualquier stream SSE abierto con ese mismo token.
        for (const cliente of clientesSse) {
          if (cliente.token !== token) continue;
          try {
            cliente.end();
          } catch {}
          clientesSse.delete(cliente);
        }
        return enviarJson(res, 200, { ok: true });
      }

      // Bootstrap de catálogos
      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const usuarios = db
          .prepare('SELECT id, empresa_id AS empresaId, username, nombre_completo AS nombreCompleto, rol FROM usuario')
          .all();
        const empresas = db.prepare('SELECT id, nombre, nit FROM empresa ORDER BY nombre').all();
        const puntosControl = db.prepare('SELECT id, nombre, zona, lat, lon, es_terminal AS esTerminal FROM punto_control ORDER BY id').all();
        const rutas = db
          .prepare(
            `SELECT r.id, r.codigo, r.nombre, r.corredor, r.longitud_km AS longitudKm, r.velocidad_base_kmh AS velocidadBaseKmH,
                    r.holgura, r.empresa_id AS empresaId, e.nombre AS empresaNombre
             FROM ruta r JOIN empresa e ON e.id = r.empresa_id
             ORDER BY r.codigo`
          )
          .all();

        const sentidos = db
          .prepare(
            `SELECT rs.id, rs.ruta_id AS rutaId, rs.sentido, rs.origen_nombre AS origenNombre,
                    rs.destino_nombre AS destinoNombre, rs.intervalo_base_min AS intervaloBaseMin,
                    rs.velocidad_esperada_kmh AS velocidadEsperadaKmH
             FROM ruta_sentido rs ORDER BY rs.ruta_id, rs.sentido`
          )
          .all();

        const relojes = db
          .prepare(
            `SELECT rpc.id AS rutaPuntoControlId, rpc.ruta_sentido_id AS rutaSentidoId,
                    rpc.punto_control_id AS puntoControlId, rpc.orden, rpc.distancia_origen_km AS distanciaOrigenKm, rpc.tipo,
                    pc.nombre AS puntoNombre, pc.zona, pc.lat, pc.lon,
                    rs.sentido, r.codigo AS rutaCodigo, r.nombre AS rutaNombre, r.empresa_id AS empresaId
             FROM ruta_punto_control rpc
             JOIN punto_control pc ON pc.id = rpc.punto_control_id
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             ORDER BY r.codigo, rs.sentido, rpc.orden`
          )
          .all();

        const vehiculos = db
          .prepare('SELECT id, empresa_id AS empresaId, placa, numero_interno AS numeroInterno, activo FROM vehiculo ORDER BY numero_interno')
          .all();

        // Alcance por empresa: solo el coordinador AMC ve todo el sistema.
        const alcance = usuario.rol === 'COORDINADOR_AMC' ? null : usuario.empresaId;
        const filtrar = (lista) =>
          alcance === null
            ? lista
            : lista.filter((x) => Number(x.empresaId) === Number(alcance));
        const rutasVisibles = filtrar(rutas);
        const idsRutas = new Set(rutasVisibles.map((r) => r.id));
        const sentidosVisibles = sentidos.filter((s) => idsRutas.has(s.rutaId));
        const codigosRuta = new Set(rutasVisibles.map((r) => r.codigo));

        return enviarJson(res, 200, {
          servidorMs: Date.now(),
          usuarios: alcance === null ? usuarios : usuarios.filter((u) => Number(u.empresaId) === Number(alcance)),
          empresas: alcance === null ? empresas : empresas.filter((e) => Number(e.id) === Number(alcance)),
          puntosControl,
          rutas: rutasVisibles,
          sentidos: sentidosVisibles,
          relojes: alcance === null ? relojes : relojes.filter((r) => codigosRuta.has(r.rutaCodigo)),
          vehiculos: filtrar(vehiculos),
        });
      }

      // Estado completo de un reloj / punto de control
      if (req.method === 'GET' && pathname === '/api/control/estado') {
        const rpcId = numeroEntero(urlObj.searchParams.get('rutaPuntoControlId'));
        if (!rpcId) return enviarJson(res, 400, { error: 'rutaPuntoControlId es obligatorio' });
        exigirRol(usuario, ROLES_LECTURA);
        const estado = obtenerEstadoControl(rpcId);
        if (!estado) return enviarJson(res, 404, { error: 'Reloj no encontrado' });
        if (!puedeOperarEmpresa(usuario, estado.reloj.empresaId)) {
          return enviarJson(res, 403, { error: 'No puede consultar relojes de otra empresa' });
        }
        return enviarJson(res, 200, estado);
      }

      // Registrar paso
      if (req.method === 'POST' && pathname === '/api/pasos') {
        const body = await leerBodyJson(req);
        const resultado = registrarPasoInterno(body, usuario);
        return enviarJson(res, resultado.status, resultado.data);
      }

      // Sincronizar lote offline
      if (req.method === 'POST' && pathname === '/api/pasos/sincronizar') {
        const body = await leerBodyJson(req);
        const operaciones = Array.isArray(body.operaciones) ? body.operaciones.slice(0, 100) : [];
        const resultados = [];
        for (const op of operaciones) {
          try {
            const r = registrarPasoInterno({ ...op, origenRegistro: 'OFFLINE' }, usuario);
            resultados.push({
              opUuid: op?.opUuid || null,
              status: r.status,
              idempotente: Boolean(r.data?.idempotente),
              error: r.data?.error || null,
              pasoId: r.data?.paso?.id || null,
            });
          } catch (err) {
            if (!(err instanceof HttpError)) throw err;
            resultados.push({
              opUuid: op?.opUuid || null,
              status: err.status,
              idempotente: false,
              error: err.message,
              pasoId: null,
            });
          }
        }
        return enviarJson(res, 200, { procesadas: resultados.length, resultados });
      }

      // Corregir hora o vehículo de un paso
      const matchCorregir = pathname.match(/^\/api\/pasos\/(\d+)$/);
      if (req.method === 'PATCH' && matchCorregir) {
        const pasoId = numeroEntero(matchCorregir[1]);
        const body = await leerBodyJson(req);
        const paso = db.prepare('SELECT * FROM paso WHERE id = ?').get(pasoId);
        if (!paso) return enviarJson(res, 404, { error: 'Paso no encontrado' });

        const rpc = db
          .prepare(
            `SELECT rpc.id, rpc.ruta_sentido_id, rpc.tipo, r.empresa_id
             FROM ruta_punto_control rpc
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             WHERE rpc.id = ?`
          )
          .get(paso.ruta_punto_control_id);
        if (!rpc) return enviarJson(res, 404, { error: 'Reloj del paso no encontrado' });

        exigirRol(usuario, ROLES_REGISTRO);
        if (!puedeOperarEmpresa(usuario, rpc.empresa_id)) {
          return enviarJson(res, 403, { error: 'No puede corregir pasos de otra empresa' });
        }
        if (paso.estado_registro === 'ANULADO') {
          return enviarJson(res, 409, { error: 'No se puede corregir un paso anulado' });
        }

        const motivo = texto(body.motivo, { min: 3, max: 300 });
        if (!motivo) {
          return enviarJson(res, 400, { error: 'El motivo de corrección es obligatorio (3 a 300 caracteres)' });
        }
        if (body.version !== undefined && Number(body.version) !== paso.version) {
          return enviarJson(res, 409, { error: 'Versión desactualizada; recargue la planilla' });
        }

        const ahora = Date.now();
        let nuevaHora = paso.hora_evento_ms;
        if (body.horaEventoMs !== undefined) {
          const candidata = Number(body.horaEventoMs);
          const minimo = ahora - MAX_DIAS_OFFLINE * 24 * 3600 * 1000;
          const maximo = ahora + MAX_DESFASE_FUTURO_MS;
          if (!Number.isFinite(candidata) || candidata < minimo || candidata > maximo) {
            return enviarJson(res, 400, { error: 'horaEventoMs fuera del rango permitido' });
          }
          nuevaHora = Math.round(candidata);
        }

        let nuevoVehiculoId = paso.vehiculo_id;
        if (body.vehiculoId !== undefined) {
          const candidato = numeroEntero(body.vehiculoId);
          const vehiculo = candidato ? db.prepare('SELECT * FROM vehiculo WHERE id = ?').get(candidato) : null;
          if (!vehiculo) return enviarJson(res, 400, { error: 'El vehículo indicado no existe' });
          if (!vehiculo.activo) return enviarJson(res, 409, { error: 'El vehículo está inactivo' });
          if (Number(vehiculo.empresa_id) !== Number(rpc.empresa_id)) {
            return enviarJson(res, 400, { error: 'El vehículo no pertenece a la empresa de la ruta' });
          }
          nuevoVehiculoId = candidato;
        }

        const cfg = resolverConfigVigente(db, rpc.ruta_sentido_id, paso.ruta_punto_control_id, nuevaHora);
        const nuevoObj = cfg ? cfg.intervalo_seg : paso.objetivo_seg_aplicado;
        const nuevoInf = cfg ? cfg.umbral_inferior : paso.umbral_inferior;
        const nuevoSup = cfg ? cfg.umbral_superior : paso.umbral_superior;

        // Reasociar el viaje coherente con la nueva hora/vehículo.
        const viaje = db
          .prepare(
            `SELECT * FROM viaje
             WHERE ruta_sentido_id = ? AND vehiculo_id = ? AND hora_salida_ms <= ?
             ORDER BY hora_salida_ms DESC LIMIT 1`
          )
          .get(rpc.ruta_sentido_id, nuevoVehiculoId, nuevaHora);

        enTransaccion(() => {
          db.prepare(
            `UPDATE paso
             SET hora_evento_ms = ?, vehiculo_id = ?, viaje_id = ?, objetivo_seg_aplicado = ?,
                 umbral_inferior = ?, umbral_superior = ?,
                 origen_registro = 'EDITADO', motivo_cambio = ?, version = version + 1
             WHERE id = ?`
          ).run(
            nuevaHora,
            nuevoVehiculoId,
            viaje ? viaje.id : null,
            nuevoObj,
            nuevoInf,
            nuevoSup,
            motivo,
            pasoId
          );

          const actualizado = db.prepare('SELECT * FROM paso WHERE id = ?').get(pasoId);
          db.prepare(
            `INSERT INTO auditoria_paso (paso_id, usuario_id, accion, motivo, antes_json, despues_json, creado_en_ms)
             VALUES (?, ?, 'CORREGIR', ?, ?, ?, ?)`
          ).run(pasoId, usuario.usuarioId, motivo, JSON.stringify(paso), JSON.stringify(actualizado), Date.now());

          recalcularSecuenciaEnDB(db, paso.ruta_punto_control_id, nuevaHora);

          if (viaje && rpc.tipo === 'LLEGADA') {
            db.prepare("UPDATE viaje SET estado = 'FINALIZADO' WHERE id = ?").run(viaje.id);
          }
        });

        emitirEvento('paso_corregido', { empresaId: rpc.empresa_id, rutaPuntoControlId: paso.ruta_punto_control_id, pasoId });
        return enviarJson(res, 200, { paso: db.prepare('SELECT * FROM paso WHERE id = ?').get(pasoId) });
      }

      // Anular un paso
      const matchAnular = pathname.match(/^\/api\/pasos\/(\d+)\/anular$/);
      if (req.method === 'POST' && matchAnular) {
        const pasoId = numeroEntero(matchAnular[1]);
        const body = await leerBodyJson(req);
        const paso = db.prepare('SELECT * FROM paso WHERE id = ?').get(pasoId);
        if (!paso) return enviarJson(res, 404, { error: 'Paso no encontrado' });
        if (paso.estado_registro === 'ANULADO') {
          return enviarJson(res, 409, { error: 'El paso ya está anulado' });
        }

        const rpc = db
          .prepare(
            `SELECT r.empresa_id
             FROM ruta_punto_control rpc
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             WHERE rpc.id = ?`
          )
          .get(paso.ruta_punto_control_id);
        exigirRol(usuario, ROLES_REGISTRO);
        if (!rpc || !puedeOperarEmpresa(usuario, rpc.empresa_id)) {
          return enviarJson(res, 403, { error: 'No puede anular pasos de otra empresa' });
        }

        const motivo = texto(body.motivo ?? 'Registro equivocado en punto', { min: 3, max: 300 });
        if (!motivo) return enviarJson(res, 400, { error: 'El motivo es obligatorio (3 a 300 caracteres)' });

        enTransaccion(() => {
          db.prepare(
            `UPDATE paso SET estado_registro = 'ANULADO', motivo_cambio = ?, version = version + 1 WHERE id = ?`
          ).run(motivo, pasoId);

          const actualizado = db.prepare('SELECT * FROM paso WHERE id = ?').get(pasoId);
          db.prepare(
            `INSERT INTO auditoria_paso (paso_id, usuario_id, accion, motivo, antes_json, despues_json, creado_en_ms)
             VALUES (?, ?, 'ANULAR', ?, ?, ?, ?)`
          ).run(pasoId, usuario.usuarioId, motivo, JSON.stringify(paso), JSON.stringify(actualizado), Date.now());

          recalcularSecuenciaEnDB(db, paso.ruta_punto_control_id, paso.hora_evento_ms);
        });

        emitirEvento('paso_anulado', { empresaId: rpc.empresa_id, rutaPuntoControlId: paso.ruta_punto_control_id, pasoId });
        return enviarJson(res, 200, { ok: true, pasoId });
      }

      // Despachar nuevo viaje
      if (req.method === 'POST' && pathname === '/api/viajes/despachar') {
        const body = await leerBodyJson(req);
        const rutaSentidoId = numeroEntero(body.rutaSentidoId);
        const vehiculoId = numeroEntero(body.vehiculoId);
        if (!rutaSentidoId || !vehiculoId) {
          return enviarJson(res, 400, { error: 'rutaSentidoId y vehiculoId requeridos' });
        }

        exigirRol(usuario, ROLES_DESPACHO);

        const sentido = db
          .prepare(
            `SELECT rs.id, r.empresa_id
             FROM ruta_sentido rs JOIN ruta r ON r.id = rs.ruta_id
             WHERE rs.id = ?`
          )
          .get(rutaSentidoId);
        if (!sentido) return enviarJson(res, 404, { error: 'Sentido de ruta no encontrado' });

        const vehiculo = db.prepare('SELECT * FROM vehiculo WHERE id = ?').get(vehiculoId);
        if (!vehiculo) return enviarJson(res, 404, { error: 'Vehículo no encontrado' });
        if (!vehiculo.activo) return enviarJson(res, 409, { error: 'El vehículo está inactivo' });
        if (
          Number(vehiculo.empresa_id) !== Number(sentido.empresa_id) ||
          !puedeOperarEmpresa(usuario, sentido.empresa_id)
        ) {
          return enviarJson(res, 403, { error: 'El vehículo o la ruta no pertenecen a su empresa' });
        }

        const ahora = Date.now();
        let viajeId;
        enTransaccion(() => {
          // Finalizar viaje previo activo del mismo vehículo (RN04)
          db.prepare("UPDATE viaje SET estado = 'FINALIZADO' WHERE vehiculo_id = ? AND estado = 'EN_RUTA'").run(vehiculoId);

          const info = db
            .prepare(
              `INSERT INTO viaje (ruta_sentido_id, vehiculo_id, hora_salida_ms, estado, despachado_por_id)
               VALUES (?, ?, ?, 'EN_RUTA', ?)`
            )
            .run(rutaSentidoId, vehiculoId, ahora, usuario.usuarioId);
          viajeId = Number(info.lastInsertRowid);

          // Posicionar vehículo al inicio del sentido en el mapa GPS
          const primerPunto = db
            .prepare(
              `SELECT pc.lat, pc.lon FROM ruta_punto_control rpc
               JOIN punto_control pc ON pc.id = rpc.punto_control_id
               WHERE rpc.ruta_sentido_id = ? ORDER BY rpc.orden ASC LIMIT 1`
            )
            .get(rutaSentidoId);
          if (primerPunto) {
            db.prepare(
              `INSERT OR REPLACE INTO gps_posicion
                (vehiculo_id, ruta_sentido_id, lat, lon, progreso_ruta, velocidad_kmh, fuente, actualizado_en_ms)
               VALUES (?, ?, ?, ?, 0.02, 16.0, 'SIMULADOR', ?)`
            ).run(vehiculoId, rutaSentidoId, primerPunto.lat, primerPunto.lon, ahora);
          }
        });

        emitirEvento('viaje_despachado', { empresaId: sentido.empresa_id, rutaSentidoId, vehiculoId, viajeId });
        return enviarJson(res, 201, { viajeId, horaSalidaMs: ahora });
      }

      // Cerrar planilla
      if (req.method === 'POST' && pathname === '/api/planillas/cerrar') {
        const body = await leerBodyJson(req);
        const planillaId = numeroEntero(body.planillaId);
        if (!planillaId) return enviarJson(res, 400, { error: 'planillaId requerido' });
        if (Number(body.pendientesLocales || 0) > 0) {
          return enviarJson(res, 409, { error: 'No se puede cerrar la planilla con registros offline pendientes' });
        }

        exigirRol(usuario, ROLES_REGISTRO);
        const planilla = db
          .prepare(
            `SELECT pl.*, r.empresa_id
             FROM planilla pl
             JOIN ruta_punto_control rpc ON rpc.id = pl.ruta_punto_control_id
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             WHERE pl.id = ?`
          )
          .get(planillaId);
        if (!planilla) return enviarJson(res, 404, { error: 'Planilla no encontrada' });
        if (!puedeOperarEmpresa(usuario, planilla.empresa_id)) {
          return enviarJson(res, 403, { error: 'No puede cerrar planillas de otra empresa' });
        }
        if (planilla.estado === 'CERRADA') {
          return enviarJson(res, 409, { error: 'La planilla ya está cerrada' });
        }

        const ahora = Date.now();
        const observaciones = texto(body.observaciones, { min: 0, max: 500 }) || 'Turno cerrado sin pendientes';
        db.prepare("UPDATE planilla SET estado = 'CERRADA', cerrada_en_ms = ?, observaciones = ? WHERE id = ?").run(
          ahora,
          observaciones,
          planillaId
        );
        emitirEvento('planilla_cerrada', { empresaId: planilla.empresa_id, planillaId });
        return enviarJson(res, 200, { ok: true, cerradaEnMs: ahora });
      }

      // Registrar novedad
      if (req.method === 'POST' && pathname === '/api/novedades') {
        const body = await leerBodyJson(req);
        const rutaSentidoId = numeroEntero(body.rutaSentidoId);
        const tipo = texto(body.tipo, { min: 2, max: 40 });
        const descripcion = texto(body.descripcion, { min: 3, max: 500 });
        if (!rutaSentidoId || !tipo || !descripcion) {
          return enviarJson(res, 400, { error: 'rutaSentidoId, tipo y descripcion son requeridos' });
        }

        exigirRol(usuario, ROLES_LECTURA);
        const sentido = db
          .prepare(
            `SELECT rs.id, r.empresa_id
             FROM ruta_sentido rs JOIN ruta r ON r.id = rs.ruta_id
             WHERE rs.id = ?`
          )
          .get(rutaSentidoId);
        if (!sentido) return enviarJson(res, 404, { error: 'Sentido de ruta no encontrado' });
        if (!puedeOperarEmpresa(usuario, sentido.empresa_id)) {
          return enviarJson(res, 403, { error: 'No puede reportar novedades de otra empresa' });
        }

        const severidad = ['BAJA', 'MEDIA', 'ALTA'].includes(body.severidad) ? body.severidad : 'MEDIA';
        const puntoControlId = body.puntoControlId ? numeroEntero(body.puntoControlId) : null;
        const vehiculoId = body.vehiculoId ? numeroEntero(body.vehiculoId) : null;
        if (puntoControlId && !db.prepare('SELECT 1 FROM punto_control WHERE id = ?').get(puntoControlId)) {
          return enviarJson(res, 400, { error: 'El punto de control indicado no existe' });
        }
        if (vehiculoId) {
          const veh = db.prepare('SELECT empresa_id FROM vehiculo WHERE id = ?').get(vehiculoId);
          if (!veh || Number(veh.empresa_id) !== Number(sentido.empresa_id)) {
            return enviarJson(res, 400, { error: 'El vehículo indicado no pertenece a la empresa de la ruta' });
          }
        }

        const ahora = Date.now();
        const info = db
          .prepare(
            `INSERT INTO novedad (ruta_sentido_id, punto_control_id, vehiculo_id, usuario_id, tipo, descripcion, severidad, creado_en_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(rutaSentidoId, puntoControlId, vehiculoId, usuario.usuarioId, tipo, descripcion, severidad, ahora);
        emitirEvento('novedad_creada', { empresaId: sentido.empresa_id, rutaSentidoId, id: Number(info.lastInsertRowid) });
        return enviarJson(res, 201, { id: Number(info.lastInsertRowid), creadoEnMs: ahora });
      }

      // Catálogo detallado de rutas AMC + configuraciones de intervalo + relojes
      if (req.method === 'GET' && pathname === '/api/rutas') {
        exigirRol(usuario, ROLES_LECTURA);
        const alcance = empresaAlcance(usuario);
        const rutas = db
          .prepare(
            `SELECT r.*, e.nombre AS empresaNombre
             FROM ruta r JOIN empresa e ON e.id = r.empresa_id ORDER BY r.codigo`
          )
          .all()
          .filter((r) => alcance === null || Number(r.empresa_id) === Number(alcance));

        const sentidos = db.prepare('SELECT * FROM ruta_sentido ORDER BY ruta_id, sentido').all();
        const configs = db.prepare('SELECT * FROM config_intervalo WHERE vigente = 1 ORDER BY segundo_inicio').all();
        const relojes = db
          .prepare(
            `SELECT rpc.*, pc.nombre AS puntoNombre, pc.zona, pc.lat, pc.lon
             FROM ruta_punto_control rpc
             JOIN punto_control pc ON pc.id = rpc.punto_control_id
             ORDER BY rpc.orden`
          )
          .all();

        const enriquecidas = rutas.map((r) => {
          const sRuta = sentidos.filter((s) => s.ruta_id === r.id).map((s) => ({
            ...s,
            relojes: relojes.filter((rpc) => rpc.ruta_sentido_id === s.id),
            franjas: configs.filter((c) => c.ruta_sentido_id === s.id),
          }));
          const sIda = sRuta.find((s) => s.sentido === 'IDA');
          const sVuelta = sRuta.find((s) => s.sentido === 'VUELTA');
          let amc = null;
          if (sIda && sVuelta) {
            amc = calcularMetricasAMC({
              longitudKm: r.longitud_km,
              velocidadKmH: r.velocidad_base_kmh,
              intervaloIdaMin: sIda.intervalo_base_min,
              intervaloVueltaMin: sVuelta.intervalo_base_min,
              holgura: r.holgura,
            });
          }
          return { ...r, sentidos: sRuta, metricasAMC: amc };
        });

        return enviarJson(res, 200, { rutas: enriquecidas });
      }

      // Actualizar intervalo / velocidad de una franja
      const matchCfg = pathname.match(/^\/api\/rutas\/(\d+)\/config-intervalo$/);
      if (req.method === 'POST' && matchCfg) {
        const sentidoId = numeroEntero(matchCfg[1]);
        const body = await leerBodyJson(req);
        const configId = body.configId ? numeroEntero(body.configId) : null;
        const intervaloMin = Number(body.intervaloMin);
        const velocidadKmH = Number(body.velocidadKmH);
        const tieneInf = body.umbralInferior !== undefined && body.umbralInferior !== null && body.umbralInferior !== '';
        const tieneSup = body.umbralSuperior !== undefined && body.umbralSuperior !== null && body.umbralSuperior !== '';
        const umbralInferior = tieneInf ? Number(body.umbralInferior) : null;
        const umbralSuperior = tieneSup ? Number(body.umbralSuperior) : null;

        if (!(intervaloMin >= 0.5 && intervaloMin <= 120) || !(velocidadKmH >= 5 && velocidadKmH <= 80)) {
          return enviarJson(res, 400, { error: 'intervaloMin (0.5–120) y velocidadKmH (5–80) fuera de rango' });
        }
        if (tieneInf && !(umbralInferior >= 0.1 && umbralInferior <= 0.95)) {
          return enviarJson(res, 400, { error: 'umbralInferior debe estar entre 0.1 y 0.95 veces H' });
        }
        if (tieneSup && !(umbralSuperior >= 1.05 && umbralSuperior <= 5)) {
          return enviarJson(res, 400, { error: 'umbralSuperior debe estar entre 1.05 y 5 veces H' });
        }
        if (tieneInf && tieneSup && umbralInferior >= umbralSuperior) {
          return enviarJson(res, 400, { error: 'umbralInferior debe ser menor que umbralSuperior' });
        }
        if (!configId && (tieneInf || tieneSup)) {
          return enviarJson(res, 400, { error: 'Los umbrales de servicio se configuran por franja horaria' });
        }

        exigirRol(usuario, ROLES_CONFIG);
        const sentido = db
          .prepare(
            `SELECT rs.id, r.empresa_id FROM ruta_sentido rs
             JOIN ruta r ON r.id = rs.ruta_id WHERE rs.id = ?`
          )
          .get(sentidoId);
        if (!sentido) return enviarJson(res, 404, { error: 'Sentido de ruta no encontrado' });
        if (!puedeOperarEmpresa(usuario, sentido.empresa_id)) {
          return enviarJson(res, 403, { error: 'No puede configurar rutas de otra empresa' });
        }

        if (configId) {
          const info = db
            .prepare(
              `UPDATE config_intervalo
               SET intervalo_seg = ?, velocidad_kmh = ?,
                   umbral_inferior = COALESCE(?, umbral_inferior),
                   umbral_superior = COALESCE(?, umbral_superior)
               WHERE id = ? AND ruta_sentido_id = ?`
            )
            .run(
              Math.round(intervaloMin * 60),
              velocidadKmH,
              umbralInferior,
              umbralSuperior,
              configId,
              sentidoId
            );
          if (Number(info.changes) === 0) {
            return enviarJson(res, 404, { error: 'Franja horaria no encontrada para este sentido' });
          }

          // Calibración masiva: replicar umbrales a todas las franjas del sentido.
          if (body.aplicarUmbralesTodas && (tieneInf || tieneSup)) {
            db.prepare(
              `UPDATE config_intervalo
               SET umbral_inferior = COALESCE(?, umbral_inferior),
                   umbral_superior = COALESCE(?, umbral_superior)
               WHERE ruta_sentido_id = ?`
            ).run(umbralInferior, umbralSuperior, sentidoId);
          }
        } else {
          db.prepare('UPDATE ruta_sentido SET intervalo_base_min = ?, velocidad_esperada_kmh = ? WHERE id = ?').run(
            intervaloMin,
            velocidadKmH,
            sentidoId
          );
        }
        emitirEvento('config_actualizada', { empresaId: sentido.empresa_id, sentidoId });
        return enviarJson(res, 200, { ok: true });
      }

      // Agregar nuevo punto de control a un sentido
      const matchAddReloj = pathname.match(/^\/api\/rutas\/(\d+)\/relojes$/);
      if (req.method === 'POST' && matchAddReloj) {
        const sentidoId = numeroEntero(matchAddReloj[1]);
        const body = await leerBodyJson(req);
        const puntoControlId = numeroEntero(body.puntoControlId);
        const distanciaKm = Number(body.distanciaOrigenKm);
        const tipo = ['DESPACHO', 'RELOJ', 'LLEGADA'].includes(body.tipo) ? body.tipo : 'RELOJ';

        if (!puntoControlId || !Number.isFinite(distanciaKm) || distanciaKm < 0 || distanciaKm > 200) {
          return enviarJson(res, 400, { error: 'puntoControlId y distanciaOrigenKm (0–200 km) son obligatorios' });
        }

        exigirRol(usuario, ROLES_CONFIG);
        const sentido = db
          .prepare(
            `SELECT rs.id, r.empresa_id FROM ruta_sentido rs
             JOIN ruta r ON r.id = rs.ruta_id WHERE rs.id = ?`
          )
          .get(sentidoId);
        if (!sentido) return enviarJson(res, 404, { error: 'Sentido de ruta no encontrado' });
        if (!puedeOperarEmpresa(usuario, sentido.empresa_id)) {
          return enviarJson(res, 403, { error: 'No puede configurar rutas de otra empresa' });
        }
        if (!db.prepare('SELECT 1 FROM punto_control WHERE id = ?').get(puntoControlId)) {
          return enviarJson(res, 404, { error: 'Punto de control no encontrado' });
        }
        if (
          db
            .prepare('SELECT 1 FROM ruta_punto_control WHERE ruta_sentido_id = ? AND punto_control_id = ?')
            .get(sentidoId, puntoControlId)
        ) {
          return enviarJson(res, 409, { error: 'Ese punto de control ya está asociado al sentido' });
        }

        const maxOrden = db
          .prepare('SELECT COALESCE(MAX(orden), 0) AS m FROM ruta_punto_control WHERE ruta_sentido_id = ?')
          .get(sentidoId).m;

        const info = db
          .prepare(
            `INSERT INTO ruta_punto_control (ruta_sentido_id, punto_control_id, orden, distancia_origen_km, tipo)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(sentidoId, puntoControlId, maxOrden + 1, distanciaKm, tipo);

        emitirEvento('config_actualizada', { empresaId: sentido.empresa_id, sentidoId });
        return enviarJson(res, 201, { rutaPuntoControlId: Number(info.lastInsertRowid) });
      }

      // Recalibración de velocidad por media móvil (N = 20)
      const matchRecalibrar = pathname.match(/^\/api\/rutas\/(\d+)\/recalibrar$/);
      if (req.method === 'POST' && matchRecalibrar) {
        const sentidoId = numeroEntero(matchRecalibrar[1]);

        exigirRol(usuario, ROLES_CONFIG);
        const sentido = db
          .prepare(
            `SELECT rs.id, r.empresa_id FROM ruta_sentido rs
             JOIN ruta r ON r.id = rs.ruta_id WHERE rs.id = ?`
          )
          .get(sentidoId);
        if (!sentido) return enviarJson(res, 404, { error: 'Sentido de ruta no encontrado' });
        if (!puedeOperarEmpresa(usuario, sentido.empresa_id)) {
          return enviarJson(res, 403, { error: 'No puede configurar rutas de otra empresa' });
        }

        const muestrasRaw = db
          .prepare(
            `SELECT rpc.distancia_origen_km AS distanciaKm,
                    ((p.hora_evento_ms - vj.hora_salida_ms) / 1000.0) AS duracionSeg
             FROM paso p
             JOIN viaje vj ON vj.id = p.viaje_id AND vj.vehiculo_id = p.vehiculo_id
             JOIN ruta_punto_control rpc ON rpc.id = p.ruta_punto_control_id
             WHERE vj.ruta_sentido_id = ? AND p.estado_registro = 'VALIDO' AND rpc.distancia_origen_km > 0
             ORDER BY p.hora_evento_ms DESC LIMIT 20`
          )
          .all(sentidoId);

        const resultado = recalibrarVelocidadMediaMovil(muestrasRaw, 20);
        if (resultado.velocidadKmH) {
          db.prepare('UPDATE ruta_sentido SET velocidad_esperada_kmh = ? WHERE id = ?').run(
            resultado.velocidadKmH,
            sentidoId
          );
          emitirEvento('config_actualizada', { empresaId: sentido.empresa_id, sentidoId });
        }
        return enviarJson(res, 200, resultado);
      }

      // Mapa en vivo: flota GPS + puntos de control + rutas
      if (req.method === 'GET' && pathname === '/api/gps/flota') {
        exigirRol(usuario, ROLES_LECTURA);
        const alcance = empresaAlcance(usuario);
        const flota = db
          .prepare(
            `SELECT g.vehiculo_id AS vehiculoId, g.ruta_sentido_id AS rutaSentidoId,
                    g.lat, g.lon, g.progreso_ruta AS progresoRuta, g.velocidad_kmh AS velocidadKmH,
                    g.fuente, g.actualizado_en_ms AS actualizadoEnMs,
                    v.placa, v.numero_interno AS numeroInterno,
                    rs.sentido, rs.origen_nombre AS origenNombre, rs.destino_nombre AS destinoNombre,
                    rs.intervalo_base_min AS intervaloBaseMin,
                    r.codigo AS rutaCodigo, r.nombre AS rutaNombre, e.nombre AS empresaNombre,
                    r.empresa_id AS empresaId
             FROM gps_posicion g
             JOIN vehiculo v ON v.id = g.vehiculo_id
             JOIN ruta_sentido rs ON rs.id = g.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             JOIN empresa e ON e.id = r.empresa_id
             ORDER BY r.codigo, g.progreso_ruta DESC`
          )
          .all()
          .filter((f) => alcance === null || Number(f.empresaId) === Number(alcance));

        const puntos = db.prepare('SELECT * FROM punto_control ORDER BY id').all();
        const trazados = db
          .prepare(
            `SELECT rs.id AS rutaSentidoId, r.codigo AS rutaCodigo, rs.sentido, pc.lat, pc.lon, pc.nombre AS puntoNombre, rpc.orden,
                    r.empresa_id AS empresaId
             FROM ruta_punto_control rpc
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             JOIN punto_control pc ON pc.id = rpc.punto_control_id
             ORDER BY rs.id, rpc.orden`
          )
          .all()
          .filter((t) => alcance === null || Number(t.empresaId) === Number(alcance));

        return enviarJson(res, 200, { servidorMs: Date.now(), flota, puntos, trazados });
      }

      // Pulso GPS manual / Modo Conductor
      if (req.method === 'POST' && pathname === '/api/gps/pulso') {
        const body = await leerBodyJson(req);
        const vehiculoId = numeroEntero(body.vehiculoId);
        const rutaSentidoId = numeroEntero(body.rutaSentidoId);
        const lat = Number(body.lat);
        const lon = Number(body.lon);
        const velocidadKmH = Number(body.velocidadKmH ?? 16);
        const progresoRuta = Number(body.progresoRuta ?? 0.5);

        if (!vehiculoId || !rutaSentidoId) {
          return enviarJson(res, 400, { error: 'vehiculoId y rutaSentidoId son requeridos' });
        }
        if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
          return enviarJson(res, 400, { error: 'Coordenadas inválidas' });
        }
        if (!(velocidadKmH >= 0 && velocidadKmH <= 120) || !(progresoRuta >= 0 && progresoRuta <= 1)) {
          return enviarJson(res, 400, { error: 'Velocidad o progreso fuera de rango' });
        }

        exigirRol(usuario, ROLES_LECTURA);

        const sentido = db
          .prepare(
            `SELECT rs.id, r.empresa_id FROM ruta_sentido rs
             JOIN ruta r ON r.id = rs.ruta_id WHERE rs.id = ?`
          )
          .get(rutaSentidoId);
        if (!sentido) return enviarJson(res, 404, { error: 'Sentido de ruta no encontrado' });
        const vehiculo = db.prepare('SELECT empresa_id FROM vehiculo WHERE id = ?').get(vehiculoId);
        if (!vehiculo) return enviarJson(res, 404, { error: 'Vehículo no encontrado' });
        if (
          Number(vehiculo.empresa_id) !== Number(sentido.empresa_id) ||
          !puedeOperarEmpresa(usuario, sentido.empresa_id)
        ) {
          return enviarJson(res, 403, { error: 'No puede transmitir GPS de una empresa ajena' });
        }

        const fuente = body.fuente === 'SIMULADOR' ? 'SIMULADOR' : 'CONDUCTOR_GPS';
        const ahora = Date.now();
        db.prepare(
          `INSERT OR REPLACE INTO gps_posicion
            (vehiculo_id, ruta_sentido_id, lat, lon, progreso_ruta, velocidad_kmh, fuente, actualizado_en_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(vehiculoId, rutaSentidoId, lat, lon, progresoRuta, velocidadKmH, fuente, ahora);

        emitirEvento('gps_tick', { empresaId: sentido.empresa_id, vehiculoId });
        return enviarJson(res, 200, { ok: true, actualizadoEnMs: ahora });
      }

      // Reportes Fase 4
      if (req.method === 'GET' && pathname === '/api/reportes/resumen') {
        exigirRol(usuario, ROLES_LECTURA);
        const alcance = empresaAlcance(usuario);
        const filtroEmpresa = alcance === null ? '' : ' AND r.empresa_id = ?';
        const paramsEmpresa = alcance === null ? [] : [alcance];
        const pasosValidos = db
          .prepare(
            `SELECT p.id, p.uuid, p.vehiculo_id AS vehiculoId,
                    p.intervalo_seg AS intervaloSeg, p.objetivo_seg_aplicado AS objetivoSeg,
                    p.estado_intervalo AS estadoIntervalo, p.hora_evento_ms AS horaEventoMs,
                    p.estado_registro AS estadoRegistro,
                    v.numero_interno AS numeroInterno,
                    r.codigo AS rutaCodigo, r.nombre AS rutaNombre, rs.sentido,
                    rpc.id AS rutaPuntoControlId, pc.nombre AS puntoNombre
             FROM paso p
             JOIN vehiculo v ON v.id = p.vehiculo_id
             JOIN ruta_punto_control rpc ON rpc.id = p.ruta_punto_control_id
             JOIN punto_control pc ON pc.id = rpc.punto_control_id
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             WHERE p.estado_registro = 'VALIDO'${filtroEmpresa}
             ORDER BY p.hora_evento_ms ASC, p.uuid ASC`
          )
          .all(...paramsEmpresa);

        const total = pasosValidos.length;
        const bien = pasosValidos.filter((p) => p.estadoIntervalo === 'BIEN').length;
        const muyJunto = pasosValidos.filter((p) => p.estadoIntervalo === 'MUY_JUNTO').length;
        const hueco = pasosValidos.filter((p) => p.estadoIntervalo === 'HUECO').length;
        const sinRef = pasosValidos.filter((p) => p.estadoIntervalo === 'SIN_REFERENCIA').length;

        const porRutaMap = new Map();
        for (const p of pasosValidos) {
          const clave = `${p.rutaCodigo} ${p.sentido}`;
          if (!porRutaMap.has(clave)) {
            porRutaMap.set(clave, {
              clave,
              rutaCodigo: p.rutaCodigo,
              rutaNombre: p.rutaNombre,
              sentido: p.sentido,
              total: 0,
              bien: 0,
              muyJunto: 0,
              hueco: 0,
              sumaIntervalo: 0,
              conIntervalo: 0,
              objetivoSeg: p.objetivoSeg,
            });
          }
          const item = porRutaMap.get(clave);
          item.total += 1;
          if (p.estadoIntervalo === 'BIEN') item.bien += 1;
          if (p.estadoIntervalo === 'MUY_JUNTO') item.muyJunto += 1;
          if (p.estadoIntervalo === 'HUECO') item.hueco += 1;
          if (p.intervaloSeg !== null) {
            item.sumaIntervalo += p.intervaloSeg;
            item.conIntervalo += 1;
          }
        }

        const porRuta = [...porRutaMap.values()].map((r) => ({
          ...r,
          cumplimientoPct: r.total > 0 ? Math.round((r.bien / r.total) * 100) : 0,
          intervaloPromedioSeg: r.conIntervalo > 0 ? Math.round(r.sumaIntervalo / r.conIntervalo) : null,
        }));

        // Rachas: grupos de 2+ pasos consecutivos MUY_JUNTO en el mismo reloj y sentido.
        const flujos = new Map();
        for (const p of pasosValidos) {
          const clave = `${p.rutaCodigo}|${p.sentido}|${p.rutaPuntoControlId}`;
          if (!flujos.has(clave)) flujos.set(clave, []);
          flujos.get(clave).push(p);
        }

        const todasLasRachas = [];
        for (const [clave, pasosFlujo] of flujos) {
          const resultado = detectarRachas(pasosFlujo);
          for (const racha of resultado.rachas) {
            const muestra = pasosFlujo[0];
            todasLasRachas.push({
              ...racha,
              clave: `${muestra.rutaCodigo} ${muestra.sentido} · ${muestra.puntoNombre}`,
              rutaCodigo: muestra.rutaCodigo,
              rutaNombre: muestra.rutaNombre,
              sentido: muestra.sentido,
              puntoNombre: muestra.puntoNombre,
              rutaPuntoControlId: muestra.rutaPuntoControlId,
              pasos: undefined,
            });
          }
        }

        todasLasRachas.sort((a, b) => b.longitud - a.longitud || b.finMs - a.finMs);
        const rachas = {
          totalRachas: todasLasRachas.length,
          pasosEnRacha: todasLasRachas.reduce((acc, r) => acc + r.longitud, 0),
          rachaMasLarga: todasLasRachas[0] || null,
          recientes: todasLasRachas.slice(0, 6),
        };

        const novedadesRecientes = db
          .prepare(
            `SELECT n.*, r.codigo AS rutaCodigo, rs.sentido, pc.nombre AS puntoNombre
             FROM novedad n
             JOIN ruta_sentido rs ON rs.id = n.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             LEFT JOIN punto_control pc ON pc.id = n.punto_control_id
             WHERE 1 = 1${filtroEmpresa}
             ORDER BY n.creado_en_ms DESC LIMIT 15`
          )
          .all(...paramsEmpresa);

        const auditoriaReciente = db
          .prepare(
            `SELECT a.id, a.paso_id AS pasoId, a.accion, a.motivo, a.creado_en_ms AS creadoEnMs, u.nombre_completo AS usuario
             FROM auditoria_paso a
             LEFT JOIN usuario u ON u.id = a.usuario_id
             LEFT JOIN paso p ON p.id = a.paso_id
             LEFT JOIN ruta_punto_control rpc ON rpc.id = p.ruta_punto_control_id
             LEFT JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             LEFT JOIN ruta r ON r.id = rs.ruta_id
             WHERE 1 = 1${filtroEmpresa}
             ORDER BY a.creado_en_ms DESC LIMIT 15`
          )
          .all(...paramsEmpresa);

        return enviarJson(res, 200, {
          globales: {
            total,
            bien,
            muyJunto,
            hueco,
            sinRef,
            cumplimientoPct: total - sinRef > 0 ? Math.round((bien / (total - sinRef)) * 100) : 0,
          },
          porRuta,
          rachas,
          novedadesRecientes,
          auditoriaReciente,
        });
      }

      // Diagnóstico de datos, cobertura operativa y trazabilidad de fuentes.
      if (req.method === 'GET' && pathname === '/api/diagnostico') {
        exigirRol(usuario, ROLES_LECTURA);
        const alcance = empresaAlcance(usuario);
        const filtroRuta = alcance === null ? '' : ' WHERE r.empresa_id = ?';
        const filtroRutaY = alcance === null ? '' : ' AND r.empresa_id = ?';
        const params = alcance === null ? [] : [alcance];
        const ahora = Date.now();

        const rutas = db
          .prepare(
            `SELECT r.id, r.codigo, r.nombre, r.longitud_km AS longitudKm,
                    r.velocidad_base_kmh AS velocidadBaseKmH, r.holgura,
                    e.nombre AS empresaNombre
             FROM ruta r JOIN empresa e ON e.id = r.empresa_id${filtroRuta}
             ORDER BY r.codigo`
          )
          .all(...params);

        const sentidos = db
          .prepare(
            `SELECT rs.id, rs.ruta_id AS rutaId, rs.sentido,
                    rs.intervalo_base_min AS intervaloBaseMin,
                    rs.velocidad_esperada_kmh AS velocidadEsperadaKmH,
                    COUNT(rpc.id) AS relojes,
                    (SELECT COUNT(*) FROM config_intervalo c
                     WHERE c.ruta_sentido_id = rs.id AND c.vigente = 1) AS franjas
             FROM ruta_sentido rs
             JOIN ruta r ON r.id = rs.ruta_id
             LEFT JOIN ruta_punto_control rpc ON rpc.ruta_sentido_id = rs.id
             ${alcance === null ? '' : 'WHERE r.empresa_id = ?'}
             GROUP BY rs.id
             ORDER BY rs.ruta_id, rs.sentido`
          )
          .all(...params);

        const sentidosPorRuta = new Map();
        for (const s of sentidos) {
          if (!sentidosPorRuta.has(s.rutaId)) sentidosPorRuta.set(s.rutaId, []);
          sentidosPorRuta.get(s.rutaId).push(s);
        }

        const rutasConSentidos = rutas.map((r) => ({
          ...r,
          sentidos: sentidosPorRuta.get(r.id) || [],
        }));

        const asimetricas = rutasConSentidos
          .map((r) => {
            const ida = r.sentidos.find((s) => s.sentido === 'IDA');
            const vuelta = r.sentidos.find((s) => s.sentido === 'VUELTA');
            if (!ida || !vuelta) return null;
            const minimo = Math.min(ida.intervaloBaseMin, vuelta.intervaloBaseMin);
            if (!(minimo > 0)) return null;
            const diferenciaPct =
              (Math.abs(ida.intervaloBaseMin - vuelta.intervaloBaseMin) / minimo) * 100;
            return diferenciaPct > 50
              ? {
                  codigo: r.codigo,
                  nombre: r.nombre,
                  intervaloIdaMin: ida.intervaloBaseMin,
                  intervaloVueltaMin: vuelta.intervaloBaseMin,
                  diferenciaPct: Number(diferenciaPct.toFixed(1)),
                }
              : null;
          })
          .filter(Boolean);

        const incompletas = rutasConSentidos
          .filter((r) => !r.sentidos.some((s) => s.sentido === 'IDA') || !r.sentidos.some((s) => s.sentido === 'VUELTA'))
          .map((r) => ({ codigo: r.codigo, nombre: r.nombre }));

        const sentidosSinReloj = sentidos
          .filter((s) => Number(s.relojes) === 0)
          .map((s) => ({ rutaId: s.rutaId, sentido: s.sentido }));
        const sentidosSinFranja = sentidos
          .filter((s) => Number(s.franjas) === 0)
          .map((s) => ({ rutaId: s.rutaId, sentido: s.sentido }));
        const sentidosCompletos = sentidos.filter(
          (s) => Number(s.relojes) > 0 && Number(s.franjas) > 0
        ).length;
        const coberturaPct = sentidos.length
          ? Math.round((sentidosCompletos / sentidos.length) * 100)
          : 0;

        const totalEmpresas = db
          .prepare(`SELECT COUNT(*) AS total FROM empresa${alcance === null ? '' : ' WHERE id = ?'}`)
          .get(...params).total;
        const totalVehiculos = db
          .prepare(
            `SELECT COUNT(*) AS total FROM vehiculo WHERE activo = 1${alcance === null ? '' : ' AND empresa_id = ?'}`
          )
          .get(...params).total;
        const totalPuntos = db.prepare('SELECT COUNT(*) AS total FROM punto_control').get().total;
        const pasos24h = db
          .prepare(
            `SELECT COUNT(*) AS total
             FROM paso p
             JOIN ruta_punto_control rpc ON rpc.id = p.ruta_punto_control_id
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             WHERE p.hora_evento_ms >= ?${filtroRutaY}`
          )
          .get(ahora - 24 * 3600 * 1000, ...params).total;
        const ultimaActividadMs = db
          .prepare(
            `SELECT MAX(p.hora_recepcion_ms) AS ms
             FROM paso p
             JOIN ruta_punto_control rpc ON rpc.id = p.ruta_punto_control_id
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             WHERE 1 = 1${filtroRutaY}`
          )
          .get(...params).ms;

        const advertencias = [
          'Los datos de rutas son de demostración (22 rutas sintéticas) y no reemplazan los datos oficiales del AMC.',
          'Vigencia aproximada: 2022. Antes de producción se debe verificar la Resolución 066 de 2026 y las rutas autorizadas.',
        ];
        if (sentidosSinReloj.length > 0) {
          advertencias.push(
            `${sentidosSinReloj.length} sentido(s) no tienen puntos de control: no se pueden tomar lecturas en ellos.`
          );
        }
        if (sentidosSinFranja.length > 0) {
          advertencias.push(
            `${sentidosSinFranja.length} sentido(s) no tienen franja horaria vigente: usan el intervalo base.`
          );
        }
        if (incompletas.length > 0) {
          advertencias.push(
            `${incompletas.length} ruta(s) no tienen ambos sentidos (IDA y VUELTA) y no pueden calcular flota.`
          );
        }
        if (totalVehiculos === 0) {
          advertencias.push('No hay vehículos activos disponibles para operar las rutas.');
        }

        return enviarJson(res, 200, {
          actualizadoMs: ahora,
          alcance: alcance === null ? 'AMC' : 'EMPRESA',
          datos: {
            fuente: 'Diagnóstico Etapa II del Plan de Movilidad Sostenible y Segura del AMC',
            vigencia: '2022 (aproximada)',
            caracter: 'Demostración',
            rutasDemostracion: 22,
            notaGtfs: 'frequencies.txt modela rutas por intervalo; stop_times.txt usa tiempos teóricos d/V.',
          },
          conteos: {
            empresas: totalEmpresas,
            rutas: rutas.length,
            sentidos: sentidos.length,
            relojes: sentidos.reduce((acc, s) => acc + Number(s.relojes), 0),
            franjas: sentidos.reduce((acc, s) => acc + Number(s.franjas), 0),
            puntosControl: totalPuntos,
            vehiculosActivos: totalVehiculos,
            pasosUltimas24h: pasos24h,
            ultimaActividadMs: ultimaActividadMs || null,
          },
          cobertura: {
            sentidosCompletos,
            sentidosSinReloj: sentidosSinReloj.length,
            sentidosSinFranja: sentidosSinFranja.length,
            coberturaPct,
            rutasAsimetricas: asimetricas.length,
            rutasIncompletas: incompletas.length,
          },
          asimetricas: asimetricas.slice(0, 12),
          faltantes: {
            sinReloj: sentidosSinReloj.slice(0, 20),
            sinFranja: sentidosSinFranja.slice(0, 20),
            rutasIncompletas: incompletas.slice(0, 20),
          },
          gtfs: {
            listo: rutas.length > 0 && sentidos.length > 0 && coberturaPct === 100,
            archivos: [
              'agency.txt',
              'calendar.txt',
              'stops.txt',
              'routes.txt',
              'trips.txt',
              'stop_times.txt',
              'frequencies.txt',
              'feed_info.txt',
              'shapes.txt',
            ],
          },
          umbrales: {
            inferior: UMBRAL_INFERIOR_DEFECTO,
            superior: UMBRAL_SUPERIOR_DEFECTO,
            nota: 'Calibrables por franja horaria: racha si h < inferior×H; hueco si h > superior×H.',
          },
          formulas: [
            { magnitud: 'Tiempo de viaje ida y vuelta', formula: 'T = L / V × 60 (min)' },
            { magnitud: 'Tiempo de un sentido', formula: 'T_ida ≈ T / 2' },
            { magnitud: 'Tiempo de ciclo', formula: 'C = T × (1 + h)' },
            { magnitud: 'Flujo medio', formula: 'q = (60/i_ida + 60/i_vuelta) / 2' },
            { magnitud: 'Intervalo medio', formula: 'H = 60 / q' },
            { magnitud: 'Flota requerida en pico', formula: 'N = C / H' },
            { magnitud: 'Hora esperada en un reloj', formula: 't = d / V × 60' },
          ],
          pendientes: [
            { tema: 'Resolución 066 de 2026 y rutas vigentes', accion: 'Derecho de petición al AMC (Ventanilla Única).' },
            { tema: 'Trazado geográfico de cada ruta', accion: 'Pedir archivos al AMC o trazar con GPS en campo.' },
            { tema: 'Intervalos y velocidades actuales', accion: 'Medir en campo en pico, valle y fin de semana.' },
            { tema: 'Función real del planillero y los relojes', accion: 'Entrevistar planilleros y revisar planillas reales.' },
            { tema: 'Horario diario de operación', accion: 'Confirmar con cada empresa.' },
            { tema: 'Equivalencia rutas por nombre y por código', accion: 'Solicitar la tabla al AMC.' },
          ],
          fuentes: [
            'Diagnóstico Etapa II, Plan de Movilidad Sostenible y Segura del AMC (Tablas 5-5 a 5-14 y 5-18).',
            'PMSS Tomo 1 e infografía del SETP (cucuta.gov.co).',
            'Área Metropolitana de Cúcuta (amc.gov.co).',
            'La Opinión, cobertura de tarifas y rutas de busetas.',
            'Artículo de la UFPS sobre un sistema de información de rutas del AMC (acofipapers.org).',
          ],
          advertencias,
        });
      }

      // Exportación GTFS
      if (req.method === 'GET' && pathname === '/api/export/gtfs') {
        exigirRol(usuario, ROLES_LECTURA);
        const alcance = empresaAlcance(usuario);
        const filtroEmpresa = alcance === null ? '' : ' WHERE r.empresa_id = ?';
        const filtroEmpresaY = alcance === null ? '' : ' AND r.empresa_id = ?';
        const paramsEmpresa = alcance === null ? [] : [alcance];
        const rutas = db
          .prepare(
            `SELECT r.codigo, r.nombre FROM ruta r${filtroEmpresa} ORDER BY r.codigo`
          )
          .all(...paramsEmpresa);
        const sentidos = db
          .prepare(
            `SELECT r.codigo AS rutaCodigo, rs.sentido, rs.destino_nombre AS destinoNombre,
                    rs.velocidad_esperada_kmh AS velocidadEsperadaKmH
             FROM ruta_sentido rs JOIN ruta r ON r.id = rs.ruta_id
             WHERE 1 = 1${filtroEmpresaY} ORDER BY r.codigo, rs.sentido`
          )
          .all(...paramsEmpresa);
        const configuraciones = db
          .prepare(
            `SELECT r.codigo AS rutaCodigo, rs.sentido, c.segundo_inicio AS segundoInicio,
                    c.segundo_fin AS segundoFin, c.intervalo_seg AS intervaloSeg,
                    c.velocidad_kmh AS velocidadKmH
             FROM config_intervalo c
             JOIN ruta_sentido rs ON rs.id = c.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             WHERE c.vigente = 1${filtroEmpresaY}
             ORDER BY r.codigo, rs.sentido, c.segundo_inicio`
          )
          .all(...paramsEmpresa);
        const relojes = db
          .prepare(
            `SELECT r.codigo AS rutaCodigo, rs.sentido, rpc.punto_control_id AS puntoControlId,
                    rpc.orden, rpc.distancia_origen_km AS distanciaOrigenKm,
                    pc.nombre AS puntoNombre, pc.lat, pc.lon
             FROM ruta_punto_control rpc
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             JOIN punto_control pc ON pc.id = rpc.punto_control_id
             WHERE 1 = 1${filtroEmpresaY}
             ORDER BY r.codigo, rs.sentido, rpc.orden`
          )
          .all(...paramsEmpresa);
        const puntosControl = db.prepare('SELECT id, nombre, lat, lon FROM punto_control ORDER BY id').all();

        const archivos = generarGTFS({
          rutas,
          sentidos,
          configuraciones,
          puntosControl,
          relojes,
          version: 'demo-2022',
        });
        return enviarJson(res, 200, { archivos });
      }

      // Exportación CSV de planilla del día
      if (req.method === 'GET' && pathname === '/api/export/planilla.csv') {
        exigirRol(usuario, ROLES_LECTURA);
        const alcance = empresaAlcance(usuario);
        const filtroEmpresa = alcance === null ? '' : ' WHERE r.empresa_id = ?';
        const paramsEmpresa = alcance === null ? [] : [alcance];
        const filas = db
          .prepare(
            `SELECT r.codigo AS ruta, rs.sentido, pc.nombre AS punto_control, v.numero_interno AS interno, v.placa,
                    p.hora_evento_ms, p.intervalo_seg, p.objetivo_seg_aplicado, p.estado_intervalo, p.estado_registro,
                    p.origen_registro, p.motivo_cambio
             FROM paso p
             JOIN vehiculo v ON v.id = p.vehiculo_id
             JOIN ruta_punto_control rpc ON rpc.id = p.ruta_punto_control_id
             JOIN punto_control pc ON pc.id = rpc.punto_control_id
             JOIN ruta_sentido rs ON rs.id = rpc.ruta_sentido_id
             JOIN ruta r ON r.id = rs.ruta_id
             ${filtroEmpresa}
             ORDER BY p.hora_evento_ms DESC`
          )
          .all(...paramsEmpresa);

        const header = 'ruta,sentido,punto_control,interno,placa,hora_bogota,intervalo_seg,objetivo_seg,estado_intervalo,estado_registro,origen,motivo';
        const csv = [
          header,
          ...filas.map((f) => {
            const horaLocal = new Date(f.hora_evento_ms - 5 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
            return [
              csvCampo(f.ruta),
              csvCampo(f.sentido),
              csvCampo(f.punto_control),
              csvCampo(f.interno),
              csvCampo(f.placa),
              csvCampo(horaLocal),
              f.intervalo_seg ?? '',
              f.objetivo_seg_aplicado ?? '',
              csvCampo(f.estado_intervalo),
              csvCampo(f.estado_registro),
              csvCampo(f.origen_registro),
              csvCampo(f.motivo_cambio || ''),
            ].join(',');
          }),
        ].join('\n');

        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="motiruta_planilla.csv"',
          ...CABECERAS_SEGURIDAD,
          ...res.cors,
        });
        return res.end(csv);
      }

      // Archivos estáticos de public/ (soporta tanto / como /public/)
      let reqPath = pathname === '/' || pathname === '/public' || pathname === '/public/' ? '/index.html' : pathname;
      if (reqPath.startsWith('/public/')) {
        reqPath = reqPath.slice('/public'.length);
      }
      reqPath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(publicDir, reqPath);
      const dentroDePublic = filePath === publicDir || filePath.startsWith(publicDir + path.sep);
      if (
        dentroDePublic &&
        !path.basename(filePath).startsWith('.') &&
        fs.existsSync(filePath) &&
        fs.statSync(filePath).isFile()
      ) {
        const ext = path.extname(filePath);
        const esHtml = ext === '.html';
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': esHtml || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600',
          ...CABECERAS_SEGURIDAD,
          ...(esHtml ? { 'Content-Security-Policy': CSP_HTML } : {}),
        });
        return fs.createReadStream(filePath).pipe(res);
      }

      return enviarJson(res, 404, { error: 'Recurso no encontrado' });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) {
        console.error('[MotiRuta] Error interno:', err);
      }
      if (res.headersSent) {
        try {
          res.end();
        } catch {}
        return;
      }
      return enviarJson(res, status, {
        error: status >= 500 ? 'Error interno del servidor' : err.message,
      });
    }
  });

  server.cerrarTodo = () => {
    if (timerSimulador) clearInterval(timerSimulador);
    for (const c of clientesSse) {
      try {
        c.end();
      } catch {}
    }
    clientesSse.clear();
    server.closeAllConnections?.();
    server.close();
    try {
      db.close();
    } catch {}
  };

  return { server, db };
}

// Arranque directo
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.MOTIRUTA_HOST || '127.0.0.1';
  const { server } = crearAplicacion();
  server.listen(port, host, () => {
    console.log(`MotiRuta escuchando en http://${host}:${port}`);
    console.log(`Usuarios demo: planillero.atalaya / despachador.centro / coord.amc (contraseña: ${PASSWORD_DEMO})`);
  });

  const cerrar = () => {
    console.log('\nCerrando MotiRuta...');
    server.cerrarTodo();
    process.exit(0);
  };
  process.on('SIGINT', cerrar);
  process.on('SIGTERM', cerrar);
}
