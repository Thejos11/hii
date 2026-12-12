import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  calcularETA,
  calcularMetricasAMC,
  clasificarIntervalo,
  ESTADO_INTERVALO,
  generarGTFS,
  recalibrarVelocidadMediaMovil,
  recalcularSecuencia,
} from '../src/domain/intervalos.js';
import { crearAplicacion } from '../src/server.js';

test('CP01-CP05: Clasificación exacta de intervalos en segundos', () => {
  assert.equal(clasificarIntervalo(null, 240), ESTADO_INTERVALO.SIN_REFERENCIA);
  assert.equal(clasificarIntervalo(119, 240), ESTADO_INTERVALO.MUY_JUNTO);
  assert.equal(clasificarIntervalo(120, 240), ESTADO_INTERVALO.BIEN);
  assert.equal(clasificarIntervalo(360, 240), ESTADO_INTERVALO.BIEN);
  assert.equal(clasificarIntervalo(361, 240), ESTADO_INTERVALO.HUECO);
  assert.equal(clasificarIntervalo(240, null), ESTADO_INTERVALO.SIN_REFERENCIA);
  assert.throws(() => clasificarIntervalo(-1, 240));
});

test('CP06-CP08: Recálculo de secuencia tras anulación e inserción fuera de orden', () => {
  const base = Date.UTC(2026, 5, 1, 12, 29, 0);
  const pasos = [
    { id: 1, uuid: 'u1', vehiculoId: 1, horaEventoMs: base, objetivoSegAplicado: 240, estadoRegistro: 'VALIDO' },
    { id: 2, uuid: 'u2', vehiculoId: 2, horaEventoMs: base + 8 * 60_000, objetivoSegAplicado: 240, estadoRegistro: 'VALIDO' },
    { id: 3, uuid: 'u3', vehiculoId: 3, horaEventoMs: base + 9 * 60_000, objetivoSegAplicado: 240, estadoRegistro: 'VALIDO' },
    { id: 4, uuid: 'u4', vehiculoId: 4, horaEventoMs: base + 13 * 60_000, objetivoSegAplicado: 240, estadoRegistro: 'VALIDO' },
  ];

  const r1 = recalcularSecuencia(pasos);
  assert.deepEqual(
    r1.map((x) => x.estadoIntervalo),
    ['SIN_REFERENCIA', 'HUECO', 'MUY_JUNTO', 'BIEN']
  );

  // CP07: Anular paso de 07:38 (9 min) -> 07:42 queda a 5 min (300s) => BIEN
  const conAnulado = pasos.map((p) => (p.id === 3 ? { ...p, estadoRegistro: 'ANULADO' } : p));
  const r2 = recalcularSecuencia(conAnulado);
  assert.equal(r2[3].intervaloSeg, 300);
  assert.equal(r2[3].estadoIntervalo, 'BIEN');

  // CP08: Insertar offline 07:35 (6 min) en CP06
  const conOffline = [
    ...pasos,
    { id: 5, uuid: 'u5', vehiculoId: 5, horaEventoMs: base + 6 * 60_000, objetivoSegAplicado: 240, estadoRegistro: 'VALIDO' },
  ];
  const r3 = recalcularSecuencia(conOffline);
  const p0735 = r3.find((x) => x.id === 5);
  const p0737 = r3.find((x) => x.id === 2);
  assert.equal(p0735.intervaloSeg, 360);
  assert.equal(p0735.estadoIntervalo, 'BIEN');
  assert.equal(p0737.intervaloSeg, 120);
  assert.equal(p0737.estadoIntervalo, 'BIEN');
});

test('CP12: Cálculo de ETA y fórmulas oficiales del AMC', () => {
  const salida = Date.UTC(2026, 5, 1, 12, 0, 0);
  const eta = calcularETA(salida, 6, 15);
  assert.equal(eta - salida, 24 * 60 * 1000);

  const amc = calcularMetricasAMC({
    longitudKm: 24.6,
    velocidadKmH: 15.2,
    intervaloIdaMin: 5,
    intervaloVueltaMin: 8,
    holgura: 0.10,
  });
  assert.equal(amc.esAsimetrica, true);
  assert.ok(amc.tiempoCicloMin > amc.tiempoViajeMin);
  assert.ok(amc.flotaRequerida > 0);
});

test('Recalibración por media móvil (N=20) y generación GTFS', () => {
  const muestras = [
    { distanciaKm: 5, duracionSeg: 1200 }, // 15 km/h
    { distanciaKm: 5, duracionSeg: 1000 }, // 18 km/h
  ];
  const rec = recalibrarVelocidadMediaMovil(muestras, 20);
  assert.equal(rec.velocidadKmH, 16.5);
  assert.equal(rec.muestrasUsadas, 2);

  const gtfs = generarGTFS({
    rutas: [{ codigo: 'R01', nombre: 'Atalaya - Centro' }],
    sentidos: [{ rutaCodigo: 'R01', sentido: 'IDA', destinoNombre: 'Centro' }],
    configuraciones: [{ rutaCodigo: 'R01', sentido: 'IDA', segundoInicio: 21600, segundoFin: 32400, intervaloSeg: 300 }],
    puntosControl: [{ id: 1, nombre: 'Terminal Atalaya', lat: 7.9115, lon: -72.5335 }],
  });
  assert.match(gtfs['frequencies.txt'], /R01_IDA,06:00:00,09:00:00,300,0/);
});

