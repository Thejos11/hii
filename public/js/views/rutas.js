import { api } from '../api.js';
import { esc, formatoDuracion, mostrarToast } from '../utils.js';

function calcularAMCCliente(L, V, iIda, iVuelta, h, d) {
  const T = (L / V) * 60;
  const T_ida = T / 2;
  const C = T * (1 + h);
  const q = (60 / iIda + 60 / iVuelta) / 2;
  const H = 60 / q;
  const N = C / H;
  const etaMin = (d / V) * 60;
  const asim = (Math.abs(iIda - iVuelta) / Math.min(iIda, iVuelta)) * 100;
  return { T, T_ida, C, q, H, N, etaMin, asim };
}

export async function renderRutas(container, state, recargarGlobal) {
  let data;
  try {
    data = await api.listarRutas();
  } catch (err) {
    if (container.isStale?.()) return;
    container.innerHTML = `<div class="card">Error cargando rutas AMC: ${esc(err.message)}</div>`;
    return;
  }
  if (container.isStale?.()) return;

  const rutas = data.rutas || [];
  if (!state.selectedRutaId && rutas.length > 0) {
    state.selectedRutaId = rutas[0].id;
  }
  const rutaSel = rutas.find((r) => r.id === Number(state.selectedRutaId)) || rutas[0];
  const filtro = (state.filtroRuta || '').toLowerCase();
  const rutasFiltradas = rutas.filter(
    (r) =>
      r.codigo.toLowerCase().includes(filtro) ||
      r.nombre.toLowerCase().includes(filtro) ||
      r.empresaNombre.toLowerCase().includes(filtro)
  );

  const puntosCatalogo = state.bootstrap?.puntosControl || [];

  container.innerHTML = `
    <div class="grid-2" style="margin-bottom:16px;">
      <!-- Calculadora interactiva de fórmulas AMC -->
      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Calculadora de planeación AMC</h2>
            <div class="card-sub">Fórmulas oficiales del diagnóstico Etapa II (Cúcuta y AMC)</div>
          </div>
          <span class="badge-amc">Fase 2</span>
        </div>

        <div class="grid-2" style="gap:10px;">
          <div>
            <label class="field-label">Longitud total ida+vuelta L (km)</label>
            <input id="calc-L" class="input tabular" type="number" step="0.2" value="${rutaSel?.longitud_km || 24.6}" />
          </div>
          <div>
            <label class="field-label">Velocidad media V (km/h)</label>
            <input id="calc-V" class="input tabular" type="number" step="0.2" value="${rutaSel?.velocidad_base_kmh || 15.2}" />
          </div>
          <div>
            <label class="field-label">Intervalo Ida (min)</label>
            <input id="calc-i-ida" class="input tabular" type="number" step="0.5" value="${rutaSel?.sentidos?.[0]?.intervalo_base_min || 5}" />
          </div>
          <div>
            <label class="field-label">Intervalo Vuelta (min)</label>
            <input id="calc-i-vuelta" class="input tabular" type="number" step="0.5" value="${rutaSel?.sentidos?.[1]?.intervalo_base_min || 8}" />
          </div>
          <div>
            <label class="field-label">Holgura en terminales h (%)</label>
            <input id="calc-h" class="input tabular" type="number" step="1" value="${Math.round((rutaSel?.holgura || 0.1) * 100)}" />
          </div>
          <div>
            <label class="field-label">Distancia a reloj d (km)</label>
            <input id="calc-d" class="input tabular" type="number" step="0.5" value="6.0" />
          </div>
        </div>

        <div id="calc-resultados" class="kpi-grid" style="grid-template-columns:repeat(3,1fr); margin-top:14px; margin-bottom:0;"></div>
      </section>

      <!-- Configuración de sentidos, franjas y recalibración -->
      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${esc(rutaSel?.codigo)} · ${esc(rutaSel?.nombre)}</h2>
            <div class="card-sub">${esc(rutaSel?.empresaNombre)} · Corredor ${esc(rutaSel?.corredor)}</div>
          </div>
        </div>

        ${
          rutaSel
            ? rutaSel.sentidos
                .map(
                  (s) => `
                <div style="border:1.5px solid var(--border); border-radius:12px; padding:12px; margin-bottom:12px; background:var(--surface-alt);">
                  <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
                    <div>
                      <strong>Sentido ${esc(s.sentido)}</strong>: ${esc(s.origen_nombre)} → ${esc(s.destino_nombre)}
                      <div class="card-sub tabular">Velocidad actual: ${s.velocidad_esperada_kmh} km/h · Intervalo base: ${s.intervalo_base_min} min</div>
                    </div>
                    <button type="button" class="btn btn-outline btn-sm btn-recalibrar" data-sentido-id="${s.id}">
                      Recalibrar V (N=20)
                    </button>
                  </div>

                  <div style="font-size:0.8rem; font-weight:700; margin-bottom:5px;">Relojes (${s.relojes.length}):</div>
                  <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:10px;">
                    ${s.relojes
                      .map(
                        (rpc) =>
                          `<span class="badge-amc">${rpc.orden}. ${esc(rpc.puntoNombre)} (${rpc.distancia_origen_km} km)</span>`
                      )
                      .join('')}
                  </div>

                  <div style="font-size:0.8rem; font-weight:700; margin-bottom:5px;">Franjas horarias (click para editar objetivo):</div>
                  <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:6px;">
                    ${s.franjas
                      .map(
                        (f) => `
                        <button
                          type="button"
                          class="bus-chip btn-editar-franja"
                          style="min-height:46px; align-items:flex-start; padding:8px 10px;"
                          data-sentido-id="${s.id}"
                          data-config-id="${f.id}"
                          data-nombre="${esc(f.nombre_franja)}"
                          data-min="${(f.intervalo_seg / 60).toFixed(1)}"
                          data-vel="${f.velocidad_kmh}"
                        >
                          <span>${esc(f.nombre_franja)}</span>
                          <small class="tabular">H = ${formatoDuracion(f.intervalo_seg)} · ${f.velocidad_kmh} km/h</small>
                        </button>`
                      )
                      .join('')}
                  </div>

                  <form class="form-add-reloj" data-sentido-id="${s.id}" style="display:flex; gap:6px; margin-top:10px; flex-wrap:wrap;">
                    <select name="puntoControlId" class="select" style="flex:1; min-width:170px; min-height:36px; padding:4px 8px;">
                      ${puntosCatalogo.map((p) => `<option value="${p.id}">${esc(p.nombre)}</option>`).join('')}
                    </select>
                    <input name="distancia" type="number" step="0.2" value="4.5" class="input tabular" style="width:90px; min-height:36px; padding:4px 8px;" placeholder="km" />
                    <button type="submit" class="btn btn-outline btn-sm">+ Agregar reloj</button>
                  </form>
                </div>`
                )
                .join('')
            : ''
        }
      </section>
    </div>

    <!-- Tabla completa de rutas AMC -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Catálogo de Rutas AMC (${rutas.length} sembradas)</h2>
          <div class="card-sub">Basado en data/rutas_amc_calculo.csv · Las rutas con &gt;50 % de diferencia Ida/Vuelta operan asimétricas</div>
        </div>
        <input id="buscar-ruta" class="input" style="max-width:290px;" type="search" placeholder="Buscar por código, ruta o empresa..." value="${esc(state.filtroRuta || '')}" />
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Código</th>
              <th>Ruta / Empresa</th>
              <th>L (km)</th>
              <th>V (km/h)</th>
              <th>Ida / Vuelta</th>
              <th>Ciclo C</th>
              <th>Flota N</th>
              <th>Asimetría</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${rutasFiltradas
              .map((r) => {
                const sIda = r.sentidos.find((s) => s.sentido === 'IDA');
                const sVuelta = r.sentidos.find((s) => s.sentido === 'VUELTA');
                const m = r.metricasAMC;
                return `
                  <tr>
                    <td class="tabular"><strong>${esc(r.codigo)}</strong></td>
                    <td>
                      <strong>${esc(r.nombre)}</strong>
                      <div class="card-sub">${esc(r.empresaNombre)}</div>
                    </td>
                    <td class="tabular">${r.longitud_km}</td>
                    <td class="tabular">${r.velocidad_base_kmh}</td>
                    <td class="tabular">${sIda?.intervalo_base_min ?? '-'} / ${sVuelta?.intervalo_base_min ?? '-'} min</td>
                    <td class="tabular">${m ? `${m.tiempoCicloMin} min` : '-'}</td>
                    <td class="tabular">${m ? `${m.flotaRequerida} (${m.flotaEntera} bus)` : '-'}</td>
                    <td>
                      ${
                        m?.esAsimetrica
                          ? `<span class="estado-pill pill-HUECO">+${m.diferenciaSentidosPct}%</span>`
                          : `<span class="estado-pill pill-BIEN">Simétrica</span>`
                      }
                    </td>
                    <td>
                      <button type="button" class="btn btn-outline btn-sm btn-ver-ruta" data-ruta-id="${r.id}">Configurar</button>
                    </td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  function actualizarCalculadora() {
    const L = Number(document.getElementById('calc-L').value) || 20;
    const V = Number(document.getElementById('calc-V').value) || 15;
    const iIda = Number(document.getElementById('calc-i-ida').value) || 6;
    const iVuelta = Number(document.getElementById('calc-i-vuelta').value) || 6;
    const h = (Number(document.getElementById('calc-h').value) || 10) / 100;
    const d = Number(document.getElementById('calc-d').value) || 5;
    const r = calcularAMCCliente(L, V, iIda, iVuelta, h, d);

    document.getElementById('calc-resultados').innerHTML = `
      <div class="kpi-box"><div class="kpi-label">Viaje Ida+Vuelta (T)</div><div class="kpi-val tabular">${r.T.toFixed(1)} min</div></div>
      <div class="kpi-box"><div class="kpi-label">Ciclo con holgura (C)</div><div class="kpi-val tabular">${r.C.toFixed(1)} min</div></div>
      <div class="kpi-box"><div class="kpi-label">Flota pico (N = C/H)</div><div class="kpi-val tabular">${Math.ceil(r.N)} busetas</div><div class="card-sub tabular">Exacto: ${r.N.toFixed(2)}</div></div>
      <div class="kpi-box"><div class="kpi-label">Flujo medio (q)</div><div class="kpi-val tabular">${r.q.toFixed(1)} veh/h</div></div>
      <div class="kpi-box"><div class="kpi-label">Intervalo medio (H)</div><div class="kpi-val tabular">${r.H.toFixed(1)} min</div><div class="card-sub">${r.asim > 50 ? `Asimétrica (${r.asim.toFixed(0)}%)` : 'Balanceada'}</div></div>
      <div class="kpi-box"><div class="kpi-label">ETA al reloj (t)</div><div class="kpi-val tabular">${r.etaMin.toFixed(1)} min</div></div>
    `;
  }

  ['calc-L', 'calc-V', 'calc-i-ida', 'calc-i-vuelta', 'calc-h', 'calc-d'].forEach((id) => {
    document.getElementById(id).oninput = actualizarCalculadora;
  });
  actualizarCalculadora();

  document.getElementById('buscar-ruta').oninput = (e) => {
    state.filtroRuta = e.target.value;
    const q = state.filtroRuta.toLowerCase();
    container.querySelectorAll('tbody tr').forEach((tr) => {
      const txt = tr.textContent.toLowerCase();
      tr.style.display = txt.includes(q) ? '' : 'none';
    });
  };

  container.querySelectorAll('.btn-ver-ruta').forEach((btn) => {
    btn.onclick = () => {
      state.selectedRutaId = Number(btn.dataset.rutaId);
      renderRutas(container, state, recargarGlobal);
    };
  });

  container.querySelectorAll('.btn-editar-franja').forEach((btn) => {
    btn.onclick = async () => {
      const sentidoId = Number(btn.dataset.sentidoId);
      const configId = Number(btn.dataset.configId);
      const nuevoMin = prompt(`Nuevo intervalo objetivo (minutos) para "${btn.dataset.nombre}":`, btn.dataset.min);
      if (!nuevoMin) return;
      const nuevaVel = prompt('Velocidad esperada (km/h):', btn.dataset.vel);
      if (!nuevaVel) return;
      try {
        await api.actualizarConfig(sentidoId, {
          configId,
          intervaloMin: Number(nuevoMin),
          velocidadKmH: Number(nuevaVel),
        });
        mostrarToast('Franja horaria actualizada');
        await recargarGlobal();
      } catch (err) {
        mostrarToast(err.message, 'err');
      }
    };
  });

  container.querySelectorAll('.form-add-reloj').forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const sentidoId = Number(form.dataset.sentidoId);
      const puntoControlId = Number(form.puntoControlId.value);
      const distanciaOrigenKm = Number(form.distancia.value);
      try {
        await api.agregarReloj(sentidoId, { puntoControlId, distanciaOrigenKm, tipo: 'RELOJ' });
        mostrarToast('Punto de control agregado al sentido');
        await recargarGlobal();
      } catch (err) {
        mostrarToast(err.message, 'err');
      }
    };
  });

  container.querySelectorAll('.btn-recalibrar').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api.recalibrarVelocidad(Number(btn.dataset.sentidoId));
        if (res.velocidadKmH) {
          mostrarToast(`Velocidad recalibrada a ${res.velocidadKmH} km/h (${res.muestrasUsadas} pasadas)`);
          await recargarGlobal();
        } else {
          mostrarToast('Aún no hay suficientes viajes con tiempo real de tramo para recalibrar', 'warn');
        }
      } catch (err) {
        mostrarToast(err.message, 'err');
      }
    };
  });
}
