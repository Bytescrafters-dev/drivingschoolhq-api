import { normalizeSriLankanPhone } from './sri-lanka.js';

/** Stored contact phone form: E.164 (+ country code and number). */
export const E164_PHONE_PATTERN = /^\+[1-9]\d{7,14}$/;

/**
 * Normalises a contact phone of a person who may be foreign: Sri Lankan forms
 * become +94XXXXXXXXX; other numbers must be international (+… or 00…).
 * Returns null when invalid (including malformed +94 numbers).
 */
export function normalizeContactPhone(raw: string): string | null {
  const local = normalizeSriLankanPhone(raw);
  if (local) return local;
  let compact = raw.replace(/[\s\-().]/g, '');
  if (compact.startsWith('00')) compact = `+${compact.slice(2)}`;
  if (compact.startsWith('+94')) return null;
  return E164_PHONE_PATTERN.test(compact) ? compact : null;
}
