import crypto from 'node:crypto';

export const DURACION_SESION_MS = 12 * 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Crea una sesión opaca. Solo se guarda el SHA-256 del token en la base.
 * @returns {{token: string, expiraEnMs: number}}
 */
export function crearSesion(db, usuarioId, duracionMs = DURACION_SESION_MS) {
  const token = crypto.randomBytes(32).toString('base64url');
  const ahora = Date.now();
  const expiraEnMs = ahora + duracionMs;
  db.prepare(
    `INSERT INTO sesion (token_hash, usuario_id, creada_en_ms, expira_en_ms, revocada)
     VALUES (?, ?, ?, ?, 0)`
  ).run(hashToken(token), usuarioId, ahora, expiraEnMs);
  return { token, expiraEnMs };
}

/**
 * Resuelve el usuario de una sesión vigente o null.
 */
export function resolverSesion(db, token) {
  if (!token || typeof token !== 'string') return null;
  const fila = db
    .prepare(
      `SELECT s.id AS sesionId, s.expira_en_ms AS expiraEnMs,
              u.id AS usuarioId, u.username, u.nombre_completo AS nombreCompleto,
              u.rol, u.empresa_id AS empresaId, u.activo
       FROM sesion s
       JOIN usuario u ON u.id = s.usuario_id
       WHERE s.token_hash = ? AND s.revocada = 0 AND s.expira_en_ms > ? AND u.activo = 1
       LIMIT 1`
    )
    .get(hashToken(token), Date.now());
  return fila || null;
}

export function revocarSesion(db, token) {
  if (!token) return;
  db.prepare('UPDATE sesion SET revocada = 1 WHERE token_hash = ?').run(hashToken(token));
}

/**
 * Elimina sesiones vencidas hace más de una semana para no crecer sin límite.
 */
export function limpiarSesiones(db) {
  db.prepare('DELETE FROM sesion WHERE expira_en_ms < ?').run(Date.now() - 7 * 24 * 60 * 60 * 1000);
}