test('Integración API REST: auth, registro, idempotencia, anulación, sync offline y GTFS', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motiruta-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const { server } = crearAplicacion({ dbPath, habilitarSimulador: false });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const auth = (token) => ({ Authorization: `Bearer ${token}` });
  const postJson = (url, body, token) =>
    fetch(`${baseUrl}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? auth(token) : {}) },
      body: JSON.stringify(body),
    });

  try {
    // Sin sesión la API debe responder 401.
    const sinSesion = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(sinSesion.status, 401);

    // Credenciales inválidas también deben rechazarse.
    const loginMal = await postJson('/api/auth/login', {
      username: 'coord.amc',
      password: 'incorrecta',
    });
    assert.equal(loginMal.status, 401);

    const loginRes = await postJson('/api/auth/login', {
      username: 'coord.amc',
      password: 'demo1234',
    });
    assert.equal(loginRes.status, 200);
    const { token, usuario } = await loginRes.json();
    assert.ok(token);
    assert.equal(usuario.rol, 'COORDINADOR_AMC');

    const bootRes = await fetch(`${baseUrl}/api/bootstrap`, { headers: auth(token) });
    assert.equal(bootRes.status, 200);
    const boot = await bootRes.json();
    assert.ok(boot.rutas.length >= 20);
    assert.ok(boot.relojes.length >= 10);

    const reloj = boot.relojes.find((r) => r.rutaCodigo === 'R01' && r.tipo === 'RELOJ') || boot.relojes[0];
    const veh = boot.vehiculos.find((v) => v.empresaId === reloj.empresaId && v.activo) || boot.vehiculos[0];
    const otroVehiculo = boot.vehiculos.find((v) => v.id !== veh.id);
    const opUuid = crypto.randomUUID();

    // Registro ONLINE
    const reg1 = await postJson(
      '/api/pasos',
      { rutaPuntoControlId: reloj.rutaPuntoControlId, vehiculoId: veh.id, opUuid, origenRegistro: 'ONLINE' },
      token
    );
    assert.equal(reg1.status, 201);
    const d1 = await reg1.json();
    assert.equal(d1.idempotente, false);

    // Reintento idempotente con mismo opUuid y mismo payload
    const reg2 = await postJson(
      '/api/pasos',
      { rutaPuntoControlId: reloj.rutaPuntoControlId, vehiculoId: veh.id, opUuid, origenRegistro: 'ONLINE' },
      token
    );
    assert.equal(reg2.status, 200);
    const d2 = await reg2.json();
    assert.equal(d2.idempotente, true);

    // Mismo opUuid con otra carga => 409
    if (otroVehiculo) {
      const reg3 = await postJson(
        '/api/pasos',
        { rutaPuntoControlId: reloj.rutaPuntoControlId, vehiculoId: otroVehiculo.id, opUuid, origenRegistro: 'ONLINE' },
        token
      );
      assert.equal(reg3.status, 409);
    }

    // Vehículo ajeno a la empresa de la ruta => 400
    const ajeno = boot.vehiculos.find((v) => v.empresaId !== reloj.empresaId);
    if (ajeno) {
      const regAjeno = await postJson(
        '/api/pasos',
        { rutaPuntoControlId: reloj.rutaPuntoControlId, vehiculoId: ajeno.id, opUuid: crypto.randomUUID() },
        token
      );
      assert.equal(regAjeno.status, 400);
    }

    // PATCH con hora inválida => 400 (no 500)
    const patchMal = await fetch(`${baseUrl}/api/pasos/${d1.paso.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...auth(token) },
      body: JSON.stringify({ horaEventoMs: 'abc', motivo: 'Prueba' }),
    });
    assert.equal(patchMal.status, 400);

    // Despachar sentido inexistente => 404 (no 500 por FK)
    const despMal = await postJson('/api/viajes/despachar', { rutaSentidoId: 999999, vehiculoId: veh.id }, token);
    assert.equal(despMal.status, 404);

    // Sincronización offline
    const syncRes = await postJson(
      '/api/pasos/sincronizar',
      {
        operaciones: [
          {
            rutaPuntoControlId: reloj.rutaPuntoControlId,
            vehiculoId: veh.id,
            opUuid: crypto.randomUUID(),
            horaEventoMs: Date.now() - 120_000,
          },
        ],
      },
      token
    );
    assert.equal(syncRes.status, 200);
    const syncData = await syncRes.json();
    assert.equal(syncData.procesadas, 1);

    // Anulación
    const anuRes = await postJson(`/api/pasos/${d1.paso.id}/anular`, { motivo: 'Prueba automatizada' }, token);
    assert.equal(anuRes.status, 200);

    // Reportes y GTFS
    const repRes = await fetch(`${baseUrl}/api/reportes/resumen`, { headers: auth(token) });
    assert.equal(repRes.status, 200);
    const rep = await repRes.json();
    assert.ok(rep.globales.total > 0);

    const gtfsRes = await fetch(`${baseUrl}/api/export/gtfs`, { headers: auth(token) });
    assert.equal(gtfsRes.status, 200);
    const gtfsData = await gtfsRes.json();
    assert.ok(gtfsData.archivos['frequencies.txt'].includes('headway_secs'));

    // Logout revoca el token
    const logoutRes = await postJson('/api/auth/logout', {}, token);
    assert.equal(logoutRes.status, 200);
    const trasLogout = await fetch(`${baseUrl}/api/bootstrap`, { headers: auth(token) });
    assert.equal(trasLogout.status, 401);
  } finally {
    server.cerrarTodo();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
