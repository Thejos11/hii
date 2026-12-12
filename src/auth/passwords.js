import crypto from 'node:crypto';

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;

/**
 * Genera un hash scrypt con sal aleatoria en formato:
 * scrypt$N$r$p$salHex$hashHex
 */
export function hashPassword(password) {
  const texto = String(password ?? '');
  if (texto.length < 8) {
    throw new Error('La contraseña debe tener al menos 8 caracteres');
  }
  const sal = crypto.randomBytes(16);
  const hash = crypto.scryptSync(texto, sal, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${sal.toString('hex')}$${hash.toString('hex')}`;
}

/**
 * Verifica una contraseña contra un hash almacenado sin filtrar tiempos.
 */
export function verificarPassword(password, almacenado) {
  try {
    if (typeof almacenado !== 'string') return false;
    const partes = almacenado.split('$');
    if (partes.length !== 6 || partes[0] !== 'scrypt') return false;
    const n = Number(partes[1]);
    const r = Number(partes[2]);
    const p = Number(partes[3]);
    const sal = Buffer.from(partes[4], 'hex');
    const esperado = Buffer.from(partes[5], 'hex');
    if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
    const calculado = crypto.scryptSync(String(password ?? ''), sal, esperado.length, { N: n, r, p });
    return calculado.length === esperado.length && crypto.timingSafeEqual(calculado, esperado);
  } catch {
    return false;
  }
}
