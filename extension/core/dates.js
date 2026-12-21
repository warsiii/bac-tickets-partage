// Dates sans bibliothèque : tout se calcule dans le fuseau du bac (Europe/Paris par défaut).

/** @typedef {string} IsoDate « 2026-12-11 » */

const formats = new Map();

function localParts(when, timeZone) {
  let f = formats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formats.set(timeZone, f);
  }
  const parts = f.formatToParts(when);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

/** @returns {IsoDate} */
export function addDays(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Lundi = 1 … dimanche = 7. */
export function isoWeekday(date) {
  return ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
}

export const localTime = (iso, timeZone) => localParts(new Date(iso), timeZone).time;
export const localDate = (iso, timeZone) => localParts(new Date(iso), timeZone).date;

/** Date logique : avant l'heure de coupure, on est encore la veille. */
export function logicalDate(now, timeZone = 'Europe/Paris', cutoff = '05:00') {
  const { date, time } = localParts(now, timeZone);
  return time < cutoff.slice(0, 5) ? addDays(date, -1) : date;
}

/** Instant UTC d'une date et d'une heure locales du fuseau donné. */
export function zonedToIso(date, time, timeZone) {
  const guess = new Date(`${date}T${time.slice(0, 5)}:00Z`);
  const shown = localParts(guess, timeZone);
  const offsetMs = new Date(`${shown.date}T${shown.time}:00Z`).getTime() - guess.getTime();
  return new Date(guess.getTime() - offsetMs).toISOString();
}

const DAYS = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'];
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

/** « ven. 11 déc. » */
export function formatDayShort(date) {
  const [, m, d] = date.split('-').map(Number);
  return `${DAYS[isoWeekday(date) - 1]} ${d} ${MONTHS[m - 1]}`;
}

/** « 07:30 » devient « 7h30 », « 16:00 » devient « 16h ». */
export function formatHour(time) {
  const [h, m] = time.split(':');
  return `${Number(h)}h${m === '00' ? '' : m}`;
}

/** 45 devient « 45 min », 210 devient « 3h30 ». */
export function formatDuration(total) {
  const t = Math.round(total);
  const h = Math.floor(t / 60);
  const m = t % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}`;
}
