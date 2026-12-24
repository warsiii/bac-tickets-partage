// Le cœur du bac : lecture des listes collées, ordre de la file, débriefs, rythme, passation, barre d'activité.
// Aucune dépendance au navigateur ni au serveur : testé avec `node --test`.
import { addDays, isoWeekday, localDate, localTime, logicalDate, zonedToIso } from './dates.js';

/**
 * @typedef {'moi'|'client'|'obl'|'tiers'|'collegue'|'cloture'} WaitingOn
 * @typedef {{ id: string, bac_id: string, number: string, label: string|null, waiting_on: WaitingOn,
 *   status: 'open'|'closed'|'handed', next_action: string|null, next_touch_at: string|null,
 *   last_touch_at: string|null, created_at: string, opened_at?: string|null, tool_updated_at?: string|null,
 *   seen_at?: string|null, missing_since?: string|null, left_at?: string|null, urgent?: boolean|number, notes?: string|null }} Ticket
 * @typedef {{ id: string, ticket_id: string, session_id: string|null, at: string, done: string|null,
 *   remaining: string|null, waiting_on: WaitingOn|'closed', next_touch_at: string|null, minutes: number }} Log
 */

/** Qui doit agir sur le ticket ; « cloture » : il ne reste qu'à le clôturer. */
export const WAITING_LABELS = {
  moi: 'Moi',
  client: 'Client',
  obl: 'OBL',
  tiers: 'Opérateur / tiers',
  collegue: 'Collègue / N2',
  cloture: 'À clôturer',
};

export const NOTES_MAX = 4000;

// --- Lire une liste collée ---

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const UNITS = [
  [/^(seconds?|secs?|secondes?)$/, 1000],
  [/^(minutes?|mins?)$/, MINUTE],
  [/^(hours?|hrs?|heures?)$/, 60 * MINUTE],
  [/^(days?|jours?)$/, DAY],
  [/^(weeks?|semaines?)$/, 7 * DAY],
  [/^(months?|mois)$/, 30 * DAY],
  [/^(years?|ans?)$/, 365 * DAY],
];
const AGO = /^(\d+|an?|one|un|une)\s*([a-zé]+)\s+ago$/i;
const IL_Y_A = /^il y a\s+(\d+|un|une)\s*([a-zé]+)$/i;

/**
 * « 10 minutes ago », « il y a 2 jours » : l'outil arrondit. On rend l'instant affiché et le plus tôt possible ;
 * comparé à ta dernière mise à jour, le plus tôt évite les fausses alertes.
 */
