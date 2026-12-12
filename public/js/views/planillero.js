import { api } from '../api.js';
import { listarColaOffline } from '../offline.js';
import {
  abrirModal,
  esc,
  etiquetaEstado,
  formatoDuracion,
  formatoHoraBogota,
  formatoHoraCorta,
  mostrarToast,
} from '../utils.js';

let timerSemaforo = null;

export async function renderPlanillero(container, state, recargarGlobal) {
  if (timerSemaforo) {
    clearInterval(timerSemaforo);
    timerSemaforo = null;
  }

  const relojes = state.bootstrap?.relojes || [];
  if (!state.selectedRpcId && relojes.length > 0) {
    // Preferir un punto RELOJ (orden 2) de R01 si existe
    const preferido = relojes.find((r) => r.rutaCodigo === 'R01' && r.tipo === 'RELOJ') || relojes[0];
    state.selectedRpcId = preferido.rutaPuntoControlId;
  }

  const rutasUnicas = [];
  const rutasVistas = new Set();
  for (const r of relojes) {
    if (!rutasVistas.has(r.rutaCodigo)) {
      rutasVistas.add(r.rutaCodigo);
      rutasUnicas.push({ codigo: r.rutaCodigo, nombre: r.rutaNombre });
    }
  }

  const relojActualMeta = relojes.find((r) => r.rutaPuntoControlId === Number(state.selectedRpcId)) || relojes[0];
  const sentidoActual = relojActualMeta?.sentido || 'IDA';
  const rutaCodigoActual = relojActualMeta?.rutaCodigo || 'R01';

  const relojesMismaRutaSentido = relojes.filter(
    (r) => r.rutaCodigo === rutaCodigoActual && r.sentido === sentidoActual
  );

  let data;
  try {
    data = await api.estadoControl(state.selectedRpcId);
  } catch (err) {
    if (container.isStale?.()) return;
    container.innerHTML = `<div class="card">No se pudo cargar el punto de control: ${esc(err.message)}</div>`;
    return;
  }

  const colaOffline = await listarColaOffline();
  if (container.isStale?.()) return;
  const colaDeEsteReloj = colaOffline.filter((c) => Number(c.rutaPuntoControlId) === Number(state.selectedRpcId));

  const {
    reloj,
    configuracionVigente,
    planilla,
    ultimoPaso,
    pasos,
    esperados,
    proximaSalidaSugeridaMs,
    vehiculosEmpresa,
    novedades,
    resumen,
  } = data;

  const objetivoSeg = configuracionVigente.objetivoSeg;
  const infSeg = Math.round(objetivoSeg * configuracionVigente.umbralInferior);
  const supSeg = Math.round(objetivoSeg * configuracionVigente.umbralSuperior);
  const ahoraServidor = () => Date.now() + (state.serverOffsetMs || 0);
  const puedeDespachar = ['DESPACHADOR', 'ADMIN_EMPRESA', 'COORDINADOR_AMC'].includes(
    state.usuario?.rol
  );

  function calcularEstadoEnVivo(ahoraMs) {
    if (!ultimoPaso) {
      return { seg: null, estado: 'SIN_REFERENCIA', pct: 0 };
    }
    const seg = Math.max(0, Math.round((ahoraMs - ultimoPaso.horaEventoMs) / 1000));
    let estado = 'BIEN';
    if (seg < infSeg) estado = 'MUY_JUNTO';
    else if (seg > supSeg) estado = 'HUECO';
    // Posición de aguja: 0..2*objetivoSeg mapeado a 0..100%
    const pct = Math.min(98, Math.max(2, (seg / (objetivoSeg * 2)) * 100));
    return { seg, estado, pct };
  }

  const inicialVivo = calcularEstadoEnVivo(ahoraServidor());

  container.innerHTML = `
    <!-- Selector de Ruta / Sentido / Reloj -->
    <section class="card selector-bar">
      <div>
        <label class="field-label" for="sel-ruta">Ruta</label>
        <select id="sel-ruta" class="select">
          ${rutasUnicas
            .map(
              (r) =>
                `<option value="${esc(r.codigo)}" ${r.codigo === rutaCodigoActual ? 'selected' : ''}>${esc(r.codigo)} · ${esc(r.nombre)}</option>`
            )
            .join('')}
        </select>
      </div>

      <div>
        <label class="field-label" for="sel-sentido">Sentido</label>
        <select id="sel-sentido" class="select">
          <option value="IDA" ${sentidoActual === 'IDA' ? 'selected' : ''}>IDA →</option>
          <option value="VUELTA" ${sentidoActual === 'VUELTA' ? 'selected' : ''}>← VUELTA</option>
        </select>
      </div>

      <div>
        <label class="field-label" for="sel-reloj">Punto de Control (Reloj)</label>
        <select id="sel-reloj" class="select">
          ${relojesMismaRutaSentido
            .map(
              (r) =>
                `<option value="${r.rutaPuntoControlId}" ${r.rutaPuntoControlId === Number(state.selectedRpcId) ? 'selected' : ''}>#${r.orden} ${esc(r.puntoNombre)} (${r.distanciaOrigenKm} km · ${r.tipo})</option>`
            )
            .join('')}
        </select>
      </div>

      <div>
        <button id="btn-novedad-rapida" type="button" class="btn btn-outline">
          + Novedad
        </button>
      </div>
    </section>

    <div class="grid-planillero">
      <!-- Columna izquierda: Semáforo + Registro 1 toque -->
      <div style="display:flex; flex-direction:column; gap:16px;">
        <section id="card-semaforo" class="card semaforo-card estado-${inicialVivo.estado}">
          <div class="semaforo-top">
            <div>
              <div class="card-sub">${esc(reloj.empresaNombre)} · Franja <strong>${esc(configuracionVigente.nombreFranja)}</strong></div>
              <h2 style="margin:4px 0 0; font-size:1.12rem;">${esc(reloj.puntoNombre)}</h2>
              <div class="card-sub">${esc(reloj.origenNombre)} → ${esc(reloj.destinoNombre)}</div>
            </div>
            <span id="badge-semaforo" class="estado-pill pill-${inicialVivo.estado}">
              ${etiquetaEstado(inicialVivo.estado)}
            </span>
          </div>

          <div style="display:flex; align-items:baseline; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-top:10px;">
            <div>
              <div class="card-sub">Tiempo desde la última buseta</div>
              <div id="timer-transcurrido" class="semaforo-timer tabular">${formatoDuracion(inicialVivo.seg)}</div>
            </div>
            <div style="text-align:right;">
              <div class="card-sub">Intervalo objetivo (H)</div>
              <div class="tabular" style="font-size:1.55rem; font-weight:900;">${formatoDuracion(objetivoSeg)}</div>
              <div class="card-sub">Rango verde: ${formatoDuracion(infSeg)} a ${formatoDuracion(supSeg)}</div>
            </div>
          </div>

          <div class="umbral-track" title="Zona roja: &lt; 0.5×H | Zona verde: 0.5–1.5×H | Zona ámbar: &gt; 1.5×H">
            <div class="umbral-zona-junto"></div>
            <div class="umbral-zona-bien"></div>
            <div class="umbral-zona-hueco"></div>
            <div id="aguja-semaforo" class="umbral-aguja" style="left:${inicialVivo.pct}%;"></div>
          </div>
          <div class="umbral-labels tabular">
            <span>0:00</span>
            <span>Muy junto (&lt;${formatoDuracion(infSeg)})</span>
            <span>Ideal (${formatoDuracion(objetivoSeg)})</span>
            <span>Hueco (&gt;${formatoDuracion(supSeg)})</span>
          </div>

          ${
            ultimoPaso
              ? `<div class="card-sub" style="margin-top:10px;">Última registrada: <strong>#${esc(ultimoPaso.numeroInterno)}</strong> (${esc(ultimoPaso.placa)}) a las <span class="tabular">${formatoHoraBogota(ultimoPaso.horaEventoMs)}</span></div>`
              : `<div class="card-sub" style="margin-top:10px;">Aún no hay pasos válidos registrados en este reloj.</div>`
          }
        </section>

        <!-- Registro rápido en 1 toque -->
        <section class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Registro de paso en 1 toque</h3>
              <div class="card-sub">Escribe interno o placa, o toca un vehículo esperado / rápido</div>
            </div>
            <span class="badge-amc">${reloj.tipo} · km ${reloj.distanciaOrigenKm}</span>
          </div>

          <form id="form-registro-rapido" style="display:flex; gap:8px; margin-bottom:12px;">
            <input
              id="input-bus-rapido"
              class="input tabular"
              type="text"
              placeholder="Ej: 100 o WXY-200 (Enter registra ya)"
              list="lista-vehiculos-empresa"
              autocomplete="off"
            />
            <datalist id="lista-vehiculos-empresa">
              ${vehiculosEmpresa.map((v) => `<option value="${esc(v.numeroInterno)}">${esc(v.placa)}</option>`).join('')}
            </datalist>
            <button type="submit" class="btn btn-primary" style="white-space:nowrap;">Registrar</button>
          </form>

          <!-- Busetas esperadas (con ETA) -->
          <div style="margin-bottom:14px;">
            <div class="field-label">Busetas esperadas en camino (${esperados.length})</div>
            ${
              esperados.length > 0
                ? `<div class="expected-list">
                    ${esperados
                      .map((e) => {
                        const faltan = e.faltanSeg ?? 0;
                        const textoEta = e.etaMs ? formatoHoraCorta(e.etaMs) : '--:--';
                        const badgeTiempo =
                          faltan >= 0
                            ? `en ${Math.ceil(faltan / 60)} min`
                            : `hace ${Math.abs(Math.floor(faltan / 60))} min`;
                        return `
                          <div class="expected-item">
                            <div class="bus-badge">
                              <span class="bus-num tabular">#${esc(e.numeroInterno)}</span>
                              <div>
                                <div style="font-weight:800;">${esc(e.placa)}</div>
                                <div class="card-sub tabular">ETA ${textoEta} (${badgeTiempo})</div>
                              </div>
                            </div>
                            <button
                              type="button"
                              class="btn btn-primary btn-registrar-directo"
                              data-vehiculo-id="${e.vehiculoId}"
                              data-viaje-id="${e.viajeId}"
                            >
                              Pasó ✓
                            </button>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>`
                : `<div class="card-sub" style="padding:10px; background:var(--surface-alt); border-radius:10px;">No hay viajes en camino sin paso en este reloj. Usa los chips de abajo o despacha un viaje.</div>`
            }
          </div>

          <!-- Chips de flota rápida -->
          <div>
            <div class="field-label">Flota de la empresa (1 toque)</div>
            <div class="quick-chips">
              ${vehiculosEmpresa
                .slice(0, 8)
                .map(
                  (v) => `
                  <button type="button" class="bus-chip btn-registrar-directo" data-vehiculo-id="${v.id}">
                    <span class="tabular">#${esc(v.numeroInterno)}</span>
                    <small class="tabular">${esc(v.placa)}</small>
                  </button>`
                )
                .join('')}
            </div>
          </div>
        </section>

        <!-- Despacho rápido -->
        <section class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Despacho de salidas (${esc(reloj.sentido)})</h3>
              <div class="card-sub">Próxima salida sugerida: <strong class="tabular">${formatoHoraBogota(proximaSalidaSugeridaMs)}</strong></div>
            </div>
            <button id="btn-despachar-viaje" type="button" class="btn btn-outline btn-sm" ${puedeDespachar ? '' : 'disabled title="Solo despachadores y administradores pueden despachar"'}>+ Despachar vehículo</button>
          </div>
        </section>
      </div>

      <!-- Columna derecha: Planilla digital + Pendientes Offline + Novedades -->
      <div style="display:flex; flex-direction:column; gap:16px;">
        ${
          colaDeEsteReloj.length > 0
            ? `<section class="card" style="border-color:var(--hueco-border); background:var(--hueco-bg);">
                <div class="card-header" style="margin-bottom:8px;">
                  <h3 class="card-title">Cola sin conexión en este reloj (${colaDeEsteReloj.length})</h3>
                  <button id="btn-sync-panel" type="button" class="btn btn-primary btn-sm">Sincronizar</button>
                </div>
                <div class="pasos-list" style="max-height:160px;">
                  ${colaDeEsteReloj
                    .map((c) => {
                      const v = vehiculosEmpresa.find((x) => x.id === Number(c.vehiculoId));
                      return `<div class="paso-row">
                        <span class="bus-num tabular">#${esc(v?.numeroInterno || c.vehiculoId)}</span>
                        <div><strong>Pendiente local</strong><div class="card-sub tabular">${formatoHoraBogota(c.horaEventoMs)}</div></div>
                        <span class="estado-pill pill-SIN_REFERENCIA">OFFLINE</span>
                      </div>`;
                    })
                    .join('')}
                </div>
              </section>`
            : ''
        }

        <section class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Planilla digital · ${planilla ? esc(planilla.fecha_jornada) : 'Hoy'}</h3>
              <div class="card-sub">
                ${resumen.totalValidos} válidos ·
                <span style="color:var(--bien); font-weight:700;">${resumen.bien} bien</span> ·
                <span style="color:var(--junto); font-weight:700;">${resumen.muyJunto} juntas</span> ·
                <span style="color:var(--hueco); font-weight:700;">${resumen.hueco} huecos</span>
                ${resumen.intervaloPromedioSeg ? ` · Prom: <strong class="tabular">${formatoDuracion(resumen.intervaloPromedioSeg)}</strong>` : ''}
              </div>
            </div>
            ${
              planilla && planilla.estado === 'ABIERTA'
                ? `<button id="btn-cerrar-planilla" type="button" class="btn btn-outline btn-sm">Cerrar turno</button>`
                : `<span class="badge-amc">CERRADA</span>`
            }
          </div>

          <div class="pasos-list">
            ${
              pasos.length > 0
                ? pasos
                    .map((p) => {
                      const claseEstado = p.estadoRegistro === 'ANULADO' ? 'ANULADO' : p.estadoIntervalo;
                      const textoEstado =
                        p.estadoRegistro === 'ANULADO' ? 'Anulado' : etiquetaEstado(p.estadoIntervalo);
                      return `
                        <div class="paso-row ${p.estadoRegistro === 'ANULADO' ? 'anulado' : ''}">
                          <span class="bus-num tabular">#${esc(p.numeroInterno)}</span>
                          <div>
                            <div style="font-weight:800;" class="tabular">
                              ${formatoHoraBogota(p.horaEventoMs)}
                              <span class="card-sub" style="font-weight:600;"> · ${esc(p.placa)}</span>
                            </div>
                            <div class="card-sub">
                              Intervalo: <strong class="tabular">${formatoDuracion(p.intervaloSeg)}</strong>
                              / Obj <span class="tabular">${formatoDuracion(p.objetivoSegAplicado)}</span>
                              · ${esc(p.origenRegistro)}
                              ${p.motivoCambio ? ` · <em>${esc(p.motivoCambio)}</em>` : ''}
                            </div>
                          </div>
                          <span class="estado-pill pill-${claseEstado}">${textoEstado}</span>
                          ${
                            p.estadoRegistro === 'VALIDO'
                              ? `<div style="display:flex; gap:5px;">
                                  <button type="button" class="btn btn-outline btn-sm btn-corregir-paso" data-paso-id="${p.id}" data-version="${p.version}" data-hora="${p.horaEventoMs}" title="Corregir hora">✎</button>
                                  <button type="button" class="btn btn-danger-soft btn-sm btn-anular-paso" data-paso-id="${p.id}" title="Anular registro">✕</button>
                                </div>`
                              : ''
                          }
                        </div>
                      `;
                    })
                    .join('')
                : `<div class="card-sub">Sin pasos registrados hoy en este punto.</div>`
            }
          </div>
        </section>

        <!-- Novedades del sentido -->
        <section class="card">
          <div class="card-header" style="margin-bottom:8px;">
            <h3 class="card-title">Novedades de la ruta</h3>
            <span class="card-sub">${novedades.length} recientes</span>
          </div>
          ${
            novedades.length > 0
              ? novedades
                  .slice(0, 4)
                  .map(
                    (n) => `
                  <div style="padding:8px 0; border-bottom:1px solid var(--border);">
                    <div style="display:flex; justify-content:space-between; font-size:0.84rem;">
                      <strong>${esc(n.tipo)}</strong>
                      <span class="card-sub tabular">${formatoHoraCorta(n.creado_en_ms)}</span>
                    </div>
                    <div class="card-sub">${esc(n.descripcion)}</div>
                  </div>`
                  )
                  .join('')
              : `<div class="card-sub">Sin novedades reportadas en este sentido.</div>`
          }
        </section>
      </div>
    </div>
  `;

  // Cronómetro en vivo cada segundo
  timerSemaforo = setInterval(() => {
    const tEl = document.getElementById('timer-transcurrido');
    const cEl = document.getElementById('card-semaforo');
    const bEl = document.getElementById('badge-semaforo');
    const aEl = document.getElementById('aguja-semaforo');
    if (!tEl || !cEl || !bEl || !aEl) {
      clearInterval(timerSemaforo);
      return;
    }
    const vivo = calcularEstadoEnVivo(ahoraServidor());
    tEl.textContent = formatoDuracion(vivo.seg);
    cEl.className = `card semaforo-card estado-${vivo.estado}`;
    bEl.className = `estado-pill pill-${vivo.estado}`;
    bEl.textContent = etiquetaEstado(vivo.estado);
    aEl.style.left = `${vivo.pct}%`;
  }, 1000);

  // Cambio de Ruta / Sentido / Reloj
  document.getElementById('sel-ruta').onchange = (e) => {
    const cod = e.target.value;
    const match = relojes.find((r) => r.rutaCodigo === cod && r.sentido === sentidoActual && r.tipo === 'RELOJ')
      || relojes.find((r) => r.rutaCodigo === cod);
    if (match) {
      state.selectedRpcId = match.rutaPuntoControlId;
      recargarGlobal();
    }
  };

  document.getElementById('sel-sentido').onchange = (e) => {
    const sent = e.target.value;
    const match = relojes.find((r) => r.rutaCodigo === rutaCodigoActual && r.sentido === sent && r.tipo === 'RELOJ')
      || relojes.find((r) => r.rutaCodigo === rutaCodigoActual && r.sentido === sent);
    if (match) {
      state.selectedRpcId = match.rutaPuntoControlId;
      recargarGlobal();
    }
  };

  document.getElementById('sel-reloj').onchange = (e) => {
    state.selectedRpcId = Number(e.target.value);
    recargarGlobal();
  };

  // Registrar paso (botones 1 toque)
  async function ejecutarRegistro(vehiculoId, viajeId = null) {
    try {
      const r = await api.registrarPaso({
        rutaPuntoControlId: reloj.rutaPuntoControlId,
        vehiculoId: Number(vehiculoId),
        viajeId: viajeId ? Number(viajeId) : null,
      });
      if (r.offline) {
        mostrarToast('Sin señal: paso guardado en cola local para sincronizar', 'warn');
      } else {
        const est = r.data?.paso?.estado_intervalo;
        mostrarToast(`Paso registrado (${etiquetaEstado(est)})`, est === 'MUY_JUNTO' ? 'err' : est === 'HUECO' ? 'warn' : 'ok');
      }
      await recargarGlobal();
    } catch (err) {
      mostrarToast(err.message, 'err');
    }
  }

  container.querySelectorAll('.btn-registrar-directo').forEach((btn) => {
    btn.onclick = () => ejecutarRegistro(btn.dataset.vehiculoId, btn.dataset.viajeId || null);
  });

  // Formulario de entrada rápida por placa o número interno
  document.getElementById('form-registro-rapido').onsubmit = (e) => {
    e.preventDefault();
    const q = document.getElementById('input-bus-rapido').value.trim().toLowerCase();
    if (!q) return;
    const encontrado = vehiculosEmpresa.find(
      (v) => v.numeroInterno.toLowerCase() === q || v.placa.toLowerCase() === q || v.placa.toLowerCase().includes(q)
    );
    if (!encontrado) {
      mostrarToast(`No se encontró vehículo "${q}" en esta empresa`, 'warn');
      return;
    }
    const exp = esperados.find((x) => x.vehiculoId === encontrado.id);
    ejecutarRegistro(encontrado.id, exp?.viajeId || null);
  };

  // Corregir hora en 1 toque
  container.querySelectorAll('.btn-corregir-paso').forEach((btn) => {
    btn.onclick = () => {
      const pasoId = Number(btn.dataset.pasoId);
      const version = Number(btn.dataset.version);
      const horaActualMs = Number(btn.dataset.hora);
      const horaLocal = formatoHoraBogota(horaActualMs).slice(0, 5);

      abrirModal(
        `
        <h3 style="margin-top:0;">Corregir registro de paso</h3>
        <p class="card-sub">Al cambiar la hora se recalcularán automáticamente los intervalos posteriores.</p>
        <form id="form-corregir" style="display:flex; flex-direction:column; gap:12px;">
          <div>
            <label class="field-label">Nueva hora (Bogotá HH:MM)</label>
            <input id="corr-hora" class="input tabular" type="time" value="${horaLocal}" required />
          </div>
          <div>
            <label class="field-label">Motivo obligatorio</label>
            <input id="corr-motivo" class="input" type="text" placeholder="Ej: Error de digitación al paso" required minlength="3" />
          </div>
          <div style="display:flex; justify-content:flex-end; gap:8px;">
            <button type="button" id="corr-cancel" class="btn btn-outline">Cancelar</button>
            <button type="submit" class="btn btn-primary">Guardar corrección</button>
          </div>
        </form>
        `,
        (card, cerrar) => {
          card.querySelector('#corr-cancel').onclick = cerrar;
          card.querySelector('#form-corregir').onsubmit = async (ev) => {
            ev.preventDefault();
            const hhmm = card.querySelector('#corr-hora').value;
            const motivo = card.querySelector('#corr-motivo').value.trim();
            const [hh, mm] = hhmm.split(':').map(Number);
            // Ajustar manteniendo la fecha local de la hora anterior
            const dLocal = new Date(horaActualMs - 5 * 3600 * 1000);
            dLocal.setUTCHours(hh, mm, 0, 0);
            const nuevaHoraMs = dLocal.getTime() + 5 * 3600 * 1000;
            try {
              await api.corregirPaso(pasoId, { horaEventoMs: nuevaHoraMs, motivo, version });
              cerrar();
              mostrarToast('Registro corregido e intervalos recalculados');
              await recargarGlobal();
            } catch (err) {
              mostrarToast(err.message, 'err');
            }
          };
        }
      );
    };
  });

  // Anular paso
  container.querySelectorAll('.btn-anular-paso').forEach((btn) => {
    btn.onclick = () => {
      const pasoId = Number(btn.dataset.pasoId);
      abrirModal(
        `
        <h3 style="margin-top:0;">Anular registro</h3>
        <p class="card-sub">El paso quedará marcado como ANULADO en la bitácora y el intervalo del siguiente vehículo se recalculará.</p>
        <form id="form-anular" style="display:flex; flex-direction:column; gap:12px;">
          <div>
            <label class="field-label">Motivo de anulación</label>
            <input id="anu-motivo" class="input" type="text" value="Toque accidental / vehículo equivocado" required />
          </div>
          <div style="display:flex; justify-content:flex-end; gap:8px;">
            <button type="button" id="anu-cancel" class="btn btn-outline">Cancelar</button>
            <button type="submit" class="btn btn-danger-soft">Confirmar anulación</button>
          </div>
        </form>
        `,
        (card, cerrar) => {
          card.querySelector('#anu-cancel').onclick = cerrar;
          card.querySelector('#form-anular').onsubmit = async (ev) => {
            ev.preventDefault();
            try {
              await api.anularPaso(pasoId, {
                motivo: card.querySelector('#anu-motivo').value.trim(),
              });
              cerrar();
              mostrarToast('Paso anulado y secuencia recalculada', 'warn');
              await recargarGlobal();
            } catch (err) {
              mostrarToast(err.message, 'err');
            }
          };
        }
      );
    };
  });

  // Despachar viaje
  document.getElementById('btn-despachar-viaje').onclick = () => {
    abrirModal(
      `
      <h3 style="margin-top:0;">Despachar viaje (${esc(reloj.rutaCodigo)} · ${esc(reloj.sentido)})</h3>
      <p class="card-sub">Próxima salida sugerida: <strong class="tabular">${formatoHoraBogota(proximaSalidaSugeridaMs)}</strong></p>
      <form id="form-despachar" style="display:flex; flex-direction:column; gap:12px;">
        <div>
          <label class="field-label">Vehículo</label>
          <select id="desp-veh" class="select">
            ${vehiculosEmpresa.map((v) => `<option value="${v.id}">#${esc(v.numeroInterno)} · ${esc(v.placa)}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" id="desp-cancel" class="btn btn-outline">Cancelar</button>
          <button type="submit" class="btn btn-primary">Iniciar viaje</button>
        </div>
      </form>
      `,
      (card, cerrar) => {
        card.querySelector('#desp-cancel').onclick = cerrar;
        card.querySelector('#form-despachar').onsubmit = async (ev) => {
          ev.preventDefault();
          try {
            await api.despacharViaje({
              rutaSentidoId: reloj.rutaSentidoId,
              vehiculoId: Number(card.querySelector('#desp-veh').value),
            });
            cerrar();
            mostrarToast('Viaje despachado y ETA calculada');
            await recargarGlobal();
          } catch (err) {
            mostrarToast(err.message, 'err');
          }
        };
      }
    );
  };

  // Reportar novedad
  document.getElementById('btn-novedad-rapida').onclick = () => {
    abrirModal(
      `
      <h3 style="margin-top:0;">Reportar novedad operativa</h3>
      <form id="form-novedad" style="display:flex; flex-direction:column; gap:12px;">
        <div>
          <label class="field-label">Tipo de novedad</label>
          <select id="nov-tipo" class="select">
            <option value="TRANCÓN">Trancón / Congestión</option>
            <option value="VARADA">Vehículo varado</option>
            <option value="DESVÍO">Desvío por obra o cierre</option>
            <option value="LLUVIA">Lluvia fuerte</option>
            <option value="OTRA">Otra novedad</option>
          </select>
        </div>
        <div>
          <label class="field-label">Descripción breve</label>
          <textarea id="nov-desc" class="input" rows="3" placeholder="Ej: Obra en Av. Libertadores retrasa 6 minutos" required></textarea>
        </div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" id="nov-cancel" class="btn btn-outline">Cancelar</button>
          <button type="submit" class="btn btn-primary">Guardar novedad</button>
        </div>
      </form>
      `,
      (card, cerrar) => {
        card.querySelector('#nov-cancel').onclick = cerrar;
        card.querySelector('#form-novedad').onsubmit = async (ev) => {
          ev.preventDefault();
          try {
            await api.crearNovedad({
              rutaSentidoId: reloj.rutaSentidoId,
              puntoControlId: reloj.puntoControlId,
              tipo: card.querySelector('#nov-tipo').value,
              descripcion: card.querySelector('#nov-desc').value.trim(),
            });
            cerrar();
            mostrarToast('Novedad registrada');
            await recargarGlobal();
          } catch (err) {
            mostrarToast(err.message, 'err');
          }
        };
      }
    );
  };

  // Cerrar planilla (validando pendientes locales)
  const btnCerrar = document.getElementById('btn-cerrar-planilla');
  if (btnCerrar && planilla) {
    btnCerrar.onclick = async () => {
      const pendientes = await listarColaOffline();
      if (pendientes.length > 0) {
        mostrarToast(`Hay ${pendientes.length} registros offline sin sincronizar. Sincroniza antes de cerrar.`, 'err');
        return;
      }
      try {
        await api.cerrarPlanilla({ planillaId: planilla.id, pendientesLocales: 0 });
        mostrarToast('Planilla cerrada correctamente');
        await recargarGlobal();
      } catch (err) {
        mostrarToast(err.message, 'err');
      }
    };
  }

  const btnSyncPanel = document.getElementById('btn-sync-panel');
  if (btnSyncPanel) {
    btnSyncPanel.onclick = async () => {
      try {
        const r = await api.sincronizarPendientes();
        mostrarToast(`Sincronizados ${r.procesadas} registros pendientes`);
        await recargarGlobal();
      } catch (err) {
        mostrarToast(err.message, 'warn');
      }
    };
  }
}
