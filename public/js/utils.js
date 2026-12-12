export function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatoHoraBogota(ms) {
  if (!ms) return '--:--:--';
  const d = new Date(ms - 5 * 3600 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatoHoraCorta(ms) {
  if (!ms) return '--:--';
  return formatoHoraBogota(ms).slice(0, 5);
}

export function formatoDuracion(seg) {
  if (seg === null || seg === undefined || Number.isNaN(seg)) return '—';
  const abs = Math.abs(Math.round(seg));
  const min = Math.floor(abs / 60);
  const s = abs % 60;
  return `${String(min).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function etiquetaEstado(estado) {
  switch (estado) {
    case 'BIEN':
      return 'En intervalo';
    case 'MUY_JUNTO':
      return 'Busetas juntas';
    case 'HUECO':
      return 'Hueco en servicio';
    default:
      return 'Sin referencia';
  }
}

export function mostrarToast(mensaje, tipo = 'ok') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${tipo}`;
  el.textContent = mensaje;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

let modalAnterior = null;

export function abrirModal(html, onMount) {
  const backdrop = document.getElementById('modal-backdrop');
  const card = document.getElementById('modal-card');
  if (!backdrop || !card) return () => {};

  modalAnterior = document.activeElement;
  card.innerHTML = html;
  backdrop.classList.remove('hidden');

  const enfocables = () =>
    Array.from(
      card.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((el) => el.offsetParent !== null);

  const cerrar = () => {
    backdrop.classList.add('hidden');
    backdrop.onkeydown = null;
    card.innerHTML = '';
    if (modalAnterior && typeof modalAnterior.focus === 'function') {
      try {
        modalAnterior.focus();
      } catch {
        // el elemento original ya no existe
      }
    }
    modalAnterior = null;
  };

  backdrop.onclick = (e) => {
    if (e.target === backdrop) cerrar();
  };
  backdrop.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cerrar();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = enfocables();
    if (items.length === 0) return;
    const primero = items[0];
    const ultimo = items[items.length - 1];
    if (e.shiftKey && document.activeElement === primero) {
      e.preventDefault();
      ultimo.focus();
    } else if (!e.shiftKey && document.activeElement === ultimo) {
      e.preventDefault();
      primero.focus();
    }
  };

  if (onMount) onMount(card, cerrar);
  enfocables()[0]?.focus();
  return cerrar;
}

export function descargarArchivo(nombre, contenido, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([contenido], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