export function parseAgo(text, now) {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (/^(just now|a few seconds ago|now|à l'instant)$/i.test(clean)) {
    return { at: now.toISOString(), earliest: new Date(now.getTime() - MINUTE).toISOString() };
  }
  const m = AGO.exec(clean) ?? IL_Y_A.exec(clean);
  if (!m) return null;
  const unit = UNITS.find(([re]) => re.test(m[2].toLowerCase()))?.[1];
  if (!unit) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : 1;
  return {
    at: new Date(now.getTime() - n * unit).toISOString(),
    earliest: new Date(now.getTime() - (n + 1) * unit).toISOString(),
  };
}

/** Le délai de grâce : une mise à jour dans l'outil juste après ton débrief, c'est sans doute toi. */
const GRACE_MS = 15 * MINUTE;

function movedSinceMine(t, toolUpdatedAt) {
  const mine = Math.max(t.last_touch_at ? Date.parse(t.last_touch_at) : 0, t.seen_at ? Date.parse(t.seen_at) : 0);
  return Date.parse(toolUpdatedAt) > mine + GRACE_MS;
}

/** Du mouvement dans l'outil qui n'est pas de toi, depuis ton dernier débrief ou ton dernier « Vu ». */
export function hasMovement(t) {
  if (t.status !== 'open' || !t.next_touch_at || !t.tool_updated_at || t.missing_since) return false;
  return movedSinceMine(t, t.tool_updated_at);
}

const NUMBER_RE = /^#?([A-Za-z]{0,8}[-_]?\d{3,}[A-Za-z0-9-]*)$/;
const unwrap = (token) => token.replace(/^[[(]+/, '').replace(/[\])]+$/, '');
const isNumber = (token) => NUMBER_RE.test(unwrap(token));
const numberOf = (token) => unwrap(token).replace(/^#/, '');

const EXPORT_HEAD = /^\s*\[#(\d{3,}[A-Za-z0-9-]*)\]\s*(.*)$/;
const EXPORT_TYPE = /^\s*Type de demande\s*:\s*(.+?)\s*$/i;
const EXPORT_CREATED = /^\s*Créé\s*:\s*(.+?)\s*$/i;
const EXPORT_UPDATED = /^\s*Mis à jour\s*:\s*(.+?)\s*$/i;
const EXCHANGES = /[\s‎‏]*\([‎‏\s]*\d+[‎‏\s]*\)[\s‎‏]*$/;

/**
 * La liste copiée telle quelle de l'outil de tickets : un bloc par ticket. On ne garde que le numéro, le titre, le
 * type de demande et les dates ; le reste (demandeur, société, codes) est ignoré. null si le texte n'a pas cette forme.
 */
function parseToolExport(text, now) {
  const lines = text.split(/\r?\n/);
  if (!lines.some((l) => EXPORT_HEAD.test(l))) return null;
  const tickets = [];
  let current = null;
  for (const line of lines) {
    const head = EXPORT_HEAD.exec(line);
    if (head) {
      const title = head[2].replace(EXCHANGES, '').replace(/\s+/g, ' ').trim();
      current = tickets.some((t) => t.number === head[1]) ? null : { number: head[1], title, type: null };
      if (current) tickets.push(current);
      continue;
    }
    if (!current) continue;
    const type = EXPORT_TYPE.exec(line);
    if (type && !current.type) current.type = type[1].replace(/\s+/g, ' ');
    const created = EXPORT_CREATED.exec(line);
    if (created && !current.opened) current.opened = parseAgo(created[1], now)?.at;
    const updated = EXPORT_UPDATED.exec(line);
    if (updated && !current.updated) current.updated = parseAgo(updated[1], now)?.earliest;
  }
  return tickets.map(({ number, title, type, opened, updated }) => {
    const suffix = type ? ` · ${type}` : '';
    const room = Math.max(10, 80 - suffix.length);
    const short = title.length > room ? `${title.slice(0, room - 1).trimEnd()}…` : title;
    const label = `${short}${suffix}`.trim().slice(0, 80);
    return {
      number,
      label: label || null,
      ...(opened ? { opened_at: opened } : {}),
      ...(updated ? { tool_updated_at: updated } : {}),
    };
  });
}

/**
 * Les tickets d'une liste collée : un par ligne (« 48213 tunnel lyon », « [#48213] Changement SIM »), ou plusieurs
 * numéros sur une ligne. Une ligne sans numéro est ignorée ; un numéro en double n'est gardé qu'une fois.
 */
export function parseTicketList(text, now = new Date()) {
  const exported = parseToolExport(text, now);
  if (exported) return exported;
  const seen = new Set();
  const out = [];
  const add = (number, label) => {
    if (seen.has(number)) return;
    seen.add(number);
    out.push({ number, label });
  };
  for (const line of text.split(/[\n;]+/)) {
    const tokens = line.split(/[\s,]+/).filter(Boolean);
    if (tokens.length === 0) continue;
    if (tokens.every(isNumber)) {
      for (const t of tokens) add(numberOf(t), null);
      continue;
    }
    const i = tokens.findIndex(isNumber);
    if (i < 0) continue;
    const rest = [...tokens.slice(0, i), ...tokens.slice(i + 1)].join(' ').trim();
    add(numberOf(tokens[i]), rest ? rest.slice(0, 80) : null);
  }
  return out;
}

/**
 * Une liste recollée : un numéro déjà connu n'est jamais recréé. Il prend le nom à jour, les dates de l'outil, et
 * revient ouvert dans le bac en cours s'il était clôturé ailleurs.
 */
export function mergeTicketPaste(existing, bacId, parsed) {
  const rank = (t) => (t.bac_id === bacId ? 2 : t.status === 'open' ? 1 : 0);
  const known = new Map();
  for (const t of existing) {
    const before = known.get(t.number);
    if (!before || rank(t) > rank(before) || (rank(t) === rank(before) && t.created_at > before.created_at)) {
      known.set(t.number, t);
    }
  }
  const fresh = [];
  const updated = [];
  for (const p of parsed) {
    const t = known.get(p.number);
    if (!t) {
      fresh.push(p);
      continue;
    }
    const back = t.status !== 'open' && t.bac_id !== bacId;
    const renamed = !!p.label && p.label !== t.label;
    const opened = !t.opened_at && p.opened_at ? p.opened_at : null;
    const moved =
      p.tool_updated_at && (!t.tool_updated_at || p.tool_updated_at > t.tool_updated_at) ? p.tool_updated_at : null;
    const revived = !back && t.status !== 'open' && !!moved && movedSinceMine(t, moved);
    const found = !!t.missing_since;
    // Parti du bac avec une raison (clôturé, passation), et de nouveau dans la liste : il est revenu.
    const returned = !back && t.status !== 'open' && !!t.left_at;
    if (back || renamed || opened || moved || found || returned) {
      updated.push({
        ...t,
        ...(found ? { missing_since: null } : {}),
        ...(renamed ? { label: p.label } : {}),
        ...(back ? { bac_id: bacId, status: 'open' } : {}),
        ...(returned ? { status: 'open', charge_unknown: true } : {}),
        ...(t.left_at ? { left_at: null } : {}),
        ...(revived ? { status: 'open', next_touch_at: t.next_touch_at ?? moved } : {}),
        ...(opened ? { opened_at: opened } : {}),
        ...(moved ? { tool_updated_at: moved } : {}),
      });
    }
  }
  return { fresh, updated };
}

/** Copie du bac complet : les tickets ouverts qui n'y sont plus sont mis à part, une seule fois. */
export function missingFromPaste(existing, bacId, parsed, now) {
  if (parsed.length === 0) return [];
  const present = new Set(parsed.map((p) => p.number));
  return existing
    .filter((t) => t.bac_id === bacId && t.status === 'open' && !t.missing_since && !present.has(t.number))
    .map((t) => ({ ...t, missing_since: now.toISOString() }));
}

/** Le type de demande, en fin de nom (« Wifi · Demande de paramétrage client »). */
export const ticketType = (t) => {
  const i = t.label?.lastIndexOf(' · ') ?? -1;
  return i >= 0 ? t.label.slice(i + 3) : null;
};

// --- La règle des 48 h ouvrées ---

/** Même heure, n jours ouvrés plus tard : le week-end ne compte pas. */
export function addBusinessDays(iso, n, timeZone) {
  let date = localDate(iso, timeZone);
  const time = localTime(iso, timeZone);
  let left = n;
  while (left > 0) {
    date = addDays(date, 1);
    if (isoWeekday(date) <= 5) left -= 1;
  }
  return zonedToIso(date, time, timeZone);
}

export const TOUCH_LABELS = { soon: 'Dans 2 h', tomorrow: 'Demain', '48h': '48 h' };

export function nextTouch(choice, now, timeZone) {
  if (choice === 'soon') return new Date(now.getTime() + 2 * 3_600_000).toISOString();
  return addBusinessDays(now.toISOString(), choice === 'tomorrow' ? 1 : 2, timeZone);
}

// --- La prise en charge sous 5 jours ouvrés ---

/** Un ticket doit être vraiment pris en charge dans les 5 jours ouvrés qui suivent son ouverture. */
export const TAKE_CHARGE_DAYS = 5;
/** À 2 jours ouvrés de l'échéance (ou après), il passe en tête de file. */
export const TAKE_CHARGE_ALERT_DAYS = 2;

/** Les jours ouvrés d'une date à une autre : 0 le jour même, négatif si la date est passée. */
export function businessDaysUntil(from, to) {
  if (from === to) return 0;
  const step = to > from ? 1 : -1;
  let d = from;
  let n = 0;
  while (d !== to) {
    d = addDays(d, step);
    if (isoWeekday(d) <= 5) n += step;
  }
  return n;
}

/** « 26121000412 » est ouvert le 10/12/2026 : le numéro commence par la date (AAMMJJ). null sinon. */
export function numberDate(number, timeZone) {
  const m = /^(\d{2})(\d{2})(\d{2})\d{5}$/.exec(number ?? '');
  if (!m) return null;
  const date = `20${m[1]}-${m[2]}-${m[3]}`;
  const check = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== date) return null;
  return zonedToIso(date, '00:00', timeZone);
}

/** L'échéance des 5 jours ouvrés, depuis l'ouverture. */
export function takeChargeDue(t, timeZone) {
  return addBusinessDays(t.opened_at ?? numberDate(t.number, timeZone) ?? t.created_at, TAKE_CHARGE_DAYS, timeZone);
}

/**
 * Où en est la prise en charge : null si elle est faite (ou le ticket fermé). Sinon l'échéance et les jours ouvrés
 * qui restent. Le premier débrief règle le délai : il n'y a pas de simple « pris en compte ».
 */
export function takeCharge(t, today, timeZone) {
  // charge_unknown : repris d'un collègue, on ne sait pas encore. Il attend d'être trié, pas de délai affiché.
  if (t.taken_at || t.charge_unknown || t.status !== 'open') return null;
  const due = takeChargeDue(t, timeZone);
  return { due, daysLeft: businessDaysUntil(today, localDate(due, timeZone)) };
}

// --- Les tickets qui traînent ---

/** Le silence compte avant l'âge : 60 jours d'ancienneté pèsent comme un seul jour sans mise à jour. */
export const AGE_DAYS_PER_IDLE_DAY = 60;
/** Jamais touché : ses jours sans mise à jour comptent double. */
export const NEVER_TOUCHED_FACTOR = 2;
export const STALE_IDLE_DAYS = 2;
export const STALE_AGE_DAYS = 7;

/**
 * Ce qui fait traîner un ticket : son âge et ses jours sans mise à jour. null s'il ne traîne pas : mis à jour dans
 * les 48 h et créé il y a moins d'une semaine, ou touché par toi dans les 48 h.
 */
export function staleness(t, now) {
  const ageDays = Math.max(0, (now.getTime() - Date.parse(t.opened_at ?? t.created_at)) / DAY);
  const mine = t.last_touch_at ? Date.parse(t.last_touch_at) : null;
  const tool = t.tool_updated_at ? Date.parse(t.tool_updated_at) : null;
  // Jamais touché : une mise à jour dans l'outil (client, collègue) ne compte pas, tu n'y es jamais passé.
  const last = mine === null ? Date.parse(t.opened_at ?? t.created_at) : Math.max(mine, tool ?? 0);
  const idleDays = Math.max(0, (now.getTime() - last) / DAY);
  const mineIdle = mine === null ? Infinity : (now.getTime() - mine) / DAY;
  const stale = idleDays >= STALE_IDLE_DAYS || (ageDays >= STALE_AGE_DAYS && mineIdle >= STALE_IDLE_DAYS);
  if (!stale) return null;
  const neverTouched = mine === null;
  const score = idleDays * (neverTouched ? NEVER_TOUCHED_FACTOR : 1) + ageDays / AGE_DAYS_PER_IDLE_DAY;
  return { ageDays, idleDays, neverTouched, score };
}

export const QUEUE_TITLES = {
  urgent: 'Urgent',
  verifier: 'Repris : déjà pris en charge ?',
  priseEnCharge: 'À prendre en charge',
  traine: 'Qui traînent',
  retard: 'Plus de 48 h',
  mouvement: 'Du mouvement, à regarder',
  aujourdhui: 'À revoir aujourd’hui',
  cloturer: 'À clôturer',
  absent: 'Plus dans ton bac',
  trier: 'À renseigner',
  ensuite: 'Plus tard',
};

/** Pourquoi le groupe passe à ce rang : affiché sous son titre. */
export const QUEUE_HINTS = {
  urgent: 'Marqués à la main, toujours en tête.',
  verifier: 'Arrivés d’un bac repris. Pour chacun : quelqu’un a-t-il déjà vraiment agi (action qui lance la suite) ? Les échéances les plus proches d’abord.',
  priseEnCharge: 'Pas encore vraiment pris en charge, à 2 jours ouvrés ou moins des 5 jours. L’échéance la plus proche d’abord.',
  traine: 'Muets depuis 48 h ou vieux de plus d’une semaine. Le plus silencieux d’abord, jamais touché compte double.',
  retard: 'Leur date de passage est dépassée.',
  mouvement: 'Quelqu’un les a mis à jour dans l’outil depuis ton dernier passage.',
  aujourdhui: 'Prévus plus tard dans la journée.',
  cloturer: 'Il ne reste qu’à les fermer.',
  absent: 'Absents de ta dernière copie du bac : clôturés ou réattribués dans l’outil ?',
  trier: 'Arrivés dans le bac, pas encore regardés.',
  ensuite: 'Rien à faire avant leur date de passage.',
};

export const QUEUE_ORDER = Object.keys(QUEUE_TITLES);

/**
 * La liste du jour, dans l'ordre où les prendre : urgents, ceux qui traînent, en retard, avec du mouvement, prévus
 * aujourd'hui ; puis les vite clôturés, ceux qui ne sont plus dans le bac, ceux à renseigner, et le reste.
 */
export function workQueue(tickets, now, today, timeZone, cutoff) {
  const open = tickets.filter((t) => t.status === 'open');
  const at = (t) => Date.parse(t.next_touch_at);
  const groups = Object.fromEntries(QUEUE_ORDER.map((k) => [k, []]));
  for (const t of open) {
    if (t.urgent && (!t.next_touch_at || at(t) <= now.getTime())) groups.urgent.push(t);
    else if (t.missing_since) groups.absent.push(t);
    else if (t.charge_unknown) groups.verifier.push(t);
    else if ((takeCharge(t, today, timeZone)?.daysLeft ?? Infinity) <= TAKE_CHARGE_ALERT_DAYS) groups.priseEnCharge.push(t);
    else if (staleness(t, now)) groups.traine.push(t);
    else if (!t.next_touch_at) groups.trier.push(t);
    else if (hasMovement(t)) groups.mouvement.push(t);
    else if (t.waiting_on === 'cloture') groups.cloturer.push(t);
    else if (at(t) <= now.getTime()) groups.retard.push(t);
    else if (logicalDate(new Date(t.next_touch_at), timeZone, cutoff) <= today) groups.aujourdhui.push(t);
    else groups.ensuite.push(t);
  }
  const due = (t) => Date.parse(takeCharge(t, today, timeZone).due);
  const dueAny = (t) => Date.parse(takeChargeDue(t, timeZone));
  groups.verifier.sort((a, b) => dueAny(a) - dueAny(b) || a.number.localeCompare(b.number));
  groups.priseEnCharge.sort((a, b) => due(a) - due(b) || a.number.localeCompare(b.number));
  groups.trier.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.number.localeCompare(b.number));
  const score = (t) => staleness(t, now)?.score ?? 0;
  groups.traine.sort((a, b) => score(b) - score(a) || a.number.localeCompare(b.number));
  groups.mouvement.sort((a, b) => (b.tool_updated_at ?? '').localeCompare(a.tool_updated_at ?? ''));
  for (const key of ['cloturer', 'retard', 'aujourdhui', 'ensuite']) groups[key].sort((a, b) => at(a) - at(b));
  groups.urgent.sort((a, b) => (a.next_touch_at ? at(a) : -Infinity) - (b.next_touch_at ? at(b) : -Infinity));
  return QUEUE_ORDER.map((key) => ({ key, tickets: groups[key] }));
}

/** Les tickets qui arriveront à leur date de passage le prochain jour ouvré. */
export function dueNextWorkday(tickets, today, timeZone, cutoff) {
  let next = addDays(today, 1);
  while (isoWeekday(next) > 5) next = addDays(next, 1);
  return tickets.filter(
    (t) =>
      t.status === 'open' &&
      t.next_touch_at &&
      t.waiting_on !== 'cloture' &&
      logicalDate(new Date(t.next_touch_at), timeZone, cutoff) === next,
  ).length;
}

/** « 3 h », « 2 j » : un écart entre maintenant et une date. */
export function lateBy(iso, now) {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} j`;
}

// --- Débriefs ---

/** Le débrief appliqué : la fiche prend « ce qu'il reste », qui doit agir et la date de passage ; l'historique garde tout. */
export function debriefWrites(ticket, input, ctx) {
  const at = ctx.now.toISOString();
  const closed = input.waiting === 'closed';
  const touch = closed ? null : (input.touchAt ?? nextTouch(input.touch, ctx.now, ctx.timeZone));
  const remaining = input.remaining.trim() || null;
  return {
    ticket: {
      ...ticket,
      status: closed ? 'closed' : 'open',
      waiting_on: closed ? ticket.waiting_on : input.waiting,
      next_action: remaining ?? (closed ? ticket.next_action : null),
      next_touch_at: touch,
      last_touch_at: at,
      // Chaque débrief est une vraie action sur le ticket (jamais un simple « pris en compte ») : il règle le délai des 5 jours ouvrés.
      taken_at: ticket.taken_at ?? at,
      charge_unknown: false,
    },
    log: {
      id: ctx.logId,
      ticket_id: ticket.id,
      session_id: ctx.sessionId,
      at,
      done: input.done.trim() || null,
      remaining,
      waiting_on: input.waiting,
      next_touch_at: touch,
      minutes: Math.min(1440, Math.max(0, Math.round(ctx.minutes))),
    },
  };
}

export const SET_ASIDE = 'Mis de côté';

/** Passer à un autre ticket sans débriefer : la séance coupée garde son temps, la fiche reste telle quelle. */
export function setAsideLog(ticket, ctx) {
  return {
    id: ctx.logId,
    ticket_id: ticket.id,
    session_id: ctx.sessionId,
    at: ctx.now.toISOString(),
    done: SET_ASIDE,
    remaining: ticket.next_action,
    waiting_on: ticket.waiting_on,
    next_touch_at: ticket.next_touch_at,
    minutes: Math.min(1440, Math.max(0, Math.round(ctx.minutes))),
  };
}

// --- Le rythme ---

/** Les 10 derniers jours ouvrés, jusqu'à aujourd'hui : tickets traités et clôturés chaque jour. */
export function dailyPace(logs, today, timeZone, cutoff, days = 10) {
  const dates = [today];
  for (let d = addDays(today, -1); dates.length < days; d = addDays(d, -1)) if (isoWeekday(d) <= 5) dates.unshift(d);
  const byDay = new Map(dates.map((date) => [date, { handled: new Set(), closed: new Set(), minutes: 0 }]));
  for (const log of logs) {
    const day = byDay.get(logicalDate(new Date(log.at), timeZone, cutoff));
    if (!day) continue;
    // Mis de côté : le temps passé compte, mais rien n'a été fait sur le ticket.
    if (log.done !== SET_ASIDE) day.handled.add(log.ticket_id);
    if (log.waiting_on === 'closed') day.closed.add(log.ticket_id);
    day.minutes += log.minutes;
  }
  return dates.map((date) => {
    const day = byDay.get(date);
    return { date, handled: day.handled.size, closed: day.closed.size, minutes: day.minutes };
  });
}

/** La moyenne par jour travaillé, aujourd'hui exclu tant qu'il n'est pas fini. */
export function averagePace(pace) {
  const worked = pace.slice(0, -1).filter((d) => d.handled > 0);
  if (worked.length === 0) return { handled: 0, closed: 0, days: 0 };
  const sum = (k) => worked.reduce((s, d) => s + d[k], 0) / worked.length;
  return { handled: sum('handled'), closed: sum('closed'), days: worked.length };
}

// --- Passation ---

function formatShort(iso, timeZone) {
  const [, m, d] = localDate(iso, timeZone).split('-');
  return `${d}/${m} ${localTime(iso, timeZone).replace(':', 'h')}`;
}

/** Le texte de passation, prêt à coller pour le collègue qui reprend le bac. */
export function handover(tickets, logs, timeZone) {
  const open = tickets.filter((t) => t.status === 'open').sort((a, b) => a.number.localeCompare(b.number));
  if (open.length === 0) return 'Aucun ticket ouvert dans le bac.';
  const blocks = open.map((t) => {
    const history = logs.filter((l) => l.ticket_id === t.id).sort((a, b) => b.at.localeCompare(a.at));
    const lastDone = history.find((l) => l.done && l.done !== SET_ASIDE);
    const lines = [`#${t.number}${t.label ? ` — ${t.label}` : ''}`];
    lines.push(`  Attente : ${WAITING_LABELS[t.waiting_on]}`);
    if (lastDone) lines.push(`  Dernière action (${formatShort(lastDone.at, timeZone)}) : ${lastDone.done}`);
    if (t.next_action) lines.push(`  Reste à faire : ${t.next_action}`);
    if (t.next_touch_at) lines.push(`  À revoir le : ${formatShort(t.next_touch_at, timeZone)}`);
    return lines.join('\n');
  });
  const s = open.length > 1 ? 's' : '';
  return [`Passation — ${open.length} ticket${s} ouvert${s}`, ...blocks].join('\n\n');
}

