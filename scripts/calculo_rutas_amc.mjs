import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { calcularMetricasAMC } from '../src/domain/intervalos.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const dataDir = path.join(rootDir, 'data');
const csvPath = path.join(dataDir, 'rutas_amc_calculo.csv');

/**
 * Rutas base representativas del Área Metropolitana de Cúcuta (AMC)
 * calibradas alrededor de la velocidad media del diagnóstico (~15.98 km/h)
 * y reflejando la asimetría real entre intervalos de ida y vuelta.
 */
const RUTAS_BASE_AMC = [
  { codigo: 'R01', nombre: 'Atalaya (Comuneros) - Centro - El Escobal', empresa: 'Trasan S.A.', corredor: 'Atalaya - Centro - Escobal', longitudKm: 24.6, velocidadKmH: 15.2, intervaloIdaMin: 5, intervaloVueltaMin: 8 },
  { codigo: 'R02', nombre: 'Motilones - Av. Libertadores - San Mateo', empresa: 'Corta Distancia S.A.', corredor: 'Atalaya - San Mateo', longitudKm: 22.8, velocidadKmH: 15.6, intervaloIdaMin: 6, intervaloVueltaMin: 10 },
  { codigo: 'R03', nombre: 'La Libertad - Av. Cero - Aeropuerto Camilo Daza', empresa: 'Trans Tonchalá S.A.', corredor: 'La Libertad - Aeropuerto', longitudKm: 26.4, velocidadKmH: 16.4, intervaloIdaMin: 6, intervaloVueltaMin: 6 },
  { codigo: 'R04', nombre: 'Los Patios (Kilómetro 8) - Centro', empresa: 'TransGuasimales S.A.', corredor: 'Autopista Los Patios', longitudKm: 21.0, velocidadKmH: 17.5, intervaloIdaMin: 4, intervaloVueltaMin: 7 },
  { codigo: 'R05', nombre: 'Villa del Rosario (La Parada) - Centro', empresa: 'Petrólea S.A.', corredor: 'Autopista Internacional', longitudKm: 23.2, velocidadKmH: 16.8, intervaloIdaMin: 5, intervaloVueltaMin: 9 },
  { codigo: 'R06', nombre: 'El Zulia - Astilleros - Terminal Cúcuta', empresa: 'TransOntiveros S.A.', corredor: 'Vía El Zulia', longitudKm: 29.4, velocidadKmH: 18.6, intervaloIdaMin: 10, intervaloVueltaMin: 12 },
  { codigo: 'R07', nombre: 'Belén - Antonia Santos - Centro', empresa: 'Cooptranscúcuta', corredor: 'Suroccidente - Centro', longitudKm: 17.8, velocidadKmH: 14.1, intervaloIdaMin: 7, intervaloVueltaMin: 11 },
  { codigo: 'R08', nombre: 'Guaimaral - UFPS - Centro - Caobos', empresa: 'TransCatatumbo', corredor: 'Anillo Urbano UFPS', longitudKm: 16.4, velocidadKmH: 15.8, intervaloIdaMin: 6, intervaloVueltaMin: 6 },
  { codigo: 'R09', nombre: 'Boconó - San Luis - Puente Benito Hernández', empresa: 'Cootranspam', corredor: 'Corredor Oriental', longitudKm: 19.6, velocidadKmH: 16.2, intervaloIdaMin: 8, intervaloVueltaMin: 13 },
  { codigo: 'R10', nombre: 'Juan Atalaya (Claret) - Diagonal Santander - Hospital', empresa: 'TransPamplonita', corredor: 'Atalaya - Hospital', longitudKm: 20.4, velocidadKmH: 14.9, intervaloIdaMin: 5, intervaloVueltaMin: 8 },
  { codigo: 'R11', nombre: 'Pinar del Río - Los Patios - Unicentro', empresa: 'TransNorte AMC', corredor: 'Metropolitana Sur', longitudKm: 24.0, velocidadKmH: 17.2, intervaloIdaMin: 7, intervaloVueltaMin: 11 },
  { codigo: 'R12', nombre: 'Doña Nidia - Ciudadela Atalaya - Cenabastos', empresa: 'Trasan S.A.', corredor: 'Atalaya - Cenabastos', longitudKm: 25.2, velocidadKmH: 15.1, intervaloIdaMin: 6, intervaloVueltaMin: 10 },
  { codigo: 'R13', nombre: 'Torcoroma - San Rafael - Terminal', empresa: 'Corta Distancia S.A.', corredor: 'Libertad - Terminal', longitudKm: 18.5, velocidadKmH: 14.8, intervaloIdaMin: 8, intervaloVueltaMin: 8 },
  { codigo: 'R14', nombre: 'Villa Silvania - Anillo Vial - Centro', empresa: 'TransGuasimales S.A.', corredor: 'Anillo Vial Occidental', longitudKm: 27.0, velocidadKmH: 17.9, intervaloIdaMin: 9, intervaloVueltaMin: 14 },
  { codigo: 'R15', nombre: 'Prados del Este - Ventura Plaza - Centro', empresa: 'Trans Tonchalá S.A.', corredor: 'Oriente - Centro', longitudKm: 15.2, velocidadKmH: 15.4, intervaloIdaMin: 7, intervaloVueltaMin: 7 },
  { codigo: 'R16', nombre: 'Lomitas - Villa del Rosario - Terminal', empresa: 'Petrólea S.A.', corredor: 'Villa del Rosario', longitudKm: 25.8, velocidadKmH: 16.7, intervaloIdaMin: 8, intervaloVueltaMin: 12 },
  { codigo: 'R17', nombre: 'La Ermita - Cundinamarca - Centro', empresa: 'Cooptranscúcuta', corredor: 'Occidente - Centro', longitudKm: 16.9, velocidadKmH: 13.9, intervaloIdaMin: 8, intervaloVueltaMin: 9 },
  { codigo: 'R18', nombre: 'Aeropuerto - Sevilla - Av. Gran Colombia', empresa: 'TransCatatumbo', corredor: 'Norte - Centro', longitudKm: 19.2, velocidadKmH: 16.1, intervaloIdaMin: 7, intervaloVueltaMin: 11 },
  { codigo: 'R19', nombre: 'Tasajero - San Martín - Mercado', empresa: 'Cootranspam', corredor: 'Suroriente - Mercado', longitudKm: 18.0, velocidadKmH: 15.0, intervaloIdaMin: 6, intervaloVueltaMin: 9 },
  { codigo: 'R20', nombre: 'Patios Centro - Vía Boconó - San Mateo', empresa: 'TransNorte AMC', corredor: 'Patios - Boconó', longitudKm: 22.4, velocidadKmH: 16.8, intervaloIdaMin: 9, intervaloVueltaMin: 10 },
  { codigo: 'R21', nombre: 'El Salado - Trigal del Norte - Centro', empresa: 'TransOntiveros S.A.', corredor: 'Noroccidente', longitudKm: 21.6, velocidadKmH: 15.9, intervaloIdaMin: 8, intervaloVueltaMin: 13 },
  { codigo: 'R22', nombre: 'Agua Clara (Tramo Urbano) - Cenabastos - Centro', empresa: 'TransPamplonita', corredor: 'Norte - Cenabastos', longitudKm: 26.0, velocidadKmH: 17.6, intervaloIdaMin: 12, intervaloVueltaMin: 12 },
];

