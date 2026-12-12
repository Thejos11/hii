import { api, getToken, suscribirEventos } from './api.js';
import {
  estaSinSenal,
  getSimulacionSinSenal,
  listarColaOffline,
  setSimulacionSinSenal,
} from './offline.js';
import { formatoHoraBogota, mostrarToast } from './utils.js';
import { renderPlanillero } from './views/planillero.js';
import { renderRutas } from './views/rutas.js';
import { renderMapa } from './views/mapa.js';
import { renderReportes } from './views/reportes.js';
import { renderDatos } from './views/datos.js';

const VISTAS_VALIDAS = new Set(['planillero', 'mapa', 'rutas', 'reportes', 'datos']);
const ETIQUETAS_ROL = {
  PLANILLERO: 'Planillero',
  DESPACHADOR: 'Despachador',
  ADMIN_EMPRESA: 'Admin. empresa',
  COORDINADOR_AMC: 'Coordinador AMC',
};
let appIniciada = false;
let detenerEventos = null;
let eventosActivos = false;
let refrescoPendiente = null;

function obtenerVistaInicial() {
  const hash = window.location.hash.replace('#', '').trim();
  if (VISTAS_VALIDAS.has(hash)) return hash;
  const saved = sessionStorage.getItem('motiruta_view');
  if (VISTAS_VALIDAS.has(saved)) return saved;
  return 'planillero';
}

const state = {
  view: obtenerVistaInicial(),
  bootstrap: null,
  selectedRpcId: null,
  selectedRutaId: null,
  selectedBusGpsId: null,
  filtroRuta: '',
  usuario: null,
  serverOffsetMs: 0,
  renderToken: 0,
};

function cambiarVista(vista) {
  if (!VISTAS_VALIDAS.has(vista)) return;
  state.view = vista;
  sessionStorage.setItem('motiruta_view', vista);
  if (window.location.hash !== `#${vista}`) {
    history.replaceState(null, '', `#${vista}`);
  }
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === vista);
  });
}

async function actualizarIndicadoresConexion() {
  const sinSenal = estaSinSenal();
  const dot = document.getElementById('dot-conexion');
  const txt = document.getElementById('texto-conexion');
  const btnSync = document.getElementById('btn-sync-ahora');
  const badge = document.getElementById('badge-pendientes');

  if (dot) dot.classList.toggle('offline', sinSenal);
  if (txt) {
    txt.textContent = getSimulacionSinSenal()
      ? 'Simulando sin señal'
      : sinSenal
        ? 'Sin conexión'
        : 'En línea';
  }

  const cola = await listarColaOffline();
  if (btnSync && badge) {
    if (cola.length > 0) {
      btnSync.classList.remove('hidden');
      badge.textContent = `${cola.length} pendiente${cola.length > 1 ? 's' : ''}`;
    } else {
      btnSync.classList.add('hidden');
    }
  }
}

async function renderVistaActual() {
  const main = document.getElementById('main-content');
  if (!main) return;

  const token = ++state.renderToken;
  await actualizarIndicadoresConexion();
  if (token !== state.renderToken) return;

  const vistaAlIniciar = state.view;
  main.isStale = () => token !== state.renderToken || state.view !== vistaAlIniciar;

  if (vistaAlIniciar === 'planillero') {
    await renderPlanillero(main, state, renderVistaActual);
  } else if (vistaAlIniciar === 'rutas') {
    await renderRutas(main, state, renderVistaActual);
  } else if (vistaAlIniciar === 'mapa') {
    await renderMapa(main, state);
  } else if (vistaAlIniciar === 'reportes') {
    await renderReportes(main);
  } else if (vistaAlIniciar === 'datos') {
    await renderDatos(main);
  }
}

function inicializarTemas() {
  const saved = localStorage.getItem('motiruta_theme') || 'claro';
  document.documentElement.setAttribute('data-theme', saved);

  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeSet === saved);
    btn.onclick = () => {
      const t = btn.dataset.themeSet;
      document.documentElement.setAttribute('data-theme', t);
      localStorage.setItem('motiruta_theme', t);
      document.querySelectorAll('.theme-btn').forEach((x) => {
        x.classList.toggle('active', x.dataset.themeSet === t);
      });
    };
  });
}

function iniciarRelojOficial() {
  const el = document.getElementById('reloj-oficial-texto');
  setInterval(() => {
    if (!el) return;
    const ahoraServidor = Date.now() + state.serverOffsetMs;
    el.textContent = `Hora oficial AMC · ${formatoHoraBogota(ahoraServidor)} (Bogotá)`;
  }, 1000);
}

async function sincronizarYRefrescar() {
  try {
    const res = await api.sincronizarPendientes();
    if (res.descartados > 0) {
      mostrarToast(`${res.descartados} registros rechazados por el servidor y descartados`, 'warn');
    }
    if (res.procesadas > 0) {
      mostrarToast(`Se sincronizaron ${res.procesadas} registros pendientes`);
      await renderVistaActual();
    } else {
      await actualizarIndicadoresConexion();
    }
  } catch (err) {
    mostrarToast(err.message, 'warn');
  }
}