// --- La barre d'activité ---

export const ACTIVITY_LABELS = {
  journee: 'Journée',
  ticket: 'Ticket',
  bac: 'Gestion du bac',
  appel: 'Appel',
  autre: 'Autre travail',
  pause: 'Pause',
  dejeuner: 'Pause', // les anciennes journées : le déjeuner est une pause
};

export const OTHER_LABELS = {
  collegue: 'Échange collègue',
  n2: 'Sollicitation N2',
  historisation: 'Historisation / admin',
  reunion: 'Réunion',
};

const latest = (rows) => rows.reduce((best, a) => (!best || a.started_at > best.started_at ? a : best), null);

/** La journée en cours (commencée, pas terminée). */
export const openDay = (activities) => latest(activities.filter((a) => a.kind === 'journee' && !a.ended_at));

/** Ce que je fais en ce moment, hors journée : un seul état à la fois. */
export const currentActivity = (activities) => latest(activities.filter((a) => a.kind !== 'journee' && !a.ended_at));

function blank(id, kind, at) {
  return {
    id,
    kind,
    detail: null,
    ticket_id: null,
    session_id: null,
    planned_minutes: null,
    started_at: at,
    ended_at: null,
  };
}

/**
 * Passer à un autre état : l'état en cours s'arrête maintenant, le nouveau commence. Démarrer quoi que ce soit
 * commence la journée. next null : on arrête l'état en cours, le temps qui suit est du temps mort.
 */