export function generarCSVAMC(holgura = 0.10) {
  fs.mkdirSync(dataDir, { recursive: true });
  const header = [
    'codigo',
    'nombre',
    'empresa',
    'corredor',
    'longitud_km',
    'velocidad_kmh',
    'intervalo_ida_min',
    'intervalo_vuelta_min',
    'holgura',
    'tiempo_viaje_min',
    'tiempo_ida_min',
    'tiempo_ciclo_min',
    'flujo_medio_vehh',
    'intervalo_medio_min',
    'flota_requerida',
    'diferencia_sentidos_pct',
    'asimetrica',
  ].join(',');

  let sumaVel = 0;
  let asimetricas = 0;

  const filas = RUTAS_BASE_AMC.map((r) => {
    const m = calcularMetricasAMC({ ...r, holgura });
    sumaVel += r.velocidadKmH;
    if (m.esAsimetrica) asimetricas += 1;

    return [
      r.codigo,
      `"${r.nombre}"`,
      `"${r.empresa}"`,
      `"${r.corredor}"`,
      r.longitudKm,
      r.velocidadKmH,
      r.intervaloIdaMin,
      r.intervaloVueltaMin,
      holgura,
      m.tiempoViajeMin,
      m.tiempoSentidoMin,
      m.tiempoCicloMin,
      m.flujoMedioVehH,
      m.intervaloMedioMin,
      m.flotaRequerida,
      m.diferenciaSentidosPct,
      m.esAsimetrica ? 'SI' : 'NO',
    ].join(',');
  });

  fs.writeFileSync(csvPath, [header, ...filas].join('\n') + '\n', 'utf8');

  return {
    totalRutas: RUTAS_BASE_AMC.length,
    velocidadMediaKmH: Number((sumaVel / RUTAS_BASE_AMC.length).toFixed(2)),
    rutasAsimetricas: asimetricas,
    porcentajeAsimetricas: Number(((asimetricas / RUTAS_BASE_AMC.length) * 100).toFixed(1)),
    csvPath,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argHolgura = process.argv.find((a) => a.startsWith('--holgura='));
  const holgura = argHolgura ? Number(argHolgura.split('=')[1]) : 0.10;
  const resumen = generarCSVAMC(holgura);
  console.log('MotiRuta AMC — Cálculo completado:', resumen);
}