function actualizarChipUsuario() {
  const chip = document.getElementById('user-chip');
  const nombre = document.getElementById('user-name');
  const rol = document.getElementById('user-role');
  if (!chip || !nombre || !rol) return;
  if (!state.usuario) {
    chip.classList.add('hidden');
    return;
  }
  nombre.textContent = state.usuario.nombreCompleto || state.usuario.username || 'Usuario';
  rol.textContent = ETIQUETAS_ROL[state.usuario.rol] || state.usuario.rol;
  chip.classList.remove('hidden');
}

function mostrarLogin(mensaje = '') {
  const login = document.getElementById('login-screen');
  const msg = document.getElementById('login-mensaje');
  const submit = document.getElementById('login-submit');
  if (!login) return;
  login.classList.remove('hidden');
  actualizarChipUsuario();
  if (msg) msg.textContent = mensaje;
  if (submit) submit.disabled = false;
  const usuario = document.getElementById('login-usuario');
  (usuario || document.getElementById('login-password'))?.focus();
}

function ocultarLogin() {
  document.getElementById('login-screen')?.classList.add('hidden');
}

async function manejarLogin(ev) {
  ev.preventDefault();
  const usuarioInput = document.getElementById('login-usuario');
  const passwordInput = document.getElementById('login-password');
  const submit = document.getElementById('login-submit');
  const msg = document.getElementById('login-mensaje');
  const username = usuarioInput?.value.trim() || '';
  const password = passwordInput?.value || '';
  if (msg) msg.textContent = '';
  if (submit) submit.disabled = true;
  try {
    const data = await api.login(username, password);
    state.usuario = data.usuario;
    if (passwordInput) passwordInput.value = '';
    ocultarLogin();
    await iniciarApp();
  } catch (err) {
    if (msg) {
      msg.textContent =
        err.status === 401
          ? 'Usuario o contraseña incorrectos.'
          : err.message || 'No se pudo iniciar sesión.';
    }
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function cerrarSesion() {
  detenerEventos?.();
  detenerEventos = null;
  eventosActivos = false;
  try {
    await api.logout();
  } catch {
    // La sesión local se limpia igualmente
  }
  state.usuario = null;
  state.bootstrap = null;
  mostrarLogin('Sesión cerrada.');
}

async function iniciarApp() {
  actualizarChipUsuario();
  const selRol = document.getElementById('select-rol');
  if (selRol) selRol.classList.add('hidden');

  if (!appIniciada) {
    appIniciada = true;
    // Navegación
    cambiarVista(state.view);
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.onclick = () => {
        cambiarVista(btn.dataset.view);
        renderVistaActual();
      };
    });

    window.addEventListener('hashchange', () => {
      const h = window.location.hash.replace('#', '').trim();
      if (VISTAS_VALIDAS.has(h) && h !== state.view) {
        cambiarVista(h);
        renderVistaActual();
      }
    });

    // Botón simular sin señal
    document.getElementById('btn-simular-offline').onclick = async () => {
      const nuevo = !getSimulacionSinSenal();
      setSimulacionSinSenal(nuevo);
      await actualizarIndicadoresConexion();
      if (nuevo) {
        mostrarToast('Modo sin señal activado: los pasos se guardarán localmente', 'warn');
      } else {
        mostrarToast('Señal restablecida');
        await sincronizarYRefrescar();
      }
    };

    document.getElementById('btn-sync-ahora').onclick = sincronizarYRefrescar;
    document.getElementById('btn-logout').onclick = cerrarSesion;
    window.addEventListener('online', sincronizarYRefrescar);
    window.addEventListener('offline', actualizarIndicadoresConexion);
  }

  // Actualización en vivo por SSE filtrada por vista activa.
  if (!eventosActivos) {
    eventosActivos = true;
    detenerEventos = suscribirEventos((tipo) => {
      if (tipo === 'gps_tick' && state.view !== 'mapa') return;
      if (state.view === 'rutas' && tipo !== 'config_actualizada') return;
      if (state.view === 'datos') return;
      if (refrescoPendiente) clearTimeout(refrescoPendiente);
      refrescoPendiente = setTimeout(() => {
        renderVistaActual();
      }, 250);
    });
  }

  try {
    state.bootstrap = await api.bootstrap();
    state.serverOffsetMs = (state.bootstrap.servidorMs || Date.now()) - Date.now();
  } catch (err) {
    if (err.status === 401) {
      state.usuario = null;
      mostrarLogin('Tu sesión expiró. Inicia sesión de nuevo.');
      return;
    }
    mostrarToast(`Error conectando al servidor: ${err.message}`, 'err');
  }

  await renderVistaActual();
}

async function iniciar() {
  inicializarTemas();
  iniciarRelojOficial();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  document.getElementById('form-login')?.addEventListener('submit', manejarLogin);
  window.addEventListener('motiruta:sesion-expirada', () => {
    if (state.usuario) {
      state.usuario = null;
      detenerEventos?.();
      detenerEventos = null;
      eventosActivos = false;
      mostrarLogin('Tu sesión expiró. Inicia sesión de nuevo.');
    }
  });

  if (getToken()) {
    try {
      const data = await api.me();
      state.usuario = data.usuario;
    } catch {
      state.usuario = null;
    }
  }

  if (!state.usuario) {
    mostrarLogin();
    return;
  }

  ocultarLogin();
  await iniciarApp();
}

iniciar();