export function switchActivity(activities, next, now, newId) {
  const at = now.toISOString();
  const writes = [];
  const current = currentActivity(activities);
  if (current) writes.push({ ...current, ended_at: at });
  if (next && !openDay(activities)) writes.push(blank(newId(), 'journee', at));
  if (next) writes.push({ ...blank(newId(), next.kind, at), ...next, ended_at: null });
  return writes;
}

/** Terminer la journée : l'état en cours et la journée s'arrêtent au même moment. */
export function endDay(activities, at) {
  const day = openDay(activities);
  return activities
    .filter((a) => !a.ended_at && (a.kind !== 'journee' || a === day))
    .map((a) => ({ ...a, ended_at: a.started_at > at ? a.started_at : at }));
}

const minutesBetween = (from, to) => Math.max(0, (Date.parse(to) - Date.parse(from)) / 60_000);

/** La séance de concentration : ses segments, coupés par les appels et les pauses, mis bout à bout. */
export function sessionMinutes(activities, sessionId, now) {
  return activities
    .filter((a) => a.kind === 'ticket' && a.session_id === sessionId)
    .reduce((sum, a) => sum + minutesBetween(a.started_at, a.ended_at ?? now.toISOString()), 0);
}

/** La séance laissée en plan (un appel l'a coupée) et pas encore débriefée : on la reprend au même endroit. */
export function openSession(activities, logs) {
  const debriefed = new Set(logs.map((l) => l.session_id).filter(Boolean));
  const last = latest(activities.filter((a) => a.kind === 'ticket' && a.session_id && a.ticket_id));
  if (!last || debriefed.has(last.session_id)) return null;
  return { ticketId: last.ticket_id, sessionId: last.session_id, planned: last.planned_minutes, askAfter: last.ask_after ?? last.planned_minutes, running: !last.ended_at };
}

