import {
  encolarPasoOffline,
  eliminarDeColaOffline,
  estaSinSenal,
  generarUuid,
  listarColaOffline,
} from './offline.js';

let API_BASE = '';
let baseResuelta = false;
const TOKEN_KEY = 'motiruta_token';

export function getApiBase() {
  return API_BASE;
}

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // sin almacenamiento: la sesión dura lo que la pestaña
  }
}

export function limpiarToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // nada que limpiar
  }
}

function cabecerasAuth() {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function resolverApiBase() {
  if (baseResuelta) return API_BASE;
  try {
    const r = await fetch('/api/tiempo-servidor', { method: 'GET' });
    if (r.ok && (r.headers.get('content-type') || '').includes('application/json')) {
      API_BASE = '';
      baseResuelta = true;
      return API_BASE;
    }
  } catch {
    // probar backend local en 3000
  }
  try {
    const r2 = await fetch('http://localhost:3000/api/tiempo-servidor', { method: 'GET' });
    if (r2.ok) {
      API_BASE = 'http://localhost:3000';
      baseResuelta = true;
      return API_BASE;
    }
  } catch {
    // sin backend disponible; se reintenta en la próxima llamada
  }
  return API_BASE;
}

async function peticion(url, opciones = {}) {
  await resolverApiBase();
  const headers = { ...cabecerasAuth(), ...(opciones.headers || {}) };
  if (opciones.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${API_BASE}${url}`, { ...opciones, headers });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (res.status === 401) {
    limpiarToken();
    window.dispatchEvent(new CustomEvent('motiruta:sesion-expirada'));
  }
  if (!res.ok) {
    const err = new Error(data.error || `Error HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function descargarTexto(url) {
  await resolverApiBase();
  const res = await fetch(`${API_BASE}${url}`, { headers: cabecerasAuth() });
  if (res.status === 401) {
    limpiarToken();
    window.dispatchEvent(new CustomEvent('motiruta:sesion-expirada'));
  }
  if (!res.ok) {
    const err = new Error(`Error HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}

export const api = {
  login: async (username, password) => {
    const data = await peticion('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setToken(data.token);
    return data;
  },
  logout: async () => {
    try {
      await peticion('/api/auth/logout', { method: 'POST', body: '{}' });
    } finally {
      limpiarToken();
    }
  },
  me: () => peticion('/api/auth/me'),
  bootstrap: () => peticion('/api/bootstrap'),
  estadoControl: (rpcId) => peticion(`/api/control/estado?rutaPuntoControlId=${rpcId}`),
  despacharViaje: (body) => peticion('/api/viajes/despachar', { method: 'POST', body: JSON.stringify(body) }),
  corregirPaso: (id, body) => peticion(`/api/pasos/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  anularPaso: (id, body) => peticion(`/api/pasos/${id}/anular`, { method: 'POST', body: JSON.stringify(body) }),
  cerrarPlanilla: (body) => peticion('/api/planillas/cerrar', { method: 'POST', body: JSON.stringify(body) }),
  crearNovedad: (body) => peticion('/api/novedades', { method: 'POST', body: JSON.stringify(body) }),
  listarRutas: () => peticion('/api/rutas'),
  actualizarConfig: (sentidoId, body) =>
    peticion(`/api/rutas/${sentidoId}/config-intervalo`, { method: 'POST', body: JSON.stringify(body) }),
  agregarReloj: (sentidoId, body) =>
    peticion(`/api/rutas/${sentidoId}/relojes`, { method: 'POST', body: JSON.stringify(body) }),
  recalibrarVelocidad: (sentidoId) =>
    peticion(`/api/rutas/${sentidoId}/recalibrar`, { method: 'POST', body: '{}' }),
  flotaGps: () => peticion('/api/gps/flota'),
  enviarPulsoGps: (body) => peticion('/api/gps/pulso', { method: 'POST', body: JSON.stringify(body) }),
  reportesResumen: () => peticion('/api/reportes/resumen'),
  diagnostico: () => peticion('/api/diagnostico'),
  exportarGtfs: () => peticion('/api/export/gtfs'),
  exportarPlanillaCsv: () => descargarTexto('/api/export/planilla.csv'),

  /**
   * Registra un paso online o lo guarda automáticamente en la cola offline (IndexedDB).
   */
  async registrarPaso(payload) {
    const uuid = generarUuid();
    const opUuid = generarUuid();
    const registro = {
      ...payload,
      uuid,
      opUuid,
      horaEventoMs: Date.now(),
    };

    if (estaSinSenal()) {
      await encolarPasoOffline({ ...registro, origenRegistro: 'OFFLINE' });
      return { offline: true, registro };
    }

    try {
      const data = await peticion('/api/pasos', {
        method: 'POST',
        body: JSON.stringify({ ...registro, origenRegistro: 'ONLINE' }),
      });
      return { offline: false, data };
    } catch (err) {
      // Errores de red o del servidor: guardar localmente sin perder el paso.
      // Los 4xx son decisiones del servidor y no se deben reencolar.
      if (!err.status || err.status >= 500) {
        await encolarPasoOffline({ ...registro, origenRegistro: 'OFFLINE' });
        return { offline: true, registro };
      }
      throw err;
    }
  },

  async sincronizarPendientes() {
    if (estaSinSenal()) {
      throw new Error('Sigues sin señal. Conéctate para sincronizar.');
    }
    const cola = await listarColaOffline();
    if (cola.length === 0) return { procesadas: 0, total: 0, resultados: [], fallidos: [] };

    const exitosos = [];
    const resultados = [];
    const fallidos = [];
    const TAMANO_LOTE = 100;

    for (let i = 0; i < cola.length; i += TAMANO_LOTE) {
      const lote = cola.slice(i, i + TAMANO_LOTE);
      const res = await peticion('/api/pasos/sincronizar', {
        method: 'POST',
        body: JSON.stringify({ operaciones: lote }),
      });
      for (const r of res.resultados || []) {
        resultados.push(r);
        if (r.status === 200 || r.status === 201) exitosos.push(r.opUuid);
        else fallidos.push(r);
      }
    }

    if (exitosos.length > 0) {
      await eliminarDeColaOffline(exitosos);
    }

    // Los rechazos definitivos (4xx) no se pueden reintentar: se descartan
    // para no bloquear el cierre de planilla. Los 5xx se conservan.
    const descartar = fallidos
      .filter((f) => f.opUuid && f.status >= 400 && f.status < 500)
      .map((f) => f.opUuid);
    if (descartar.length > 0) {
      await eliminarDeColaOffline(descartar);
    }

    return {
      procesadas: exitosos.length,
      total: cola.length,
      resultados,
      fallidos,
      descartados: descartar.length,
    };
  },
};

export function suscribirEventos(onEvento) {
  let es = null;
  let cerrado = false;

  async function conectar() {
    if (cerrado) return;
    await resolverApiBase();
    const token = getToken();
    if (!token) return;
    es = new EventSource(`${API_BASE}/api/eventos?token=${encodeURIComponent(token)}`);
    const tipos = [
      'paso_registrado',
      'paso_corregido',
      'paso_anulado',
      'viaje_despachado',
      'novedad_creada',
      'config_actualizada',
      'gps_tick',
      'planilla_cerrada',
    ];
    for (const t of tipos) {
      es.addEventListener(t, (ev) => {
        try {
          onEvento(t, JSON.parse(ev.data));
        } catch {
          onEvento(t, {});
        }
      });
    }
    es.onerror = () => {
      es.close();
      if (!cerrado) setTimeout(conectar, 4000);
    };
  }

  conectar();
  return () => {
    cerrado = true;
    if (es) es.close();
  };
}
