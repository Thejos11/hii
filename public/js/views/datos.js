import { api } from '../api.js';
import { esc, formatoHoraBogota, mostrarToast } from '../utils.js';

function filaChecklist(etiqueta, valor, total, detalle) {
  const completo = total > 0 && valor >= total;
  const porcentaje = total > 0 ? Math.round((valor / total) * 100) : 0;
  return `
    <div class="diag-fila">
      <div>
        <strong>${esc(etiqueta)}</strong>
        <div class="card-sub">${esc(detalle)}</div>
      </div>
      <div style="display:flex; align-items:center; gap:10px;">
        <span class="tabular card-sub">${valor}/${total} (${porcentaje}%)</span>
        <span class="estado-pill ${completo ? 'pill-BIEN' : 'pill-HUECO'}">
          ${completo ? 'Completo' : 'Revisar'}
        </span>
      </div>
    </div>
  `;
}

export async function renderDatos(container) {
  let data;
  try {
    data = await api.diagnostico();
  } catch (err) {
    if (container.isStale?.()) return;
    container.innerHTML = `<div class="card">Error cargando el diagnóstico: ${esc(err.message)}</div>`;
    return;
  }
  if (container.isStale?.()) return;

  const { datos, conteos, cobertura, asimetricas, faltantes, gtfs, umbrales, formulas, pendientes, fuentes, advertencias } =
    data;
  const totalSentidos = conteos.sentidos || 0;
  const sentidosConReloj = totalSentidos - cobertura.sentidosSinReloj;
  const sentidosConFranja = totalSentidos - cobertura.sentidosSinFranja;
  const rutasCompletas = conteos.rutas - cobertura.rutasIncompletas;

  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:14px;">
      <div>
        <h2 style="margin:0; font-size:1.25rem;">Datos, cobertura y vigencia</h2>
        <div class="card-sub">Trazabilidad de las fuentes, calidad del catálogo y preparación para exportar GTFS</div>
      </div>
      <button id="btn-refrescar-datos" type="button" class="btn btn-outline btn-sm">Actualizar diagnóstico</button>
    </div>

    <section class="card diag-aviso">
      <div class="card-header" style="margin-bottom:6px;">
        <h3 class="card-title">Antes de usar en producción</h3>
        <span class="badge-amc">Datos de demostración</span>
      </div>
      ${advertencias
        .map(
          (a) =>
            `<div class="diag-aviso-linea"><span aria-hidden="true">!</span><span>${esc(a)}</span></div>`
        )
        .join('')}
      <div class="card-sub" style="margin-top:8px;">
        Fuente: ${esc(datos.fuente)} · Vigencia: ${esc(datos.vigencia)} · Carácter: ${esc(datos.caracter)}
      </div>
    </section>

    <div class="kpi-grid">
      <div class="kpi-box">
        <div class="kpi-label">Rutas sembradas</div>
        <div class="kpi-val tabular">${conteos.rutas}</div>
        <div class="card-sub">${conteos.sentidos} sentidos · ${conteos.empresas} empresa(s)</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Cobertura operativa</div>
        <div class="kpi-val tabular" style="color:var(--${cobertura.coberturaPct === 100 ? 'bien' : 'hueco'});">${cobertura.coberturaPct}%</div>
        <div class="card-sub">Sentidos con reloj y franja vigente</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Relojes / franjas</div>
        <div class="kpi-val tabular">${conteos.relojes} / ${conteos.franjas}</div>
        <div class="card-sub">${conteos.puntosControl} puntos de control únicos</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">Actividad reciente</div>
        <div class="kpi-val tabular">${conteos.pasosUltimas24h}</div>
        <div class="card-sub">${
          conteos.ultimaActividadMs
            ? `Último paso ${formatoHoraBogota(conteos.ultimaActividadMs)}`
            : 'Sin pasos registrados'
        }</div>
      </div>
    </div>

    <div class="grid-2" style="margin-bottom:16px;">
      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Calidad del catálogo</h3>
          <span class="card-sub">Todo en verde significa que el flujo puede operar de punta a punta</span>
        </div>
        <div class="diag-lista">
          ${filaChecklist(
            'Cada sentido tiene puntos de control',
            sentidosConReloj,
            totalSentidos,
            faltantes.sinReloj.length
              ? `${faltantes.sinReloj.length} sentido(s) sin reloj; no se puede registrar en ellos.`
              : 'Todos los sentidos tienen al menos un reloj.'
          )}
          ${filaChecklist(
            'Cada sentido tiene franja horaria',
            sentidosConFranja,
            totalSentidos,
            faltantes.sinFranja.length
              ? `${faltantes.sinFranja.length} sentido(s) usan el intervalo base.`
              : 'Todas las franjas horarias están configuradas.'
          )}
          ${filaChecklist(
            'Rutas con ambos sentidos',
            rutasCompletas,
            conteos.rutas,
            cobertura.rutasIncompletas > 0
              ? `${cobertura.rutasIncompletas} ruta(s) no permiten calcular flota simétrica.`
              : 'Todas las rutas tienen IDA y VUELTA.'
          )}
          ${filaChecklist(
            'Flota activa disponible',
            conteos.vehiculosActivos > 0 ? 1 : 0,
            1,
            conteos.vehiculosActivos > 0
              ? `${conteos.vehiculosActivos} vehículo(s) activos.`
              : 'No hay vehículos activos.'
          )}
          ${filaChecklist(
            'Exportación GTFS lista',
            gtfs.listo ? 1 : 0,
            1,
            gtfs.listo
              ? `${gtfs.archivos.length} archivos, incluyendo frequencies.txt y stop_times.txt.`
              : 'Complete la cobertura de relojes y franjas para exportar.'
          )}
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Rutas asimétricas (> 50 %)</h3>
          <span class="card-sub">El intervalo de ida y vuelta difiere; el sistema no asume sentidos iguales</span>
        </div>
        ${
          asimetricas.length > 0
            ? `<div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr><th>Ruta</th><th>IDA</th><th>VUELTA</th><th>Diferencia</th></tr>
                  </thead>
                  <tbody>
                    ${asimetricas
                      .map(
                        (r) => `
                        <tr>
                          <td><strong>${esc(r.codigo)}</strong><div class="card-sub">${esc(r.nombre)}</div></td>
                          <td class="tabular">${r.intervaloIdaMin} min</td>
                          <td class="tabular">${r.intervaloVueltaMin} min</td>
                          <td><span class="estado-pill pill-HUECO">+${r.diferenciaPct}%</span></td>
                        </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : `<div class="card-sub">No hay rutas asimétricas con los datos actuales.</div>`
        }
        <div class="card-sub" style="margin-top:10px;">
          Umbrales de servicio: racha si <strong>h &lt; ${umbrales.inferior}×H</strong> · hueco si
          <strong>h &gt; ${umbrales.superior}×H</strong>. ${esc(umbrales.nota)}
        </div>
      </section>
    </div>

    <div class="grid-2" style="margin-bottom:16px;">
      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Fórmulas de planeación AMC</h3>
          <span class="card-sub">Implementadas en src/domain/intervalos.js</span>
        </div>
        <div class="diag-lista">
          ${formulas
            .map(
              (f) => `
              <div class="diag-fila">
                <span>${esc(f.magnitud)}</span>
                <code class="diag-formula tabular">${esc(f.formula)}</code>
              </div>`
            )
            .join('')}
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <h3 class="card-title">Pendientes para datos oficiales</h3>
          <span class="card-sub">Tomado del plan de trabajo del AMC</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Pendiente</th><th>Acción</th></tr></thead>
            <tbody>
              ${pendientes
                .map(
                  (p) => `
                  <tr>
                    <td><strong>${esc(p.tema)}</strong></td>
                    <td class="card-sub">${esc(p.accion)}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <section class="card">
      <div class="card-header">
        <h3 class="card-title">Fuentes y notas del feed GTFS</h3>
      </div>
      <ul class="diag-fuentes">
        ${fuentes.map((f) => `<li>${esc(f)}</li>`).join('')}
      </ul>
      <div class="card-sub" style="margin-top:10px;">
        ${esc(datos.notaGtfs)} Diagnóstico generado a las ${formatoHoraBogota(actualizadoMs)} (Bogotá).
      </div>
    </section>
  `;

  document.getElementById('btn-refrescar-datos').onclick = async () => {
    mostrarToast('Actualizando diagnóstico…');
    await renderDatos(container);
  };
}