/**
 * La durée prévue est dépassée et le chrono tourne encore : peut-être oublié. since : le moment où la durée a été
 * atteinte. null tant qu'il n'y a rien à demander.
 */
export function overrun(activities, logs, now) {
  const session = openSession(activities, logs);
  const current = currentActivity(activities);
  if (!session?.running || !session.askAfter || current?.session_id !== session.sessionId) return null;
  const minutes = sessionMinutes(activities, session.sessionId, now);
  if (minutes < session.askAfter) return null;
  const since = new Date(now.getTime() - (minutes - session.askAfter) * 60_000).toISOString();
  return { session, minutes, since: since > current.started_at ? since : current.started_at };
}

/** À combien de minutes de séance reposer la question, quand on continue ou qu'on reprend maintenant. */
export const nextAsk = (session, minutes) =>
  !session.planned ? null : minutes < session.askAfter ? session.askAfter : minutes + session.planned;

/**
 * « J'ai oublié » : le ticket s'arrête à la durée prévue, le temps d'après va à ce que je faisais vraiment. Je suis
 * de retour devant le bac : c'est l'état qui suit.
 */
export function fixOverrun(activities, logs, next, now, newId) {
  const over = overrun(activities, logs, now);
  if (!over) return [];
  const at = now.toISOString();
  const writes = [{ ...currentActivity(activities), ended_at: over.since }];
  if (next.kind !== 'bac') writes.push({ ...blank(newId(), next.kind, over.since), detail: next.detail ?? null, ended_at: at });
  writes.push(blank(newId(), 'bac', next.kind === 'bac' ? over.since : at));
  return writes;
}

