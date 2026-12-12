import { api } from '../api.js';
import { esc, formatoHoraBogota, mostrarToast } from '../utils.js';

// Límites geográficos de Cúcuta y su Área Metropolitana (El Zulia -> Villa del Rosario, Los Patios -> Aeropuerto)
const BOUNDS = {
  minLon: -72.615,
  maxLon: -72.445,
  minLat: 7.815,
  maxLat: 7.942,
};

function proyectar(lat, lon, width = 800, height = 520) {
  const x = ((lon - BOUNDS.minLon) / (BOUNDS.maxLon - BOUNDS.minLon)) * (width - 80) + 40;
  const y = height - (((lat - BOUNDS.minLat) / (BOUNDS.maxLat - BOUNDS.minLat)) * (height - 70) + 35);
  return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
}

export async function renderMapa(container, state) {
  let data;
  try {
    data = await api.flotaGps();
  } catch (err) {
    if (container.isStale?.()) return;
    container.innerHTML = `<div class="card">No se pudo cargar el mapa en vivo: ${esc(err.message)}</div>`;
    return;
  }
  if (container.isStale?.()) return;

  const { flota, puntos, trazados } = data;

  // Agrupar trazados por rutaSentidoId
  const corredores = new Map();
  for (const t of trazados) {
    if (!corredores.has(t.rutaSentidoId)) {
      corredores.set(t.rutaSentidoId, { rutaCodigo: t.rutaCodigo, sentido: t.sentido, puntos: [] });
    }
    corredores.get(t.rutaSentidoId).puntos.push(t);
  }

  // Referencia hidrográfica estilizada (Río Pamplonita y Río Táchira)
  const rioPamplonita = [
    proyectar(7.82, -72.502),
    proyectar(7.855, -72.495),
    proyectar(7.888, -72.492),
    proyectar(7.925, -72.487),
  ]
    .map((p) => `${p.x},${p.y}`)
    .join(' ');

  const rioTachira = [
    proyectar(7.82, -72.456),
    proyectar(7.86, -72.454),
    proyectar(7.895, -72.463),
    proyectar(7.93, -72.458),
  ]
    .map((p) => `${p.x},${p.y}`)
    .join(' ');

  const vehs = state.bootstrap?.vehiculos || [];
  const sentidos = state.bootstrap?.sentidos || [];
  const rutas = state.bootstrap?.rutas || [];

  const seleccionado = flota.find((f) => f.vehiculoId === Number(state.selectedBusGpsId)) || flota[0];

  container.innerHTML = `
    <div class="map-layout">
      <section class="map-canvas-wrap">
        <div class="map-legend">
          <span><strong>Mapa Táctico AMC · Cúcuta</strong> (funciona incluso sin señal)</span>
          <span style="color:#38bdf8;">● Río Pamplonita / Táchira</span>
          <span style="color:#2dd4bf;">● Busetas activas (${flota.length})</span>
          <span style="color:#fbbf24;">◆ Puntos de control / Relojes (${puntos.length})</span>
        </div>

        <svg id="mapa-cucuta-svg" class="map-svg" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid meet">
          <defs>
            <pattern id="grid-cucuta" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M 40 0 L 0 0 0 40" fill="none" stroke="rgba(148,163,184,0.08)" stroke-width="1"/>
            </pattern>
          </defs>
          <rect width="800" height="520" fill="#0c1626"/>
          <rect width="800" height="520" fill="url(#grid-cucuta)"/>

          <!-- Ríos de referencia -->
          <polyline points="${rioPamplonita}" fill="none" stroke="rgba(56,189,248,0.28)" stroke-width="8" stroke-linecap="round"/>
          <polyline points="${rioTachira}" fill="none" stroke="rgba(56,189,248,0.20)" stroke-width="6" stroke-linecap="round"/>

          <!-- Trazados de corredores -->
          ${[...corredores.values()]
            .slice(0, 12)
            .map((c, idx) => {
              const pts = c.puntos.map((p) => {
                const xy = proyectar(p.lat, p.lon);
                return `${xy.x},${xy.y}`;
              });
              const color = idx % 2 === 0 ? 'rgba(20, 184, 166, 0.35)' : 'rgba(245, 158, 11, 0.25)';
              return `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="3" stroke-dasharray="6 4"/>`;
            })
            .join('')}

          <!-- Puntos de control / Relojes -->
          ${puntos
            .map((p) => {
              const xy = proyectar(p.lat, p.lon);
              return `
                <g class="map-stop" transform="translate(${xy.x},${xy.y})">
                  <rect x="-5" y="-5" width="10" height="10" rx="2" transform="rotate(45)" fill="${p.es_terminal ? '#f59e0b' : '#94a3b8'}" stroke="#0f172a" stroke-width="1.5"/>
                  <text x="9" y="4" fill="#cbd5e1" font-size="10.5" font-weight="600">${esc(p.zona === 'Centro' ? p.nombre.split('(')[0] : p.zona)}</text>
                </g>
              `;
            })
            .join('')}

          <!-- Busetas en vivo -->
          ${flota
            .map((bus) => {
              const xy = proyectar(bus.lat, bus.lon);
              const esSel = seleccionado && seleccionado.vehiculoId === bus.vehiculoId;
              return `
                <g class="map-bus" data-veh-id="${bus.vehiculoId}" transform="translate(${xy.x},${xy.y})" style="cursor:pointer;">
                  ${esSel ? `<circle r="18" fill="rgba(45,212,191,0.22)" stroke="#2dd4bf" stroke-width="1.5"/>` : ''}
                  <circle r="11" fill="${bus.fuente === 'CONDUCTOR_GPS' ? '#f59e0b' : '#14b8a6'}" stroke="#042f2e" stroke-width="2"/>
                  <text y="3.5" text-anchor="middle" fill="#042f2e" font-size="9.5" font-weight="900">${esc(bus.numeroInterno)}</text>
                  <text x="14" y="4" fill="#f8fafc" font-size="10" font-weight="700">${esc(bus.rutaCodigo)}</text>
                </g>
              `;
            })
            .join('')}
        </svg>
      </section>

      <!-- Panel derecho: Telemetría + Modo Conductor GPS -->
      <div style="display:flex; flex-direction:column; gap:14px;">
        <section class="card">
          <div class="card-header" style="margin-bottom:8px;">
            <h3 class="card-title">Vehículo en seguimiento</h3>
            <span class="badge-amc">Fase 3 · GPS</span>
          </div>
          ${
            seleccionado
              ? `
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <div>
                  <div style="font-size:1.35rem; font-weight:900;" class="tabular">#${esc(seleccionado.numeroInterno)} · ${esc(seleccionado.placa)}</div>
                  <div class="card-sub">${esc(seleccionado.rutaCodigo)} (${esc(seleccionado.sentido)}) · ${esc(seleccionado.empresaNombre)}</div>
                </div>
                <span class="estado-pill pill-BIEN tabular">${seleccionado.velocidadKmH} km/h</span>
              </div>
              <div style="margin-top:10px; font-size:0.84rem;" class="tabular">
                <div>Tramo: ${esc(seleccionado.origenNombre)} → ${esc(seleccionado.destinoNombre)}</div>
                <div>Avance estimado: <strong>${Math.round(seleccionado.progresoRuta * 100)}%</strong> · Fuente: ${esc(seleccionado.fuente)}</div>
                <div class="card-sub">Último pulso: ${formatoHoraBogota(seleccionado.actualizadoEnMs)}</div>
              </div>
              `
              : `<div class="card-sub">No hay vehículos transmitiendo GPS en este momento.</div>`
          }
        </section>

        <!-- Modo Conductor: enviar pulso desde el navegador -->
        <section class="card">
          <div class="card-header" style="margin-bottom:8px;">
            <div>
              <h3 class="card-title">Modo Conductor (GPS celular)</h3>
              <div class="card-sub">Envía posición real del navegador o simula un pulso en el corredor</div>
            </div>
          </div>

          <form id="form-conductor-gps" style="display:flex; flex-direction:column; gap:10px;">
            <div>
              <label class="field-label">Vehículo</label>
              <select id="gps-veh" class="select">
                ${vehs.slice(0, 24).map((v) => `<option value="${v.id}">#${esc(v.numeroInterno)} · ${esc(v.placa)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="field-label">Ruta y sentido</label>
              <select id="gps-sentido" class="select">
                ${sentidos
                  .slice(0, 16)
                  .map((s) => {
                    const r = rutas.find((x) => x.id === s.rutaId);
                    return `<option value="${s.id}">${esc(r?.codigo)} ${esc(s.sentido)} (${esc(s.origenNombre)})</option>`;
                  })
                  .join('')}
              </select>
            </div>
            <div style="display:flex; gap:8px;">
              <button type="button" id="btn-gps-real" class="btn btn-primary" style="flex:1;">Usar GPS real</button>
              <button type="submit" class="btn btn-outline" style="flex:1;">Pulso simulado</button>
            </div>
          </form>
        </section>

        <!-- Lista rápida de flota en ruta -->
        <section class="card">
          <div class="card-header" style="margin-bottom:8px;">
            <h3 class="card-title">Flota activa (${flota.length})</h3>
          </div>
          <div class="pasos-list" style="max-height:200px;">
            ${flota
              .map(
                (f) => `
              <button type="button" class="paso-row btn-select-bus-gps" data-veh-id="${f.vehiculoId}" style="width:100%; text-align:left; cursor:pointer; grid-template-columns:auto 1fr auto;">
                <span class="bus-num tabular">#${esc(f.numeroInterno)}</span>
                <div>
                  <strong>${esc(f.rutaCodigo)} ${esc(f.sentido)}</strong>
                  <div class="card-sub tabular">${Math.round(f.progresoRuta * 100)}% recorrido</div>
                </div>
                <span class="tabular" style="font-weight:700;">${f.velocidadKmH} km/h</span>
              </button>`
              )
              .join('')}
          </div>
        </section>
      </div>
    </div>
  `;

  container.querySelectorAll('.map-bus, .btn-select-bus-gps').forEach((el) => {
    el.onclick = () => {
      state.selectedBusGpsId = Number(el.dataset.vehId);
      renderMapa(container, state);
    };
  });

  document.getElementById('form-conductor-gps').onsubmit = async (e) => {
    e.preventDefault();
    const vehiculoId = Number(document.getElementById('gps-veh').value);
    const rutaSentidoId = Number(document.getElementById('gps-sentido').value);
    const corredor = corredores.get(rutaSentidoId);
    const p = corredor?.puntos?.[Math.min(1, (corredor?.puntos?.length || 1) - 1)] || { lat: 7.8898, lon: -72.5015 };
    try {
      await api.enviarPulsoGps({
        vehiculoId,
        rutaSentidoId,
        lat: p.lat + (Math.random() - 0.5) * 0.004,
        lon: p.lon + (Math.random() - 0.5) * 0.004,
        velocidadKmH: Number((14 + Math.random() * 5).toFixed(1)),
        progresoRuta: Number((0.25 + Math.random() * 0.5).toFixed(2)),
        fuente: 'CONDUCTOR_GPS',
      });
      state.selectedBusGpsId = vehiculoId;
      mostrarToast('Pulso GPS enviado al centro de control');
      renderMapa(container, state);
    } catch (err) {
      mostrarToast(err.message, 'err');
    }
  };

  document.getElementById('btn-gps-real').onclick = () => {
    if (!navigator.geolocation) {
      mostrarToast('Tu navegador no soporta geolocalización; usa Pulso simulado', 'warn');
      return;
    }
    const vehiculoId = Number(document.getElementById('gps-veh').value);
    const rutaSentidoId = Number(document.getElementById('gps-sentido').value);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await api.enviarPulsoGps({
            vehiculoId,
            rutaSentidoId,
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            velocidadKmH: pos.coords.speed ? Number((pos.coords.speed * 3.6).toFixed(1)) : 16,
            fuente: 'CONDUCTOR_GPS',
          });
          mostrarToast('Ubicación GPS real enviada');
          renderMapa(container, state);
        } catch (err) {
          mostrarToast(err.message, 'err');
        }
      },
      () => mostrarToast('No se obtuvo permiso GPS; puedes usar Pulso simulado', 'warn'),
      { enableHighAccuracy: true, timeout: 6000 }
    );
  };
}
