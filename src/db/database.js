import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../auth/passwords.js';
import {
  recalcularSecuencia,
  UMBRAL_INFERIOR_DEFECTO,
  UMBRAL_SUPERIOR_DEFECTO,
} from '../domain/intervalos.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
export const RUTA_CSV_AMC = path.join(rootDir, 'data', 'rutas_amc_calculo.csv');
export const PASSWORD_DEMO = process.env.MOTIRUTA_DEMO_PASSWORD || 'demo1234';

/**
 * Abre e inicializa la base de datos SQLite con el modelo completo de MotiRuta.
 */
export function crearBaseDatos(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS empresa (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      nit TEXT NOT NULL UNIQUE,
      activa INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS usuario (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER REFERENCES empresa(id),
      username TEXT NOT NULL UNIQUE,
      nombre_completo TEXT NOT NULL,
      rol TEXT NOT NULL CHECK (rol IN ('PLANILLERO', 'DESPACHADOR', 'ADMIN_EMPRESA', 'COORDINADOR_AMC')),
      password_hash TEXT,
      activo INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS sesion (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      usuario_id INTEGER NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
      creada_en_ms INTEGER NOT NULL,
      expira_en_ms INTEGER NOT NULL,
      revocada INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS ruta (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER NOT NULL REFERENCES empresa(id),
      codigo TEXT NOT NULL UNIQUE,
      nombre TEXT NOT NULL,
      corredor TEXT NOT NULL,
      longitud_km REAL NOT NULL,
      velocidad_base_kmh REAL NOT NULL,
      holgura REAL NOT NULL DEFAULT 0.10,
      activa INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS ruta_sentido (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruta_id INTEGER NOT NULL REFERENCES ruta(id),
      sentido TEXT NOT NULL CHECK (sentido IN ('IDA', 'VUELTA')),
      origen_nombre TEXT NOT NULL,
      destino_nombre TEXT NOT NULL,
      intervalo_base_min REAL NOT NULL,
      velocidad_esperada_kmh REAL NOT NULL,
      UNIQUE (ruta_id, sentido)
    );

    CREATE TABLE IF NOT EXISTS punto_control (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      zona TEXT NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      es_terminal INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS ruta_punto_control (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruta_sentido_id INTEGER NOT NULL REFERENCES ruta_sentido(id),
      punto_control_id INTEGER NOT NULL REFERENCES punto_control(id),
      orden INTEGER NOT NULL,
      distancia_origen_km REAL NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'RELOJ' CHECK (tipo IN ('DESPACHO', 'RELOJ', 'LLEGADA')),
      UNIQUE (ruta_sentido_id, orden)
    );

    CREATE TABLE IF NOT EXISTS config_intervalo (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruta_sentido_id INTEGER NOT NULL REFERENCES ruta_sentido(id),
      ruta_punto_control_id INTEGER REFERENCES ruta_punto_control(id),
      nombre_franja TEXT NOT NULL,
      segundo_inicio INTEGER NOT NULL,
      segundo_fin INTEGER NOT NULL,
      intervalo_seg INTEGER NOT NULL,
      velocidad_kmh REAL NOT NULL,
      umbral_inferior REAL NOT NULL DEFAULT 0.5,
      umbral_superior REAL NOT NULL DEFAULT 1.5,
      vigente INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS vehiculo (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER NOT NULL REFERENCES empresa(id),
      placa TEXT NOT NULL UNIQUE,
      numero_interno TEXT NOT NULL,
      capacidad INTEGER NOT NULL DEFAULT 24,
      activo INTEGER NOT NULL DEFAULT 1,
      UNIQUE (empresa_id, numero_interno)
    );

    CREATE TABLE IF NOT EXISTS planilla (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario_id INTEGER NOT NULL REFERENCES usuario(id),
      ruta_punto_control_id INTEGER NOT NULL REFERENCES ruta_punto_control(id),
      fecha_jornada TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'ABIERTA' CHECK (estado IN ('ABIERTA', 'CERRADA')),
      abierta_en_ms INTEGER NOT NULL,
      cerrada_en_ms INTEGER,
      observaciones TEXT
    );

    CREATE TABLE IF NOT EXISTS viaje (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruta_sentido_id INTEGER NOT NULL REFERENCES ruta_sentido(id),
      vehiculo_id INTEGER NOT NULL REFERENCES vehiculo(id),
      hora_salida_ms INTEGER NOT NULL,
      estado TEXT NOT NULL DEFAULT 'EN_RUTA' CHECK (estado IN ('EN_RUTA', 'FINALIZADO')),
      despachado_por_id INTEGER REFERENCES usuario(id)
    );

    CREATE TABLE IF NOT EXISTS paso (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT NOT NULL UNIQUE,
      op_uuid TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      planilla_id INTEGER REFERENCES planilla(id),
      ruta_punto_control_id INTEGER NOT NULL REFERENCES ruta_punto_control(id),
      vehiculo_id INTEGER NOT NULL REFERENCES vehiculo(id),
      viaje_id INTEGER REFERENCES viaje(id),
      usuario_id INTEGER REFERENCES usuario(id),
      hora_evento_ms INTEGER NOT NULL,
      hora_recepcion_ms INTEGER NOT NULL,
      origen_registro TEXT NOT NULL DEFAULT 'ONLINE' CHECK (origen_registro IN ('ONLINE', 'OFFLINE', 'EDITADO')),
      intervalo_seg INTEGER,
      objetivo_seg_aplicado INTEGER,
      umbral_inferior REAL NOT NULL DEFAULT 0.5,
      umbral_superior REAL NOT NULL DEFAULT 1.5,
      estado_intervalo TEXT NOT NULL DEFAULT 'SIN_REFERENCIA',
      estado_registro TEXT NOT NULL DEFAULT 'VALIDO' CHECK (estado_registro IN ('VALIDO', 'ANULADO')),
      motivo_cambio TEXT,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS auditoria_paso (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paso_id INTEGER NOT NULL REFERENCES paso(id),
      usuario_id INTEGER REFERENCES usuario(id),
      accion TEXT NOT NULL,
      motivo TEXT NOT NULL,
      antes_json TEXT NOT NULL,
      despues_json TEXT NOT NULL,
      creado_en_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS novedad (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruta_sentido_id INTEGER NOT NULL REFERENCES ruta_sentido(id),
      punto_control_id INTEGER REFERENCES punto_control(id),
      vehiculo_id INTEGER REFERENCES vehiculo(id),
      usuario_id INTEGER REFERENCES usuario(id),
      tipo TEXT NOT NULL,
      descripcion TEXT NOT NULL,
      severidad TEXT NOT NULL DEFAULT 'MEDIA' CHECK (severidad IN ('BAJA', 'MEDIA', 'ALTA')),
      creado_en_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gps_posicion (
      vehiculo_id INTEGER PRIMARY KEY REFERENCES vehiculo(id),
      ruta_sentido_id INTEGER NOT NULL REFERENCES ruta_sentido(id),
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      progreso_ruta REAL NOT NULL DEFAULT 0.0,
      velocidad_kmh REAL NOT NULL DEFAULT 16.0,
      fuente TEXT NOT NULL DEFAULT 'SIMULADOR',
      actualizado_en_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_paso_rpc_hora ON paso (ruta_punto_control_id, hora_evento_ms);
    CREATE INDEX IF NOT EXISTS idx_paso_viaje ON paso (viaje_id);
    CREATE INDEX IF NOT EXISTS idx_paso_planilla ON paso (planilla_id);
    CREATE INDEX IF NOT EXISTS idx_viaje_sentido_estado ON viaje (ruta_sentido_id, estado);
    CREATE INDEX IF NOT EXISTS idx_planilla_rpc_estado ON planilla (ruta_punto_control_id, estado, fecha_jornada);
    CREATE INDEX IF NOT EXISTS idx_novedad_sentido ON novedad (ruta_sentido_id, creado_en_ms);
    CREATE INDEX IF NOT EXISTS idx_auditoria_paso ON auditoria_paso (paso_id, creado_en_ms);
    CREATE INDEX IF NOT EXISTS idx_sesion_usuario ON sesion (usuario_id, expira_en_ms);
  `);

  migrarEsquema(db);
  sembrarDatosIniciales(db);
  asegurarCredencialesDemo(db);
  return db;
}

/**
 * Migraciones incrementales para bases creadas con versiones anteriores.
 * Se ejecutan en cada arranque y son idempotentes.
 */
function migrarEsquema(db) {
  const columnasUsuario = db
    .prepare('PRAGMA table_info(usuario)')
    .all()
    .map((c) => c.name);
  if (!columnasUsuario.includes('password_hash')) {
    db.exec('ALTER TABLE usuario ADD COLUMN password_hash TEXT');
  }
}

/**
 * Garantiza que las cuentas sembradas tengan una contraseña utilizable.
 * En producción se debe cambiar la contraseña demo y definir MOTIRUTA_DEMO_PASSWORD.
 */
function asegurarCredencialesDemo(db) {
  const usuarios = db.prepare('SELECT id FROM usuario WHERE password_hash IS NULL').all();
  if (usuarios.length === 0) return;
  const hashDemo = hashPassword(PASSWORD_DEMO);
  const upd = db.prepare('UPDATE usuario SET password_hash = ? WHERE id = ?');
  for (const u of usuarios) upd.run(hashDemo, u.id);
}

/**
 * Parsea un CSV simple con soporte de comillas.
 */
function leerCSV(rutaCsv) {
  if (!fs.existsSync(rutaCsv)) return [];
  const lineas = fs.readFileSync(rutaCsv, 'utf8').trim().split(/\r?\n/);
  if (lineas.length < 2) return [];
  const headers = lineas[0].split(',');
  return lineas.slice(1).map((linea) => {
    const valores = [];
    let actual = '';
    let enComillas = false;
    for (let i = 0; i < linea.length; i += 1) {
      const ch = linea[i];
      if (ch === '"') {
        enComillas = !enComillas;
      } else if (ch === ',' && !enComillas) {
        valores.push(actual);
        actual = '';
      } else {
        actual += ch;
      }
    }
    valores.push(actual);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = valores[idx];
    });
    return obj;
  });
}

/**
 * Semilla idempotente basada en data/rutas_amc_calculo.csv + relojes y viajes iniciales.
 */
function sembrarDatosIniciales(db) {
  const totalRutas = db.prepare('SELECT COUNT(*) AS c FROM ruta').get().c;
  if (totalRutas > 0) return;

  const csvPath = RUTA_CSV_AMC;
  const filas = leerCSV(csvPath);

  const PUNTOS_CUCUTA = [
    { nombre: 'Terminal Atalaya (Comuneros)', zona: 'Atalaya', lat: 7.9115, lon: -72.5335, esTerminal: 1 },
    { nombre: 'Redoma El Claret', zona: 'Atalaya', lat: 7.9022, lon: -72.5238, esTerminal: 0 },
    { nombre: 'Diagonal Santander (Ventura)', zona: 'Centro', lat: 7.8898, lon: -72.5015, esTerminal: 0 },
    { nombre: 'Parque Santander (Centro)', zona: 'Centro', lat: 7.8861, lon: -72.5055, esTerminal: 1 },
    { nombre: 'Av. Libertadores (El Malecón)', zona: 'Oriente', lat: 7.8888, lon: -72.4932, esTerminal: 0 },
    { nombre: 'Redoma San Mateo', zona: 'San Mateo', lat: 7.8758, lon: -72.4910, esTerminal: 1 },
    { nombre: 'La Libertad (Cancha)', zona: 'La Libertad', lat: 7.8685, lon: -72.4788, esTerminal: 1 },
    { nombre: 'Aeropuerto Camilo Daza', zona: 'Norte', lat: 7.9272, lon: -72.5112, esTerminal: 1 },
    { nombre: 'Los Patios (Km 8)', zona: 'Los Patios', lat: 7.8385, lon: -72.5042, esTerminal: 1 },
    { nombre: 'Villa del Rosario (La Parada)', zona: 'Villa del Rosario', lat: 7.8260, lon: -72.4638, esTerminal: 1 },
    { nombre: 'El Escobal (Puente)', zona: 'Escobal', lat: 7.8935, lon: -72.4695, esTerminal: 1 },
    { nombre: 'El Zulia (Parque)', zona: 'El Zulia', lat: 7.9325, lon: -72.5998, esTerminal: 1 },
    { nombre: 'UFPS (Av. Gran Colombia)', zona: 'Guaimaral', lat: 7.8984, lon: -72.4876, esTerminal: 0 },
    { nombre: 'Cenabastos', zona: 'Norte', lat: 7.9188, lon: -72.4980, esTerminal: 1 },
  ];

  const insPunto = db.prepare(
    'INSERT INTO punto_control (nombre, zona, lat, lon, es_terminal) VALUES (?, ?, ?, ?, ?)'
  );
  const puntoPorNombre = new Map();
  for (const p of PUNTOS_CUCUTA) {
    const info = insPunto.run(p.nombre, p.zona, p.lat, p.lon, p.esTerminal);
    puntoPorNombre.set(p.nombre, Number(info.lastInsertRowid));
  }

  const insEmpresa = db.prepare('INSERT INTO empresa (nombre, nit) VALUES (?, ?)');
  const empresaPorNombre = new Map();
  let nitSeq = 900100100;

  const empresasUnicas = [...new Set(filas.map((f) => f.empresa))];
  if (empresasUnicas.length === 0) {
    empresasUnicas.push('Trasan S.A.', 'Corta Distancia S.A.', 'Trans Tonchalá S.A.');
  }

  for (const emp of empresasUnicas) {
    const info = insEmpresa.run(emp, `${nitSeq++}-1`);
    empresaPorNombre.set(emp, Number(info.lastInsertRowid));
  }

  // Usuarios demo. La contraseña se define con MOTIRUTA_DEMO_PASSWORD (por defecto demo1234).
  const firstEmpresaId = [...empresaPorNombre.values()][0];
  const hashDemo = hashPassword(PASSWORD_DEMO);
  const insUsuario = db.prepare(
    'INSERT INTO usuario (empresa_id, username, nombre_completo, rol, password_hash) VALUES (?, ?, ?, ?, ?)'
  );
  const planilleroId = Number(
    insUsuario.run(firstEmpresaId, 'planillero.atalaya', 'Carlos Mendoza (Planillero)', 'PLANILLERO', hashDemo).lastInsertRowid
  );
  insUsuario.run(firstEmpresaId, 'despachador.centro', 'Laura Rincón (Despachadora)', 'DESPACHADOR', hashDemo);
  insUsuario.run(null, 'coord.amc', 'Ing. Diana Villamizar (AMC)', 'COORDINADOR_AMC', hashDemo);

  const insRuta = db.prepare(
    'INSERT INTO ruta (empresa_id, codigo, nombre, corredor, longitud_km, velocidad_base_kmh, holgura) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insSentido = db.prepare(
    'INSERT INTO ruta_sentido (ruta_id, sentido, origen_nombre, destino_nombre, intervalo_base_min, velocidad_esperada_kmh) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insRpc = db.prepare(
    'INSERT INTO ruta_punto_control (ruta_sentido_id, punto_control_id, orden, distancia_origen_km, tipo) VALUES (?, ?, ?, ?, ?)'
  );
  const insCfg = db.prepare(
    `INSERT INTO config_intervalo
      (ruta_sentido_id, ruta_punto_control_id, nombre_franja, segundo_inicio, segundo_fin, intervalo_seg, velocidad_kmh, umbral_inferior, umbral_superior)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insVeh = db.prepare(
    'INSERT INTO vehiculo (empresa_id, placa, numero_interno, capacidad) VALUES (?, ?, ?, ?)'
  );

  // Asignar corredores realistas de puntos de control según código de ruta
  const CORREDORES_PUNTOS = {
    R01: ['Terminal Atalaya (Comuneros)', 'Redoma El Claret', 'Parque Santander (Centro)', 'El Escobal (Puente)'],
    R02: ['Terminal Atalaya (Comuneros)', 'Redoma El Claret', 'Av. Libertadores (El Malecón)', 'Redoma San Mateo'],
    R03: ['La Libertad (Cancha)', 'Diagonal Santander (Ventura)', 'Parque Santander (Centro)', 'Aeropuerto Camilo Daza'],
    R04: ['Los Patios (Km 8)', 'Redoma San Mateo', 'Diagonal Santander (Ventura)', 'Parque Santander (Centro)'],
    R05: ['Villa del Rosario (La Parada)', 'Redoma San Mateo', 'Av. Libertadores (El Malecón)', 'Parque Santander (Centro)'],
    R06: ['El Zulia (Parque)', 'Terminal Atalaya (Comuneros)', 'Parque Santander (Centro)'],
    R07: ['Redoma El Claret', 'Parque Santander (Centro)', 'Diagonal Santander (Ventura)'],
    R08: ['UFPS (Av. Gran Colombia)', 'Diagonal Santander (Ventura)', 'Parque Santander (Centro)', 'Av. Libertadores (El Malecón)'],
    R09: ['Villa del Rosario (La Parada)', 'Av. Libertadores (El Malecón)', 'Redoma San Mateo'],
    R10: ['Terminal Atalaya (Comuneros)', 'Redoma El Claret', 'Diagonal Santander (Ventura)', 'Parque Santander (Centro)'],
    R11: ['Los Patios (Km 8)', 'Redoma San Mateo', 'UFPS (Av. Gran Colombia)'],
    R12: ['Terminal Atalaya (Comuneros)', 'Cenabastos', 'Parque Santander (Centro)'],
  };

  const sentidosCreados = [];
  const vehiculosPorEmpresa = new Map();

  for (const [idx, row] of filas.entries()) {
    const empresaId = empresaPorNombre.get(row.empresa);
    const L = Number(row.longitud_km);
    const V = Number(row.velocidad_kmh);
    const iIda = Number(row.intervalo_ida_min);
    const iVuelta = Number(row.intervalo_vuelta_min);
    const holgura = Number(row.holgura || 0.1);

    const rutaId = Number(
      insRuta.run(empresaId, row.codigo, row.nombre, row.corredor, L, V, holgura).lastInsertRowid
    );

    const puntosNombres = CORREDORES_PUNTOS[row.codigo] || [
      'Terminal Atalaya (Comuneros)',
      'Diagonal Santander (Ventura)',
      'Parque Santander (Centro)',
    ];
    const tramoKm = Number(((L / 2) / Math.max(1, puntosNombres.length - 1)).toFixed(2));

    for (const sentido of ['IDA', 'VUELTA']) {
      const lista = sentido === 'IDA' ? puntosNombres : [...puntosNombres].reverse();
      const intervaloMin = sentido === 'IDA' ? iIda : iVuelta;
      const sentidoId = Number(
        insSentido.run(
          rutaId,
          sentido,
          lista[0],
          lista[lista.length - 1],
          intervaloMin,
          V
        ).lastInsertRowid
      );

      const rpcs = [];
      lista.forEach((pNombre, pIdx) => {
        const puntoId = puntoPorNombre.get(pNombre);
        const tipo = pIdx === 0 ? 'DESPACHO' : pIdx === lista.length - 1 ? 'LLEGADA' : 'RELOJ';
        const dist = Number((pIdx * tramoKm).toFixed(2));
        const rpcId = Number(insRpc.run(sentidoId, puntoId, pIdx + 1, dist, tipo).lastInsertRowid);
        rpcs.push({ rpcId, puntoId, pNombre, dist, tipo });
      });

      // 4 franjas horarias por sentido (24h completo)
      const segBase = Math.round(intervaloMin * 60);
      insCfg.run(sentidoId, 'Madrugada / Inicio', 0, 21600, Math.round(segBase * 1.4), V + 2, 0.5, 1.5);
      insCfg.run(sentidoId, 'Pico Mañana', 21600, 32400, segBase, Math.max(11, V - 1.5), 0.5, 1.5);
      insCfg.run(sentidoId, 'Valle', 32400, 59400, Math.round(segBase * 1.2), V, 0.5, 1.5);
      insCfg.run(sentidoId, 'Pico Tarde', 59400, 73800, segBase, Math.max(11, V - 1.8), 0.5, 1.5);
      insCfg.run(sentidoId, 'Nocturna', 73800, 86400, Math.round(segBase * 1.5), V + 2.5, 0.5, 1.5);

      sentidosCreados.push({
        rutaCodigo: row.codigo,
        empresaId,
        sentidoId,
        sentido,
        intervaloMin,
        V,
        rpcs,
      });
    }

    // Crear 4 vehículos por empresa (si no se han creado suficientes)
    if (!vehiculosPorEmpresa.has(empresaId)) {
      vehiculosPorEmpresa.set(empresaId, []);
    }
    const listaVeh = vehiculosPorEmpresa.get(empresaId);
    if (listaVeh.length < 10) {
      for (let v = 0; v < 4; v += 1) {
        const num = 100 + idx * 10 + v;
        const letras = ['WXY', 'XAB', 'ZCU', 'KML', 'TRN', 'BTA', 'AMC'][ (idx + v) % 7 ];
        const placa = `${letras}-${String(200 + num).slice(-3)}`;
        const interno = String(num);
        const vehId = Number(insVeh.run(empresaId, placa, interno, 24).lastInsertRowid);
        listaVeh.push({ id: vehId, placa, interno });
      }
    }
  }

  // Sembrar actividad realista en vivo para las primeras 6 rutas (pasos recientes, viajes en curso, novedades y GPS)
  const ahora = Date.now();
  const hoyStr = new Date(ahora - 5 * 3600 * 1000).toISOString().slice(0, 10);

  const insPlanilla = db.prepare(
    'INSERT INTO planilla (usuario_id, ruta_punto_control_id, fecha_jornada, estado, abierta_en_ms) VALUES (?, ?, ?, ?, ?)'
  );
  const insViaje = db.prepare(
    'INSERT INTO viaje (ruta_sentido_id, vehiculo_id, hora_salida_ms, estado, despachado_por_id) VALUES (?, ?, ?, ?, ?)'
  );
  const insPaso = db.prepare(
    `INSERT INTO paso
      (uuid, op_uuid, payload_hash, planilla_id, ruta_punto_control_id, vehiculo_id, viaje_id, usuario_id,
       hora_evento_ms, hora_recepcion_ms, origen_registro, intervalo_seg, objetivo_seg_aplicado,
       umbral_inferior, umbral_superior, estado_intervalo, estado_registro)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insGps = db.prepare(
    `INSERT OR REPLACE INTO gps_posicion
      (vehiculo_id, ruta_sentido_id, lat, lon, progreso_ruta, velocidad_kmh, fuente, actualizado_en_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insNovedad = db.prepare(
    'INSERT INTO novedad (ruta_sentido_id, punto_control_id, vehiculo_id, usuario_id, tipo, descripcion, severidad, creado_en_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );

  // Obtener coordenadas de puntos para interpolar posiciones GPS iniciales
  const coordPunto = new Map();
  for (const row of db.prepare('SELECT id, lat, lon FROM punto_control').all()) {
    coordPunto.set(row.id, { lat: row.lat, lon: row.lon });
  }

  const activos = sentidosCreados.slice(0, 12); // 6 rutas x 2 sentidos
  activos.forEach((s, sIdx) => {
    const vehs = vehiculosPorEmpresa.get(s.empresaId);
    const objetivoSeg = Math.round(s.intervaloMin * 60);
    const relojPrincipal = s.rpcs[Math.min(1, s.rpcs.length - 1)];
    const planillaId = Number(
      insPlanilla.run(planilleroId, relojPrincipal.rpcId, hoyStr, 'ABIERTA', ahora - 3 * 3600 * 1000).lastInsertRowid
    );

    // Sembrar 6 pasos históricos con mezcla realista de BIEN, MUY_JUNTO y HUECO
    const deltasMin = [0, s.intervaloMin * 0.95, s.intervaloMin * 1.1, s.intervaloMin * 0.38, s.intervaloMin * 1.72, s.intervaloMin * 0.9];
    let cursorMs = ahora - 45 * 60 * 1000;
    const pasosInsertados = [];

    for (let k = 0; k < deltasMin.length; k += 1) {
      cursorMs += Math.round(deltasMin[k] * 60 * 1000);
      if (cursorMs > ahora - 90 * 1000) {
        cursorMs = ahora - (deltasMin.length - k) * 95 * 1000;
      }
      const veh = vehs[k % vehs.length];
      const salidaMs = cursorMs - Math.round((relojPrincipal.dist / s.V) * 3600 * 1000);
      const viajeId = Number(insViaje.run(s.sentidoId, veh.id, salidaMs, k >= 4 ? 'EN_RUTA' : 'FINALIZADO', planilleroId).lastInsertRowid);
      const uuid = crypto.randomUUID();
      pasosInsertados.push({
        uuid,
        opUuid: crypto.randomUUID(),
        vehiculoId: veh.id,
        viajeId,
        horaEventoMs: cursorMs,
        objetivoSegAplicado: objetivoSeg,
        umbralInferior: UMBRAL_INFERIOR_DEFECTO,
        umbralSuperior: UMBRAL_SUPERIOR_DEFECTO,
        estadoRegistro: 'VALIDO',
      });
    }

    const recalculados = recalcularSecuencia(pasosInsertados);
    for (const p of recalculados) {
      insPaso.run(
        p.uuid,
        p.opUuid,
        p.uuid,
        planillaId,
        relojPrincipal.rpcId,
        p.vehiculoId,
        p.viajeId,
        planilleroId,
        p.horaEventoMs,
        p.horaEventoMs,
        'ONLINE',
        p.intervaloSeg,
        p.objetivoSegAplicado,
        p.umbralInferior,
        p.umbralSuperior,
        p.estadoIntervalo,
        'VALIDO'
      );
    }

    // Crear 2 viajes recién despachados en ruta para que aparezcan como "Busetas esperadas" en el reloj!
    for (let w = 0; w < 2; w += 1) {
      const veh = vehs[(w + 2 + sIdx) % vehs.length];
      const salidaHaceMin = 2 + w * Math.max(3, Math.round(s.intervaloMin * 0.6));
      const salidaMs = ahora - salidaHaceMin * 60 * 1000;
      insViaje.run(s.sentidoId, veh.id, salidaMs, 'EN_RUTA', planilleroId);

      // Posición GPS interpolada entre inicio y fin del sentido
      const p0 = coordPunto.get(s.rpcs[0].puntoId);
      const p1 = coordPunto.get(s.rpcs[s.rpcs.length - 1].puntoId);
      const progreso = Math.min(0.88, Math.max(0.12, (salidaHaceMin / 22) + w * 0.22));
      const lat = Number((p0.lat + (p1.lat - p0.lat) * progreso).toFixed(5));
      const lon = Number((p0.lon + (p1.lon - p0.lon) * progreso).toFixed(5));
      insGps.run(veh.id, s.sentidoId, lat, lon, progreso, Number((s.V + (w === 0 ? 1.4 : -1.2)).toFixed(1)), 'SIMULADOR', ahora);
    }
  });

  // Algunas novedades de ejemplo
  if (activos.length >= 3) {
    insNovedad.run(activos[0].sentidoId, activos[0].rpcs[1].puntoId, null, planilleroId, 'TRANCÓN', 'Congestión vehicular leve en Redoma El Claret hacia el Centro.', 'MEDIA', ahora - 18 * 60 * 1000);
    insNovedad.run(activos[2].sentidoId, activos[2].rpcs[1].puntoId, null, planilleroId, 'LLUVIA', 'Piso húmedo en Diagonal Santander; velocidad reducida.', 'BAJA', ahora - 42 * 60 * 1000);
  }
}

/**
 * Determina la configuración de intervalo vigente para un rutaSentidoId y hora UTC.
 */
export function resolverConfigVigente(db, rutaSentidoId, rutaPuntoControlId, horaUtcMs) {
  // Hora local Colombia (UTC-5 sin DST)
  const localMs = horaUtcMs - 5 * 3600 * 1000;
  const d = new Date(localMs);
  const segDia = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();

  const especifica = rutaPuntoControlId
    ? db
        .prepare(
          `SELECT * FROM config_intervalo
           WHERE ruta_sentido_id = ? AND ruta_punto_control_id = ? AND vigente = 1
             AND segundo_inicio <= ? AND segundo_fin > ?
           ORDER BY id DESC LIMIT 1`
        )
        .get(rutaSentidoId, rutaPuntoControlId, segDia, segDia)
    : null;

  if (especifica) return especifica;

  return db
    .prepare(
      `SELECT * FROM config_intervalo
       WHERE ruta_sentido_id = ? AND ruta_punto_control_id IS NULL AND vigente = 1
         AND segundo_inicio <= ? AND segundo_fin > ?
       ORDER BY id DESC LIMIT 1`
    )
    .get(rutaSentidoId, segDia, segDia);
}

/**
 * Recalcula en SQLite toda la secuencia válida de un ruta_punto_control_id
 * y devuelve los pasos actualizados. Si se indica `referenciaMs`, solo
 * recalcula los pasos de esa jornada (fecha de Bogotá) para no mezclar días.
 */
export function recalcularSecuenciaEnDB(db, rutaPuntoControlId, referenciaMs = null) {
  let filas;
  if (referenciaMs !== null) {
    const fecha = new Date(referenciaMs - 5 * 3600 * 1000).toISOString().slice(0, 10);
    const inicio = Date.parse(`${fecha}T00:00:00.000Z`) + 5 * 3600 * 1000;
    const fin = inicio + 24 * 3600 * 1000;
    filas = db
      .prepare(
        `SELECT id, uuid, vehiculo_id AS vehiculoId, hora_evento_ms AS horaEventoMs,
                objetivo_seg_aplicado AS objetivoSegAplicado,
                umbral_inferior AS umbralInferior,
                umbral_superior AS umbralSuperior,
                estado_registro AS estadoRegistro
         FROM paso
         WHERE ruta_punto_control_id = ? AND hora_evento_ms >= ? AND hora_evento_ms < ?
         ORDER BY hora_evento_ms ASC, uuid ASC`
      )
      .all(rutaPuntoControlId, inicio, fin);
  } else {
    filas = db
      .prepare(
        `SELECT id, uuid, vehiculo_id AS vehiculoId, hora_evento_ms AS horaEventoMs,
                objetivo_seg_aplicado AS objetivoSegAplicado,
                umbral_inferior AS umbralInferior,
                umbral_superior AS umbralSuperior,
                estado_registro AS estadoRegistro
         FROM paso
         WHERE ruta_punto_control_id = ?
         ORDER BY hora_evento_ms ASC, uuid ASC`
      )
      .all(rutaPuntoControlId);
  }

  const recalculados = recalcularSecuencia(filas);
  const upd = db.prepare('UPDATE paso SET intervalo_seg = ?, estado_intervalo = ? WHERE id = ?');

  for (const r of recalculados) {
    upd.run(r.intervaloSeg, r.estadoIntervalo, r.id);
  }
  return recalculados;
}