/** Une journée ouverte depuis plus longtemps que ça, et commencée un autre jour : la fin a été oubliée. */
const LONG_DAY_MIN = 12 * 60;
const QUARTER = 15 * 60_000;

/**
 * La journée d'un autre jour tourne encore. min : la dernière trace de ce jour-là, on n'a pas pu finir avant.
 * max : la fin de ce jour-là. guess : l'heure de fin de la dernière journée terminée, sinon 17 h.
 */
export function forgottenDay(activities, logs, now, timeZone, cutoff) {
  const day = openDay(activities);
  if (!day) return null;
  const dayOf = (iso) => logicalDate(new Date(iso), timeZone, cutoff);
  const date = dayOf(day.started_at);
  const today = logicalDate(now, timeZone, cutoff);
  if (date >= today || day.still_on === today || minutesBetween(day.started_at, now.toISOString()) < LONG_DAY_MIN) return null;
  const traces = [
    ...activities.filter((a) => a.kind !== 'journee').flatMap((a) => [a.started_at, a.ended_at]),
    ...logs.map((l) => l.at),
  ].filter((iso) => iso && iso > day.started_at && dayOf(iso) === date);
  const min = traces.reduce((m, iso) => (iso > m ? iso : m), day.started_at);
  const next = zonedToIso(addDays(date, 1), cutoff, timeZone);
  const max = next < now.toISOString() ? next : now.toISOString();
  const last = latest(activities.filter((a) => a.kind === 'journee' && a.ended_at && dayOf(a.ended_at) === dayOf(a.started_at)));
  const time = last ? localTime(last.ended_at, timeZone) : '17:00';
  const guess = zonedToIso(time < cutoff ? addDays(date, 1) : date, time, timeZone);
  return { day, date, min, max, guess: guess < min ? min : guess > max ? max : guess };
}

