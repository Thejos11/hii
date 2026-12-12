import { api } from '../api.js';
import {
  abrirModal,
  descargarArchivo,
  esc,
  formatoDuracion,
  formatoHoraBogota,
  mostrarToast,
} from '../utils.js';

export async function renderReportes(container) {
  let data;
  try {
    data = await api.reportesResumen();
  } catch (err) {
    if (container.isStale?.()) return;
    container.innerHTML = `<div class="card">Error cargando reportes: ${esc(err.message)}</div>`;
    return;
  }
  if (container.isStale?.()) return;

  const { globales, porRuta, novedadesRecientes, auditoriaReciente } = data;

  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:14px;">
      <div>
        <h2 style="margin:0; font-size:1.25rem;">Reportes y analítica de servicio</h2>
        <div class="card-sub">Puntualidad de intervalo, rachas de busetas juntas, huecos y exportación GTFS / CSV</div>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <button id="btn-descargar-csv" type="button" class="btn btn-outline btn-sm">Descargar Planilla (.CSV)</button>
        <button id="btn-ver-gtfs" type="button" class="btn btn-primary btn-sm">Exportar GTFS (frequencies.txt)</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-box">
        <div class="kpi-label">Cumplimiento de intervalo</div>
        <div class="kpi-val tabular" style="color:var(--bien);">${globales.cumplimientoPct}%</div>
        <div class="card-sub">${globales.bien} pasos en rango ideal</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Rachas juntas (&lt; 0.5×H)</div>
        <div class="kpi-val tabular" style="color:var(--junto);">${globales.muyJunto}</div>
        <div class="card-sub">Alertas de vehículos pegados</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Huecos críticos (&gt; 1.5×H)</div>
        <div class="kpi-val tabular" style="color:var(--hueco);">${globales.hueco}</div>
        <div class="card-sub">Espera prolongada en paradero</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Total pasos válidos</div>
        <div class="kpi-val tabular">${globales.total}</div>
        <div class="card-sub">${globales.sinRef} primeros pasos del turno</div>
      </div>
    </div>

    <div class="grid-2" style="margin-bottom:16px;">
      <!-- Gráfico de barras apiladas SVG por ruta/sentido -->
      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Distribución de intervalo por ruta y sentido</h3>
          <span class="card-sub">Verde = Bien · Rojo = Juntas · Ámbar = Hueco</span>
        </div>
        <div style="display:flex; flex-direction:column; gap:10px;">
          ${porRuta
            .map((r) => {
              const base = Math.max(1, r.bien + r.muyJunto + r.hueco);
              const pBien = Math.round((r.bien / base) * 100);
              const pJunto = Math.round((r.muyJunto / base) * 100);
              const pHueco = Math.max(0, 100 - pBien - pJunto);
              return `
                <div>
                  <div style="display:flex; justify-content:space-between; font-size:0.84rem; margin-bottom:4px;">
                    <strong>${esc(r.clave)}</strong>
                    <span class="tabular card-sub">Prom ${formatoDuracion(r.intervaloPromedioSeg)} / Obj ${formatoDuracion(r.objetivoSeg)} (${r.cumplimientoPct}%)</span>
                  </div>
                  <div style="display:flex; height:14px; border-radius:999px; overflow:hidden; background:var(--sinref-bg);">
                    <div style="width:${pBien}%; background:#22c55e;" title="Bien: ${r.bien}"></div>
                    <div style="width:${pJunto}%; background:#ef4444;" title="Muy junto: ${r.muyJunto}"></div>
                    <div style="width:${pHueco}%; background:#f59e0b;" title="Hueco: ${r.hueco}"></div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </section>

      <!-- Novedades y Auditoría -->
      <div style="display:flex; flex-direction:column; gap:16px;">
        <section class="card">
          <div class="card-header">
            <h3 class="card-title">Novedades recientes</h3>
          </div>
          ${
            novedadesRecientes.length > 0
              ? novedadesRecientes
                  .slice(0, 5)
                  .map(
                    (n) => `
                  <div style="padding:7px 0; border-bottom:1px solid var(--border); font-size:0.85rem;">
                    <div style="display:flex; justify-content:space-between;">
                      <strong>${esc(n.rutaCodigo)} ${esc(n.sentido)} · ${esc(n.tipo)}</strong>
                      <span class="card-sub tabular">${formatoHoraBogota(n.creado_en_ms)}</span>
                    </div>
                    <div class="card-sub">${esc(n.descripcion)}</div>
                  </div>`
                  )
                  .join('')
              : `<div class="card-sub">Sin novedades registradas.</div>`
          }
        </section>

        <section class="card">
          <div class="card-header">
            <h3 class="card-title">Bitácora de auditoría (correcciones y anulaciones)</h3>
          </div>
          ${
            auditoriaReciente.length > 0
              ? auditoriaReciente
                  .slice(0, 5)
                  .map(
                    (a) => `
                  <div style="padding:7px 0; border-bottom:1px solid var(--border); font-size:0.84rem;">
                    <div style="display:flex; justify-content:space-between;">
                      <strong>${esc(a.accion)} (Paso #${a.pasoId})</strong>
                      <span class="card-sub tabular">${formatoHoraBogota(a.creadoEnMs)}</span>
                    </div>
                    <div class="card-sub">${esc(a.motivo)} · ${esc(a.usuario || 'Sistema')}</div>
                  </div>`
                  )
                  .join('')
              : `<div class="card-sub">No hay correcciones ni anulaciones registradas hoy.</div>`
          }
        </section>
      </div>
    </div>
  `;

  document.getElementById('btn-descargar-csv').onclick = async () => {
    try {
      const csv = await api.exportarPlanillaCsv();
      descargarArchivo('motiruta_planilla.csv', csv, 'text/csv;charset=utf-8');
      mostrarToast('Planilla CSV descargada');
    } catch (err) {
      mostrarToast(err.message, 'err');
    }
  };

  document.getElementById('btn-ver-gtfs').onclick = async () => {
    try {
      const { archivos } = await api.exportarGtfs();
      const nombres = Object.keys(archivos);
      abrirModal(
        `
        <h3 style="margin-top:0;">Exportación GTFS (compatible con SETP y mapas)</h3>
        <p class="card-sub"><code>frequencies.txt</code> modela las rutas de Cúcuta por intervalo objetivo (<code>headway_secs</code>) según cada franja horaria.</p>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:10px;">
          ${nombres
            .map((n, i) => `<button type="button" class="btn btn-sm ${i === 2 ? 'btn-primary' : 'btn-outline'} btn-tab-gtfs" data-file="${esc(n)}">${esc(n)}</button>`)
            .join('')}
        </div>
        <pre id="gtfs-preview" class="code-preview">${esc(archivos['frequencies.txt'])}</pre>
        <div style="display:flex; justify-content:space-between; gap:8px; margin-top:12px;">
          <button type="button" id="gtfs-cerrar" class="btn btn-outline">Cerrar</button>
          <button type="button" id="gtfs-descargar" class="btn btn-primary">Descargar frequencies.txt</button>
        </div>
        `,
        (card, cerrar) => {
          let archivoActual = 'frequencies.txt';
          card.querySelector('#gtfs-cerrar').onclick = cerrar;
          card.querySelectorAll('.btn-tab-gtfs').forEach((b) => {
            b.onclick = () => {
              archivoActual = b.dataset.file;
              card.querySelector('#gtfs-preview').textContent = archivos[archivoActual];
              card.querySelector('#gtfs-descargar').textContent = `Descargar ${archivoActual}`;
              card.querySelectorAll('.btn-tab-gtfs').forEach((x) => {
                x.classList.toggle('btn-primary', x === b);
                x.classList.toggle('btn-outline', x !== b);
              });
            };
          });
          card.querySelector('#gtfs-descargar').onclick = () => {
            descargarArchivo(archivoActual, archivos[archivoActual], 'text/csv;charset=utf-8');
            mostrarToast(`${archivoActual} descargado`);
          };
        }
      );
    } catch (err) {
      mostrarToast(err.message, 'err');
    }
  };
}