/** Un quart d'heure plus tôt (-1) ou plus tard (1), à l'heure ronde, sans sortir de la journée oubliée. */
export function shiftEnd(iso, dir, { min, max }) {
  const q = Date.parse(iso) / QUARTER;
  const to = new Date((dir > 0 ? Math.floor(q) + 1 : Math.ceil(q) - 1) * QUARTER).toISOString();
  return to < min ? min : to > max ? max : to;
}

/**
 * Terminer la journée oubliée à l'heure dite : ce qui tournait s'arrête là, un ticket pas plus loin que sa durée
 * prévue. Ce qui a déjà été lancé aujourd'hui ouvre la journée d'aujourd'hui.
 */
export function finishForgotten(activities, logs, at, now, timeZone, cutoff, newId) {
  const forgot = forgottenDay(activities, logs, now, timeZone, cutoff);
  if (!forgot) return [];
  const { day } = forgot;
  const end = at < forgot.min ? forgot.min : at > forgot.max ? forgot.max : at;
  const over = overrun(activities, logs, now);
  const today = logicalDate(now, timeZone, cutoff);
  const since = activities
    .filter((a) => a.kind !== 'journee' && logicalDate(new Date(a.started_at), timeZone, cutoff) === today)
    .reduce((first, a) => (!first || a.started_at < first ? a.started_at : first), null);
  const writes = [{ ...day, ended_at: end }];
  for (const a of activities) {
    if (a.kind === 'journee' || a.started_at < day.started_at || (since && a.started_at >= since)) continue;
    if (a.ended_at && a.ended_at <= end) continue;
    const stop = !a.ended_at && over && over.since < end ? over.since : end;
    writes.push({ ...a, ended_at: stop > a.started_at ? stop : a.started_at });
  }
  if (since) writes.push(blank(newId(), 'journee', since));
  return writes;
}

/** Le temps de la journée par état, et le temps mort : ce qu'aucun état ne couvre. */
export function dayTotals(activities, day, now) {
  const end = day.ended_at ?? now.toISOString();
  const totals = { ticket: 0, bac: 0, appel: 0, autre: 0, pause: 0, mort: 0, total: minutesBetween(day.started_at, end) };
  for (const a of activities) {
    if (a.kind === 'journee') continue;
    const from = a.started_at > day.started_at ? a.started_at : day.started_at;
    const stop = a.ended_at ?? now.toISOString();
    const to = stop < end ? stop : end;
    if (to > from) totals[a.kind === 'dejeuner' ? 'pause' : a.kind] += minutesBetween(from, to);
  }
  totals.mort = Math.max(0, totals.total - totals.ticket - totals.bac - totals.appel - totals.autre - totals.pause);
  return totals;
}

/** Depuis quand rien n'est en cours dans la journée : le début du temps mort actuel. */
export function idleSince(activities, day) {
  const ends = activities
    .filter((a) => a.kind !== 'journee' && a.ended_at && a.ended_at >= day.started_at)
    .map((a) => a.ended_at);
  return ends.reduce((max, e) => (e > max ? e : max), day.started_at);
}

/** « 1:05:12 » ou « 12:04 » : un chrono. */
export function clock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
