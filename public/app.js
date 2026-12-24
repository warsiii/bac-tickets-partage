// La page du bac : une file dans l'ordre où prendre les tickets, une séance à la fois, un débrief à chaque passage.
import { formatDayShort, formatDuration, formatHour, isoWeekday, localDate, localTime, logicalDate, zonedToIso, addDays } from './core/dates.js';
import {
  ACTIVITY_LABELS,
  NOTES_MAX,
  OTHER_LABELS,
  QUEUE_HINTS,
  QUEUE_TITLES,
  SET_ASIDE,
  TOUCH_LABELS,
  WAITING_LABELS,
  averagePace,
  clock,
  currentActivity,
  dailyPace,
  dayTotals,
  debriefWrites,
  dueNextWorkday,
  endDay,
  finishForgotten,
  fixOverrun,
  forgottenDay,
  handover,
  hasMovement,
  idleSince,
  lateBy,
  mergeTicketPaste,
  missingFromPaste,
  nextAsk,
  openDay,
  openSession,
  overrun,
  parseTicketList,
  sessionMinutes,
  setAsideLog,
  shiftEnd,
  staleness,
  switchActivity,
  takeCharge,
  numberDate,
  takeChargeDue,
  workQueue,
} from './core/work.js';

// --- Petits outils ---

/** Crée un élément : h('button', { class: 'x', onclick }, 'Texte', autreNœud). */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = [...b].map((n) => n.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** Le numéro tel quel, d'un seul bloc : Ctrl+F et le copier-coller le retrouvent. */
const ticketNumber = (number, cls = 'num') => h('span', { class: cls }, number);

let toastTimer = 0;
function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

// --- Les données ---

let data = null;
const ui = { drawer: null, debrief: null, planned: 30, otherOpen: false, tab: null, view: 'now', pass: null, drafts: {}, big: null };

const tz = () => data.settings.timeZone;
const cutoff = () => data.settings.cutoff;
const today = (now = new Date()) => logicalDate(now, tz(), cutoff());
const currentBac = () =>
  data.bacs.filter((b) => !b.ended_on).sort((a, b) => b.started_on.localeCompare(a.started_on))[0] ?? null;
const bacTickets = () => {
  const bac = currentBac();
  return bac ? data.tickets.filter((t) => t.bac_id === bac.id) : [];
};
const ticketById = (id) => data.tickets.find((t) => t.id === id) ?? null;
const logsOf = (id) => data.logs.filter((l) => l.ticket_id === id).sort((a, b) => b.at.localeCompare(a.at));

// Le bac s'enregistre dans un fichier que tu choisis (par exemple dans le dossier de la page), sur Chrome ou Edge.
// Le navigateur en garde aussi une copie, qui sert seule là où le fichier n'est pas possible (Firefox).
// Rien ne part ailleurs que sur ce PC.
const STORE = 'bac-tickets';
const TABLES = ['bacs', 'tickets', 'logs', 'requests', 'activities'];
const SETTINGS = { timeZone: 'Europe/Paris', cutoff: '05:00' };
const FILE_OK = typeof window.showSaveFilePicker === 'function' && typeof indexedDB !== 'undefined';
const FILE_TYPES = [{ description: 'Données du bac', accept: { 'application/json': ['.json'] } }];

/** Le fichier du bac, une fois choisi et autorisé. */
let fileHandle = null;
let writing = Promise.resolve();

function emptyData() {
  return { settings: SETTINGS, ...Object.fromEntries(TABLES.map((t) => [t, []])) };
}

function parseData(text) {
  if (!text.trim()) return emptyData();
  const saved = JSON.parse(text);
  return { ...emptyData(), saved_at: saved.saved_at ?? null, ...Object.fromEntries(TABLES.map((t) => [t, Array.isArray(saved[t]) ? saved[t] : []])) };
}

const serialize = (d) => JSON.stringify({ saved_at: d.saved_at ?? null, ...Object.fromEntries(TABLES.map((t) => [t, d[t]])) }, null, 2);

const readLocal = () => parseData(localStorage.getItem(STORE) ?? '');

function writeStore() {
  data.saved_at = new Date().toISOString();
  const text = serialize(data);
  localStorage.setItem(STORE, text);
  writeFile(text);
}

function writeFile(text) {
  if (!fileHandle) return;
  const handle = fileHandle;
  // Une écriture à la fois, dans l'ordre : la dernière gagne toujours.
  writing = writing
    .then(async () => {
      const out = await handle.createWritable();
      await out.write(text);
      await out.close();
    })
    .catch((e) => {
      // Dans le panneau flottant, le fichier peut refuser l'écriture : le bac complet s'en charge à sa prochaine ouverture.
      if (COMPACT) fileHandle = null;
      else toast(`Pas enregistré dans le fichier : ${e.message}`);
    });
}

// Le navigateur se souvient du fichier choisi, d'une ouverture de la page à l'autre.
function idb(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(STORE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', mode);
      const req = run(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}
const rememberFile = (handle) => idb('readwrite', (s) => s.put(handle, 'file'));
const rememberedFile = () => idb('readonly', (s) => s.get('file')).catch(() => null);

/**
 * newest : dans l'extension, le panneau flottant enregistre dans le navigateur. En rouvrant le fichier habituel,
 * la version la plus récente gagne, et le fichier est mis à jour.
 */
async function useFile(handle, { newest = false } = {}) {
  const fromFile = parseData(await (await handle.getFile()).text());
  const local = readLocal();
  const localWins = newest && (local.saved_at ?? '') > (fromFile.saved_at ?? '');
  data = localWins ? local : fromFile;
  fileHandle = handle;
  await rememberFile(handle);
  const text = serialize(data);
  localStorage.setItem(STORE, text);
  if (localWins) writeFile(text);
  render();
}

async function load() {
  try {
    if (COMPACT) {
      restorePanel();
      // La page a changé de ticket : le panneau rouvre la liste sur le ticket en cours.
      ui.showCurrent = true;
      // Le panneau flottant lit le bac du navigateur, sans écran de fichier ; il écrit aussi dans le fichier s'il le peut.
      data = readLocal();
      const handle = FILE_OK ? await rememberedFile() : null;
      if (handle && (await handle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied')) === 'granted') fileHandle = handle;
      followPassToTab();
      return render();
    }
    if (FILE_OK) {
      const handle = await rememberedFile();
      if (handle && (await handle.queryPermission({ mode: 'readwrite' })) === 'granted') return await useFile(handle, { newest: EXT });
      data = null;
      return renderConnect(handle);
    }
    data = readLocal();
  } catch (e) {
    document.getElementById('app').replaceChildren(h('p', { class: 'boot' }, `Impossible de lire le bac : ${e.message}`));
    return;
  }
  render();
}

/** L'écran d'ouverture : retrouver le fichier du bac, ou en créer un. */
function renderConnect(handle) {
  const error = h('p', { class: 'error', role: 'alert' });
  const attempt = (run) => async () => {
    error.textContent = '';
    try {
      await run();
    } catch (e) {
      if (e.name !== 'AbortError') error.textContent = `Impossible d'ouvrir le fichier : ${e.message}`;
    }
  };
  const reopen = async () => {
    error.textContent = '';
    try {
      if ((await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('autorisation refusée');
      await useFile(handle, { newest: EXT });
    } catch (e) {
      if (e.name === 'AbortError') return;
      // Le fichier a été supprimé ou déplacé : on le dit, et on propose d'en créer un.
      error.textContent = e.name === 'NotFoundError'
        ? `Le fichier « ${handle.name} » n'existe plus. Crée un nouveau bac, ou choisis un autre fichier.`
        : `Impossible d'ouvrir le fichier : ${e.message}`;
    }
  };
  // fresh : un bac vide. Sinon, ce qui était déjà dans le navigateur part dans le nouveau fichier.
  const create = (fresh) => attempt(async () => {
    const next = await window.showSaveFilePicker({ suggestedName: 'bac-tickets-donnees.json', types: FILE_TYPES });
    const out = await next.createWritable();
    await out.write(serialize(fresh ? emptyData() : readLocal()));
    await out.close();
    await useFile(next);
  });
  const pick = attempt(async () => {
    const [next] = await window.showOpenFilePicker({ types: FILE_TYPES });
    if ((await next.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('autorisation refusée');
    await useFile(next);
  });
  document.getElementById('app').replaceChildren(
    h('section', { class: 'login' },
      h('img', { src: 'icon.svg', alt: '', width: 48, height: 48 }),
      h('h1', null, 'Bac de tickets'),
      handle
        ? [h('p', null, `Ton bac est dans le fichier « ${handle.name} ». Le navigateur demande ton accord pour l'ouvrir.`), h('button', { class: 'btn btn-signal', onclick: reopen }, 'Ouvrir mon bac')]
        : [h('p', null, 'Choisis où enregistrer ton bac, par exemple dans le dossier de cette page.'), h('button', { class: 'btn btn-signal', onclick: create(false) }, 'Créer le fichier du bac')],
      error,
      handle ? h('button', { class: 'btn btn-ghost', onclick: create(true) }, 'Créer un nouveau bac') : null,
      h('button', { class: 'btn btn-ghost', onclick: pick }, handle ? 'Choisir un autre fichier' : 'Ouvrir un fichier existant'),
    ),
  );
}

/** Garde le bac actuel, mais l'enregistre désormais dans un autre fichier. */
const changeFile = async () => {
  try {
    const next = await window.showSaveFilePicker({ suggestedName: fileHandle?.name ?? 'bac-tickets-donnees.json', types: FILE_TYPES });
    fileHandle = next;
    await rememberFile(next);
    writeStore();
    render();
    toast(`Enregistré dans « ${next.name} »`);
  } catch (e) {
    if (e.name !== 'AbortError') toast(`Impossible de changer de fichier : ${e.message}`);
  }
};

/** Copie tout le bac dans un fichier, à garder où tu veux. */
function exportData() {
  const blob = new Blob([JSON.stringify(Object.fromEntries(TABLES.map((t) => [t, data[t]])), null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `bac-tickets-${today()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Sauvegarde téléchargée');
}

/** Remplace tout le bac par une sauvegarde. */
function importData() {
  const input = h('input', { type: 'file', accept: '.json,application/json' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const saved = JSON.parse(await file.text());
      if (!TABLES.every((t) => Array.isArray(saved[t]))) throw new Error('ce fichier n’est pas une sauvegarde du bac');
      openModal('Restaurer cette sauvegarde ?', h('p', null, 'Tout le bac actuel est remplacé par celui du fichier.'), [
        h('button', { class: 'btn btn-danger', onclick: () => {
          document.getElementById('modal').close();
          closeDrawer();
          ui.debrief = null;
          data = { settings: SETTINGS, ...Object.fromEntries(TABLES.map((t) => [t, saved[t]])) };
          writeStore();
          render();
          toast('Sauvegarde restaurée');
        } }, 'Restaurer'),
      ]);
    } catch (e) {
      toast(`Impossible de lire ce fichier : ${e.message}`);
    }
  });
  input.click();
}

/** Applique les changements à l'écran et les enregistre dans ce navigateur. */
async function commit(changes, { message, quiet } = {}) {
  for (const [table, rows] of Object.entries(changes)) {
    for (const row of rows) {
      const list = data[table];
      const i = list.findIndex((r) => r.id === row.id);
      if (i >= 0) list[i] = { ...list[i], ...row };
      else list.push(row);
    }
  }
  if (!quiet) render();
  try {
    writeStore();
    if (message) toast(message);
  } catch (e) {
    toast(`Pas enregistré : ${e.message}`);
    load();
  }
}

// --- Les actions ---

function startTicket(ticket, planned) {
  const now = new Date();
  const changes = { activities: [], logs: [] };
  const session = openSession(data.activities, data.logs);
  // Une autre séance laissée en plan : elle est mise de côté, son temps reste dans l'historique.
  if (session && session.ticketId !== ticket.id) {
    const other = ticketById(session.ticketId);
    if (other) {
      changes.logs.push(
        setAsideLog(other, { now, sessionId: session.sessionId, minutes: sessionMinutes(data.activities, session.sessionId, now), logId: uid() }),
      );
    }
  }
  const sessionId = session && session.ticketId === ticket.id ? session.sessionId : uid();
  const askAfter = sessionMinutes(data.activities, sessionId, now) + planned;
  changes.activities = switchActivity(
    data.activities,
    { kind: 'ticket', ticket_id: ticket.id, session_id: sessionId, planned_minutes: planned, ask_after: askAfter },
    now,
    uid,
  );
  ui.debrief = null;
  closeDrawer();
  // Le petit bandeau du panneau le montre déjà.
  commit(changes, { message: COMPACT ? null : `C’est parti sur ${ticket.number}, ${planned} min` });
}

function resumeSession() {
  const s = openSession(data.activities, data.logs);
  if (!s) return;
  const now = new Date();
  const ask_after = nextAsk(s, sessionMinutes(data.activities, s.sessionId, now));
  commit({
    activities: switchActivity(data.activities, { kind: 'ticket', ticket_id: s.ticketId, session_id: s.sessionId, planned_minutes: s.planned, ask_after }, now, uid),
  });
}

/** « Oui, je continue » : le chrono garde tout son temps, la question revient après une nouvelle durée prévue. */
function keepGoing() {
  ui.otherOpen = false;
  const over = overrun(data.activities, data.logs, new Date());
  if (!over) return render();
  commit({ activities: [{ id: currentActivity(data.activities).id, ask_after: nextAsk(over.session, over.minutes) }] });
}

/** « J'ai oublié » : ce que je faisais depuis la durée prévue. Rien à écrire sur le ticket. */
function forgot(kind, detail = null) {
  ui.otherOpen = false;
  commit({ activities: fixOverrun(data.activities, data.logs, { kind, detail }, new Date(), uid) });
}

/** La question, quand le chrono dépasse la durée prévue. Le chrono tourne toujours. */
function overrunBlock(now) {
  const over = overrun(data.activities, data.logs, now);
  if (!over) return null;
  const was = (kind, text) => h('button', { class: 'p-key', onclick: () => forgot(kind) }, text);
  return h(
    'div',
    { class: 'overrun', role: 'group', 'aria-label': 'Chrono dépassé' },
    h('p', null, h('b', null, 'Tu as oublié le chrono ?'), ` ${formatDuration(over.minutes)} pour ${over.session.planned} min prévues.`),
    h('button', { class: 'p-key overrun-go', onclick: keepGoing }, `Non, je suis encore dessus (+${over.session.planned} min)`),
    h('p', null, `Oui, depuis ${formatHour(localTime(over.since, tz()))} j’étais :`),
    h(
      'div',
      { class: 'p-keys' },
      was('bac', 'Sur le bac'),
      was('pause', 'En pause'),
      was('appel', 'En appel'),
      h('button', { class: 'p-key', 'aria-expanded': String(ui.otherOpen), onclick: (e) => { e.stopPropagation(); ui.otherOpen = !ui.otherOpen; render(); } }, 'Autre'),
    ),
    ui.otherOpen ? h('div', { class: 'overrun-other' }, Object.entries(OTHER_LABELS).map(([k, v]) => h('button', { class: 'p-key', onclick: () => forgot('autre', k) }, v))) : null,
  );
}

function switchTo(kind, detail = null) {
  ui.otherOpen = false;
  commit({ activities: switchActivity(data.activities, { kind, detail }, new Date(), uid) });
}

function stopActivity() {
  commit({ activities: switchActivity(data.activities, null, new Date(), uid) });
}

function startDay() {
  ui.undoDay = null;
  const now = new Date().toISOString();
  commit({ activities: [{ id: uid(), kind: 'journee', detail: null, ticket_id: null, session_id: null, planned_minutes: null, started_at: now, ended_at: null }] }, { message: 'Journée commencée' });
}

/** Terminer la journée ne se fait jamais en un seul clic : on confirme, et on peut encore annuler juste après. */
function finishDay() {
  const session = openSession(data.activities, data.logs);
  if (session) {
    toast(`Débriefe d’abord le ticket ${ticketById(session.ticketId)?.number ?? ''}`);
    return;
  }
  const day = openDay(data.activities);
  const totals = dayTotals(data.activities, day, new Date());
  const started = formatHour(localTime(day.started_at, tz()));
  // Les mêmes chiffres que « Ton rythme » pour aujourd'hui.
  const pace = dailyPace(data.logs, today(), tz(), cutoff(), 1).at(-1);
  const handledToday = pace.handled;
  const closedToday = pace.closed;
  openModal(
    'Terminer ta journée ?',
    [
      h('p', null, `${formatDuration(totals.total)} depuis ${started}. Le chrono de la journée s’arrête.`),
      h('ul', { class: 'day-summary' },
        ['ticket', 'bac', 'appel', 'autre', 'pause', 'mort']
          .filter((k) => totals[k] > 0)
          .map((k) => h('li', null, h('span', null, k === 'mort' ? 'Temps mort' : ACTIVITY_LABELS[k]), h('strong', null, formatDuration(totals[k])))),
        h('li', null, h('span', null, 'Tickets traités'), h('strong', null, String(handledToday))),
        h('li', null, h('span', null, 'Dont clôturés'), h('strong', null, String(closedToday))),
      ),
    ],
    [
      h('button', { class: 'btn btn-danger', onclick: () => {
        document.getElementById('modal').close();
        const before = data.activities.map((a) => ({ ...a }));
        const writes = endDay(data.activities, new Date().toISOString());
        commit({ activities: writes }, { message: `Journée terminée : ${formatDuration(totals.total)}` });
        ui.undoDay = writes.map((w) => before.find((a) => a.id === w.id)).filter(Boolean);
        render();
      } }, 'Oui, terminer ma journée'),
    ],
  );
}

// --- La fin de journée oubliée ---

const forgotten = (now) => (currentBac() ? forgottenDay(data.activities, data.logs, now, tz(), cutoff()) : null);

/** Une seule question, avant tout le reste : sans réponse, le temps d'aujourd'hui irait dans la journée d'avant. */
function forgottenView(forgot) {
  const { day, date, min, max, guess } = forgot;
  const kept = ui.dayEnd?.id === day.id ? ui.dayEnd.at : guess;
  const at = kept < min ? min : kept > max ? max : kept;
  const hour = (iso) => formatHour(localTime(iso, tz()));
  const step = (dir, label, name) =>
    h('button', { type: 'button', class: 'wp-round', 'aria-label': name, disabled: shiftEnd(at, dir, forgot) === at, onclick: () => {
      ui.dayEnd = { id: day.id, at: shiftEnd(at, dir, forgot) };
      render();
      document.querySelector(`.day-end [aria-label="${name}"]:not(:disabled)`)?.focus();
    } }, label);
  return h(
    'section',
    { class: 'day-end' },
    h('p', { class: 'p-kicker' }, `Journée du ${formatDayShort(date)}`),
    h('h1', null, 'Tu as oublié de la terminer. Tu as fini à quelle heure ?'),
    h('div', { class: 'day-end-time' }, step(-1, '−', 'Un quart d’heure plus tôt'), h('strong', { 'aria-live': 'polite' }, hour(at)), step(1, '+', 'Un quart d’heure plus tard')),
    h('p', { class: 'muted small' }, `Dernière chose notée ce jour-là : ${hour(min)}.`),
    h('button', { class: 'p-btn p-primary', onclick: () => closeForgotten(at) }, `J’ai fini à ${hour(at)}`),
    h('button', { class: 'p-link', onclick: () => commit({ activities: [{ id: day.id, still_on: today() }] }) }, 'Non, je n’ai pas arrêté de travailler'),
  );
}

function closeForgotten(at) {
  const before = data.activities.map((a) => ({ ...a }));
  const writes = finishForgotten(data.activities, data.logs, at, new Date(), tz(), cutoff(), uid);
  ui.dayEnd = null;
  // Une journée d'aujourd'hui vient de s'ouvrir : on ne rouvre pas celle d'avant par-dessus.
  const reopened = writes.some((w) => !before.find((a) => a.id === w.id));
  ui.undoDay = reopened ? null : writes.map((w) => before.find((a) => a.id === w.id));
  commit({ activities: writes }, { message: `Journée terminée à ${formatHour(localTime(at, tz()))}` });
}

/** Rouvre la journée qu'on vient de terminer par erreur. */
function undoFinishDay() {
  const rows = ui.undoDay;
  ui.undoDay = null;
  if (rows) commit({ activities: rows }, { message: 'Journée rouverte' });
}

/** Le débrief, avec ou sans séance : la fiche est mise à jour, l'historique garde la trace. */
function applyDebrief(ticket, input, { quiet, over, message } = {}) {
  const now = new Date();
  const session = openSession(data.activities, data.logs);
  const mine = session && session.ticketId === ticket.id ? session : null;
  const minutes = mine ? sessionMinutes(data.activities, mine.sessionId, now) : 0;
  const { ticket: t, log } = debriefWrites(ticket, input, { now, timeZone: tz(), sessionId: mine?.sessionId ?? null, minutes, logId: uid() });
  const changes = { tickets: [{ ...t, ...over }], logs: [log], activities: [] };
  const current = currentActivity(data.activities);
  if (mine && current?.session_id === mine.sessionId) changes.activities = switchActivity(data.activities, null, now, uid);
  ui.debrief = null;
  closeDrawer();
  commit(changes, { message: message ?? (input.waiting === 'closed' ? `${ticket.number} clôturé` : `${ticket.number} débriefé`), quiet });
}

function setAside() {
  const s = openSession(data.activities, data.logs);
  if (!s) return;
  const now = new Date();
  const ticket = ticketById(s.ticketId);
  const changes = {
    logs: [setAsideLog(ticket, { now, sessionId: s.sessionId, minutes: sessionMinutes(data.activities, s.sessionId, now), logId: uid() })],
    activities: currentActivity(data.activities)?.session_id === s.sessionId ? switchActivity(data.activities, null, now, uid) : [],
  };
  ui.debrief = null;
  commit(changes, { message: `${ticket.number} mis de côté` });
}

/** inherited : reprise d'un bac déjà suivi : chaque ticket nouveau attend que tu dises s'il est déjà pris en charge. */
function addTickets(text, fullCopy, inherited = false) {
  const bac = currentBac();
  const now = new Date();
  const parsed = parseTicketList(text, now);
  if (parsed.length === 0) return toast('Aucun numéro de ticket trouvé dans ce texte');
  const { fresh, updated } = mergeTicketPaste(data.tickets, bac.id, parsed);
  const created = fresh.map((p) => ({
    id: uid(),
    bac_id: bac.id,
    number: p.number,
    label: p.label,
    waiting_on: 'moi',
    status: 'open',
    next_action: null,
    next_touch_at: null,
    last_touch_at: null,
    opened_at: p.opened_at ?? null,
    tool_updated_at: p.tool_updated_at ?? null,
    seen_at: null,
    missing_since: null,
    urgent: false,
    notes: null,
    taken_at: null,
    charge_unknown: inherited,
    created_at: now.toISOString(),
  }));
  const missing = fullCopy ? missingFromPaste(data.tickets, bac.id, parsed, now) : [];
  const parts = [`${created.length} nouveau${created.length > 1 ? 'x' : ''}`];
  if (updated.length) parts.push(`${updated.length} mis à jour`);
  if (missing.length) parts.push(`${missing.length} plus dans ton bac`);
  commit({ tickets: [...created, ...updated, ...missing] }, { message: parts.join(', ') });
  return true;
}

function createBac() {
  const now = new Date();
  commit({ bacs: [{ id: uid(), started_on: today(now), ended_on: null, created_at: now.toISOString() }] }, { message: 'Bac créé' });
}

/** Efface tout le bac d'un coup : tickets, journal, temps. Dans le navigateur et dans le fichier. Les réglages de l'extension restent. */
function deleteBac() {
  data = emptyData();
  ui.pass = null;
  ui.drafts = {};
  ui.confirmDelete = false;
  ui.drawer = null;
  ui.debrief = null;
  localStorage.removeItem(PANEL_KEY);
  writeStore();
  render();
  toast('Bac supprimé');
}

function archiveBac() {
  const bac = currentBac();
  const now = new Date();
  const handed = bacTickets().filter((t) => t.status === 'open').map((t) => ({ ...t, status: 'handed' }));
  commit({ bacs: [{ ...bac, ended_on: today(now) }], tickets: handed }, { message: 'Bac archivé' });
}

// --- Le scan de l'outil (dans l'extension Chrome seulement) ---
// Rien ne se lance tout seul : le scan lit l'onglet actif quand tu cliques. Le texte lu passe par le même lecteur
// que le copier-coller ; rien ne sort du PC. L'adresse de la page du bac reste dans l'extension, jamais dans le code.

const EXT = typeof chrome !== 'undefined' && !!chrome.scripting;
/** Le panneau flottant posé sur la page de l'outil : une vue resserrée. */
const COMPACT = EXT && new URLSearchParams(location.search).has('compact');
const PAGE_KEY = 'bac-tickets-page';
/** « Mes tickets » s'arrête à 25 : pile 25 tickets lus, c'est sans doute la mauvaise page. */
const PAGE_CAP = 25;

const bacPage = () => localStorage.getItem(PAGE_KEY);
const webTab = (tab) => !!tab?.url && /^https?:/.test(tab.url);

async function followTab() {
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    return; // L'extension a été mise à jour : ce panneau-ci ne suit plus l'onglet.
  }
  ui.tab = tab ?? null;
  if (COMPACT && data && followPassToTab()) render();
  const kept = webTab(tab) ? await chrome.permissions.contains({ origins: [`${new URL(tab.url).origin}/*`] }).catch(() => ui.siteKept) : true;
  if (kept !== ui.siteKept) {
    ui.siteKept = kept;
    if (COMPACT && data) render();
  }
}

/** Autoriser ce site : le panneau revient tout seul après chaque changement de page. */
async function keepOnSite() {
  if (!webTab(ui.tab)) return;
  if (await chrome.permissions.request({ origins: [`${new URL(ui.tab.url).origin}/*`] })) {
    ui.siteKept = true;
    toast('Le bac restera sur ce site');
    render();
  }
}

const openFull = () => chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });

function saveBacPage() {
  if (!webTab(ui.tab)) return toast('Ouvre d’abord la page de ton bac dans l’onglet actif');
  localStorage.setItem(PAGE_KEY, ui.tab.url);
  toast('Page de ton bac enregistrée');
  render();
}

/** full : tout le bac (ceux qui n'y sont plus sont signalés). inherited : reprise, chaque nouveau attend un tri. */
async function scanTab({ full = true, inherited = false, after } = {}) {
  const tab = ui.tab;
  if (!webTab(tab)) return toast('Ouvre d’abord la page de l’outil dans l’onglet actif');
  // La demande d'autorisation part tout de suite, pendant le clic : Chrome l'exige.
  const granted = await chrome.permissions.request({ origins: [`${new URL(tab.url).origin}/*`] });
  if (!granted) return toast('Sans ton autorisation sur ce site, le bac ne peut pas lire la page');
  let text = '';
  try {
    const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => document.body?.innerText ?? '' });
    text = frames.map((f) => f.result ?? '').join('\n');
  } catch {
    return toast('Cette page ne se laisse pas lire. Recharge-la, puis réessaie.');
  }
  const found = parseTicketList(text, new Date()).length;
  if (found === 0) return toast('Aucun ticket trouvé sur cette page');
  const go = () => {
    if (addTickets(text, full, inherited)) after?.();
  };
  const warn = [];
  if (full) {
    const page = bacPage();
    if (!page) warn.push('Tu n’as pas encore enregistré la page de ton bac.');
    else if (tab.url !== page) warn.push('Tu n’es pas sur la page de ton bac enregistrée.');
    if (found === PAGE_CAP) warn.push(`Pile ${PAGE_CAP} tickets lus : tu es peut-être sur « Mes tickets », limité à ${PAGE_CAP}.`);
  }
  if (warn.length === 0) return go();
  openModal(
    'Scan complet : vérifie la page',
    h('div', null, h('p', null, `${found} ticket${found > 1 ? 's' : ''} lu${found > 1 ? 's' : ''}. Ceux qui n’y sont pas seront signalés « Plus dans ton bac ».`), h('ul', { class: 'day-summary' }, warn.map((w) => h('li', null, w)))),
    h('button', { class: 'btn btn-signal', onclick: () => { document.getElementById('modal').close(); go(); } }, 'Scanner quand même'),
  );
}

// --- La vue du panneau flottant ---
// Une vue dessinée pour un panneau de 360 px : trois onglets (Maintenant, File, Bac), le temps dans un dock en bas,
// et la récupération du bac en un bouton, suivie du tri ticket par ticket.

const VIEWS = [
  ['now', 'Maintenant'],
  ['file', 'File'],
  ['bac', 'Bac'],
];

function panelView(now) {
  if (!currentBac()) {
    return [
      h(
        'div',
        { class: 'p-scroll' },
        h(
          'section',
          { class: 'p-empty' },
          h('h1', null, 'Pas encore de bac ici'),
          h('p', null, 'La première fois, ouvre le bac complet pour retrouver ton fichier de tickets. Le panneau le suit ensuite.'),
          h('button', { class: 'p-btn p-primary', onclick: openFull }, 'Ouvrir le bac complet'),
          h('button', { class: 'p-btn p-plain', onclick: createBac }, 'Créer un bac vide'),
        ),
      ),
      dock(now),
    ];
  }
  const forgot = forgotten(now);
  if (forgot) return [h('div', { class: 'p-scroll' }, forgottenView(forgot))];
  const mini = miniView(now);
  if (mini) return [mini];
  const groups = workQueue(bacTickets(), now, today(now), tz(), cutoff());
  if (ui.pass) return [passView(), dock(now)];
  const open = groups.reduce((n, g) => n + (g.key === 'ensuite' ? 0 : g.tickets.length), 0);
  return [
    h(
      'nav',
      { class: 'p-tabs', role: 'tablist', 'aria-label': 'Vues du bac' },
      VIEWS.map(([key, label]) =>
        h(
          'button',
          { role: 'tab', 'aria-selected': String(ui.view === key), class: ui.view === key ? 'on' : '', onclick: () => { ui.view = key; savePanel(); render(); } },
          label,
          key === 'file' && open ? h('span', { class: 'p-badge' }, String(open)) : null,
        ),
      ),
    ),
    h('div', { class: 'p-scroll', role: 'tabpanel' }, ui.view === 'file' ? fileView(groups, now) : ui.view === 'bac' ? bacView() : nowView(groups, now)),
    dock(now),
  ];
}

/** Un ticket en cours : le panneau se réduit à un bandeau. « Agrandir » vaut pour cette séance seulement. */
function miniView(now) {
  const session = openSession(data.activities, data.logs);
  const t = session ? ticketById(session.ticketId) : null;
  if (!t || t.status !== 'open' || ui.pass || ui.debrief === t.id || ui.big === session.sessionId || !openDay(data.activities)) return null;
  const current = currentActivity(data.activities);
  const paused = current && current.kind !== 'ticket';
  const asking = overrunBlock(now);
  const what = paused ? (current.kind === 'autre' && current.detail ? (OTHER_LABELS[current.detail] ?? ACTIVITY_LABELS.autre) : ACTIVITY_LABELS[current.kind]) : null;
  return h(
    'section',
    { class: `p-dock p-mini-bar state-${current?.kind ?? 'mort'}`, 'aria-label': 'Ticket en cours' },
    h(
      'div',
      { class: 'p-now' },
      h('span', { class: 'p-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'p-mini-num', title: t.label ?? null }, t.number),
      what ? h('span', { class: 'p-now-label' }, what) : null,
      paused
        ? h('span', { class: 'p-clock', 'data-since': current.started_at }, '0:00')
        : h('span', { class: 'p-clock', 'data-session': session.sessionId }, clock(sessionMinutes(data.activities, session.sessionId, now) * 60)),
      !paused && session.planned ? h('span', { class: 'p-mini-of' }, `/ ${session.planned} min`) : null,
      h('button', { class: 'p-end', onclick: () => { ui.big = session.sessionId; ui.view = 'now'; savePanel(); render(); } }, 'Agrandir'),
    ),
    asking,
    h(
      'div',
      { class: 'p-mini-actions' },
      h('button', { class: 'p-btn p-mini-go', onclick: () => { ui.debrief = t.id; ui.view = 'now'; render(); document.querySelector('.debrief textarea')?.focus(); } }, 'Terminer et débriefer'),
      h('button', { class: 'p-key', onclick: setAside }, 'De côté'),
    ),
    // La question propose déjà les mêmes états.
    asking ? null : activityKeys(current, session),
  );
}

/** Dit au cadre (content.js) la hauteur du bandeau ; null : taille normale. */
let sizeWatch = null;
function sendSize() {
  if (window.parent === window) return;
  const bar = document.querySelector('.p-mini-bar');
  const send = () => window.parent.postMessage({ bacHeight: bar ? bar.offsetHeight : null }, '*');
  sizeWatch?.disconnect();
  sizeWatch = null;
  if (bar) {
    sizeWatch = new ResizeObserver(send);
    sizeWatch.observe(bar);
  }
  send();
}

/** Une touche par activité, et le menu « Autre ». */
function activityKeys(current, session) {
  const key = (kind, text) =>
    h('button', { class: `p-key${current?.kind === kind ? ' on' : ''}`, 'aria-pressed': String(current?.kind === kind), onclick: () => (current?.kind === kind ? stopActivity() : switchTo(kind)) }, text);
  return [
    ui.otherOpen
      ? h('div', { class: 'p-other', role: 'menu' }, Object.entries(OTHER_LABELS).map(([k, v]) => h('button', { role: 'menuitem', onclick: () => switchTo('autre', k) }, v)))
      : null,
    h(
      'div',
      { class: 'p-keys' },
      session && !session.running
        ? h('button', { class: 'p-key resume', onclick: resumeSession }, 'Reprendre')
        : key('bac', 'Mon bac'),
      key('appel', 'Appel'),
      key('pause', 'Pause'),
      h('button', { class: `p-key other${current?.kind === 'autre' ? ' on' : ''}`, 'aria-expanded': String(ui.otherOpen), onclick: (e) => { e.stopPropagation(); ui.otherOpen = !ui.otherOpen; render(); } }, 'Autre'),
    ),
  ];
}

// Le temps : toujours visible en bas, une touche par activité.
function dock(now) {
  const day = currentBac() ? openDay(data.activities) : null;
  if (!day) {
    return h(
      'footer',
      { class: 'p-dock idle' },
      ui.undoDay ? h('button', { class: 'p-btn p-plain', onclick: undoFinishDay }, 'Rouvrir ma journée') : null,
      currentBac() ? h('button', { class: 'p-btn p-primary', onclick: startDay }, 'Commencer ma journée') : null,
    );
  }
  const current = currentActivity(data.activities);
  const session = openSession(data.activities, data.logs);
  const label = current
    ? current.kind === 'ticket'
      ? `Ticket ${ticketById(current.ticket_id)?.number ?? ''}`
      : current.kind === 'autre' && current.detail
        ? (OTHER_LABELS[current.detail] ?? ACTIVITY_LABELS.autre)
        : ACTIVITY_LABELS[current.kind]
    : 'Temps mort';
  const since = current ? current.started_at : idleSince(data.activities, day);
  return h(
    'footer',
    { class: `p-dock state-${current?.kind ?? 'mort'}` },
    h(
      'div',
      { class: 'p-now' },
      h('span', { class: 'p-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'p-now-label' }, label),
      h('span', { class: 'band-clock p-clock', 'data-since': since }, '0:00'),
      h('button', { class: 'p-end', onclick: finishDay, 'aria-label': 'Terminer ma journée' }, 'Fin de journée'),
    ),
    activityKeys(current, session),
  );
}

// Maintenant : le ticket en cours, ou le prochain. Rien d'autre.
function nowView(groups, now) {
  const session = openSession(data.activities, data.logs);
  const st = session ? ticketById(session.ticketId) : null;
  const toSort = groups.find((g) => g.key === 'verifier').tickets.length;
  const parts = [];
  // Des tickets repris attendent leur tri : un bandeau, qui ne cache jamais le ticket à prendre.
  if (toSort > 0 && !(st && st.status === 'open')) {
    parts.push(h('button', { class: 'p-strip', onclick: startPass }, h('span', null, `${toSort} ticket${toSort > 1 ? 's' : ''} à passer en revue`), h('strong', null, 'Passage')));
  }
  const gone = goneTickets().length;
  if (gone > 0 && !(st && st.status === 'open')) {
    parts.push(h('button', { class: 'p-strip', onclick: startPass }, h('span', null, `${gone} ticket${gone > 1 ? 's' : ''} plus dans ton bac`), h('strong', null, 'Dire pourquoi')));
  }
  if (st && st.status === 'open') parts.push(focusPanel(st, session, now));
  else if (!bacTickets().some((t) => t.status === 'open')) {
    parts.push(
      h(
        'section',
        { class: 'p-card tone-calm' },
        h('p', { class: 'p-kicker' }, 'Ton bac est vide'),
        h('h1', { class: 'p-title' }, 'Récupère ton bac'),
        h('p', { class: 'p-text' }, 'Va sur la page de ton bac dans l’outil, puis récupère-le d’un clic.'),
        h('button', { class: 'p-btn p-primary', onclick: () => scanTab({ full: true, inherited: true, after: startPass }) }, 'Récupérer mon bac'),
      ),
    );
  } else {
    const next = ORDER_FOR_NEXT.map((k) => groups.find((g) => g.key === k)).find((g) => g.tickets.length > 0);
    if (!next && toSort > 0) {
      // Rien d'autre à prendre : le bandeau de tri suffit.
    } else if (!next) {
      parts.push(h('section', { class: 'p-card tone-calm' }, h('p', { class: 'p-kicker' }, 'Prochain ticket'), h('h1', { class: 'p-title' }, 'Rien à prendre maintenant'), h('p', { class: 'p-text' }, 'Tes tickets ont tous une date de passage plus tard.')));
    } else {
      const t = next.tickets[0];
      parts.push(
        h(
          'section',
          { class: `p-card tone-${next.key}` },
          h('p', { class: 'p-kicker' }, 'Prochain · ', QUEUE_TITLES[next.key]),
          h('button', { class: 'p-ticket', onclick: () => openDrawer(t.id) }, ticketNumber(t.number, 'num p-num'), h('span', { class: 'p-label' }, t.label ?? 'Sans intitulé')),
          h('p', { class: `p-why why-${next.key}` }, reason(next.key, t, now)),
          t.next_action ? h('p', { class: 'p-text' }, h('b', null, 'Reste : '), t.next_action) : null,
          h(
            'div',
            { class: 'p-start' },
            h('div', { class: 'p-durations', role: 'radiogroup', 'aria-label': 'Durée de la séance' },
              [15, 30, 45].map((m) => h('button', { role: 'radio', 'aria-checked': String(ui.planned === m), class: ui.planned === m ? 'on' : '', onclick: () => { ui.planned = m; render(); } }, `${m}′`)),
            ),
            h('button', { class: 'p-btn p-primary', onclick: () => startTicket(t, ui.planned) }, 'Je m’y mets'),
          ),
        ),
      );
    }
  }
  parts.push(quickNote());
  return parts;
}

function focusPanel(t, session, now) {
  if (ui.debrief === t.id) {
    return h(
      'section',
      { class: 'p-card p-debrief' },
      h('p', { class: 'p-kicker' }, 'Débrief · ', t.number),
      debriefForm(t, { onCancel: () => { ui.debrief = null; render(); } }),
    );
  }
  return h(
    'section',
    { class: `p-card tone-focus${session.running ? '' : ' paused'}` },
    h('div', { class: 'p-focus-top' },
      h('p', { class: 'p-kicker' }, session.running ? 'En cours' : 'En pause'),
      h('button', { class: 'p-end', onclick: () => { ui.big = null; savePanel(); render(); } }, 'Réduire'),
    ),
    // Avant le reste : plus bas, le dock la cacherait.
    overrunBlock(now),
    h('button', { class: 'p-ticket', onclick: () => openDrawer(t.id) }, ticketNumber(t.number, 'num p-num'), h('span', { class: 'p-label' }, t.label ?? 'Sans intitulé')),
    h(
      'div',
      { class: 'p-timer' },
      h('span', { class: 'timer-value', 'data-session': session.sessionId }, clock(sessionMinutes(data.activities, session.sessionId, now) * 60)),
      session.planned ? h('span', { class: 'p-of' }, `/ ${session.planned} min`) : null,
    ),
    session.planned ? h('div', { class: 'timer-bar p-bar' }, h('span', { 'data-progress': session.sessionId, 'data-planned': session.planned })) : null,
    t.next_action ? h('p', { class: 'p-text' }, h('b', null, 'Reste : '), t.next_action) : null,
    h('button', { class: 'p-btn p-primary', onclick: () => { ui.debrief = t.id; render(); document.querySelector('.debrief textarea')?.focus(); } }, 'Terminer et débriefer'),
    h(
      'div',
      { class: 'p-row' },
      session.running ? h('button', { class: 'p-btn p-soft', onclick: () => switchTo('pause') }, 'Pause') : h('button', { class: 'p-btn p-soft', onclick: resumeSession }, 'Reprendre'),
      h('button', { class: 'p-btn p-soft', onclick: setAside }, 'De côté'),
      h('button', { class: 'p-btn p-soft', onclick: () => openDrawer(t.id) }, 'Fiche'),
    ),
  );
}

function quickNote() {
  const pending = data.requests.filter((r) => !r.done_at).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const input = h('input', { type: 'text', maxlength: 300, placeholder: 'On me demande…', 'aria-label': 'Noter ce qu’on te demande' });
  const add = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (text) commit({ requests: [{ id: uid(), text, ticket_id: null, done_at: null, created_at: new Date().toISOString() }] });
  };
  return h(
    'section',
    { class: 'p-notes' },
    h('form', { class: 'p-note-form', onsubmit: add }, input, h('button', { class: 'p-btn p-soft', type: 'submit' }, 'Noter')),
    pending.length
      ? h('ul', { class: 'p-requests' }, pending.map((r) => h('li', null, h('label', null, h('input', { type: 'checkbox', onchange: () => commit({ requests: [{ ...r, done_at: new Date().toISOString() }] }, { message: 'Fait' }) }), h('span', null, r.text)))))
      : null,
  );
}

// File : tous les tickets, groupe par groupe, une ligne chacun.
function fileView(groups, now) {
  const shown = groups.filter((g) => g.tickets.length > 0);
  if (shown.length === 0) return h('p', { class: 'p-muted p-pad' }, 'Aucun ticket. Va sur l’onglet Bac pour récupérer ton bac.');
  return shown.map((g) => {
    const rows = h('ul', { class: 'p-list' }, g.tickets.map((t) =>
      h('li', null, h('button', { class: 'p-line', onclick: () => openDrawer(t.id) },
        h('span', { class: 'p-line-top' }, h('span', { class: 'p-line-num' }, t.number), t.urgent ? h('span', { class: 'p-flag' }, 'Urgent') : null),
        h('span', { class: 'p-line-label' }, t.label ?? 'Sans intitulé'),
        h('span', { class: `p-line-why why-${g.key}` }, reason(g.key, t, now)),
      )),
    ));
    const head = h('span', { class: 'p-group-title' }, QUEUE_TITLES[g.key], h('span', { class: 'p-count' }, String(g.tickets.length)));
    if (g.key === 'ensuite' || g.key === 'absent') return h('details', { class: `p-group g-${g.key}` }, h('summary', null, head), rows);
    return h(
      'section',
      { class: `p-group g-${g.key}` },
      h('h2', null, head, g.key === 'verifier' ? h('button', { class: 'p-mini', onclick: startPass }, 'Passage') : null),
      rows,
    );
  });
}

// Bac : d'abord la récupération et le passage, puis le bac complet, et les réglages repliés.
function bacView() {
  const page = bacPage();
  const onPage = page && ui.tab?.url === page;
  const away = page && !onPage;
  const open = bacTickets().filter((t) => t.status === 'open');
  const pending = open.filter((t) => t.charge_unknown).length;
  const collect = () => scanTab({ full: true, inherited: true, after: startPass });
  return [
    h(
      'section',
      { class: 'p-card tone-calm' },
      h('p', { class: 'p-kicker' }, 'Ton bac'),
      h('h1', { class: 'p-big' }, String(open.length), h('span', { class: 'p-unit' }, ' ouverts')),
      h('p', { class: 'p-text' }, page ? (onPage ? 'Tu es sur la page de ton bac.' : 'Tu n’es pas sur la page de ton bac.') : 'Va sur la page de ton bac (filtrée pour tout afficher).'),
      page ? null : h('button', { class: 'p-btn p-soft', onclick: saveBacPage }, 'Cette page est la page de mon bac'),
      away ? h('button', { class: 'p-btn p-primary', onclick: () => chrome.tabs.update(ui.tab?.id, { url: page }) }, 'Aller à la page de mon bac') : null,
      h('button', { class: `p-btn ${away ? 'p-soft' : 'p-primary'}`, onclick: collect }, away ? 'Récupérer depuis cette page' : 'Récupérer mon bac'),
      open.length ? h('button', { class: 'p-btn p-soft', onclick: startPass }, pending ? `Passage du bac (${pending} à décider)` : 'Revoir mes tickets un par un') : null,
    ),
    ticketUrl() ? null : ticketUrlSetting(),
    ui.siteKept === false ? h('button', { class: 'p-btn p-soft', onclick: keepOnSite }, 'Garder le panneau en changeant de page') : null,
    h('button', { class: 'p-nav', onclick: openFull },
      h('b', null, 'Ouvrir le bac complet'),
      h('span', null, 'Rythme, passation et sauvegarde, dans un onglet')),
    bacSettings(page, onPage),
  ];
}

/** Ce qu'on règle une fois : replié, pour ne pas gêner au quotidien. */
function bacSettings(page, onPage) {
  return h(
    'details',
    { class: 'p-settings', open: Boolean(ui.settingsOpen), ontoggle: (e) => { if (e.target === e.currentTarget) ui.settingsOpen = e.currentTarget.open; } },
    h('summary', null, 'Réglages'),
    page
      ? h('div', { class: 'p-setting' },
          h('b', null, 'Page de ton bac'),
          h('p', { class: 'p-text' }, onPage ? 'C’est la page ouverte en ce moment.' : 'Une autre page est enregistrée.'),
          onPage ? null : h('button', { class: 'p-btn p-soft', onclick: saveBacPage }, 'Utiliser la page ouverte à la place'))
      : null,
    ticketUrl() ? h('div', { class: 'p-setting' }, h('b', null, 'Ouverture des tickets en un clic'), ticketUrlSetting()) : null,
    h('div', { class: 'p-setting' },
      ui.confirmDelete
        ? h('div', { class: 'p-confirm', role: 'group', 'aria-label': 'Confirmer la suppression' },
            h('p', null, 'Tout effacer ? Tickets, journal et temps. Ça ne se rattrape pas.'),
            h('div', { class: 'p-confirm-actions' },
              h('button', { class: 'p-btn p-danger', onclick: deleteBac }, 'Oui, supprimer'),
              h('button', { class: 'p-btn p-plain', onclick: () => { ui.confirmDelete = false; render(); } }, 'Annuler')))
        : h('button', { class: 'p-link p-link-danger', onclick: () => { ui.confirmDelete = true; render(); } }, 'Supprimer mon bac')),
  );
}

// --- Ouvrir un ticket d'un clic, comme le raccourci « tt » de Chrome ---
// L'adresse d'un ticket, avec %s à la place du numéro. Elle reste dans l'extension, jamais dans le code.

const TICKET_URL_KEY = 'bac-tickets-ticket-url';
const ticketUrl = () => localStorage.getItem(TICKET_URL_KEY);

function ticketUrlSetting({ folded = false } = {}) {
  const saved = ticketUrl();
  const input = h('input', { type: 'url', value: saved ?? '', placeholder: 'https://…/%s', 'aria-label': 'Adresse d’un ticket, %s à la place du numéro' });
  const save = (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (v && !v.includes('%s')) return toast('Mets %s à la place du numéro du ticket');
    if (v) localStorage.setItem(TICKET_URL_KEY, v);
    else localStorage.removeItem(TICKET_URL_KEY);
    toast(v ? 'Adresse des tickets enregistrée' : 'Adresse des tickets retirée');
    render();
  };
  return h(
    'details',
    { class: 'p-ticket-url', open: saved ? Boolean(ui.urlOpen) : !folded, ontoggle: (e) => { if (saved) ui.urlOpen = e.currentTarget.open; } },
    h('summary', null, saved ? 'C’est réglé. Changer l’adresse' : 'Ouvrir les tickets d’un clic : à régler'),
    h('p', { class: 'p-text' }, 'Ouvre un ticket dans l’onglet, puis « Apprendre de cette page ». Ou colle l’adresse de ton raccourci « tt » (Paramètres de Chrome, Moteurs de recherche), avec %s.'),
    h('button', { class: 'p-btn p-soft', onclick: learnTicketUrl }, 'Apprendre de cette page'),
    h('form', { class: 'p-note-form', onsubmit: save }, input, h('button', { class: 'p-btn p-soft', type: 'submit' }, 'OK')),
  );
}

/** L'onglet montre un ticket : son numéro dans l'adresse devient %s. */
function learnTicketUrl() {
  const url = ui.tab?.url ?? '';
  const known = bacTickets().map((t) => t.number).find((n) => url.includes(n));
  const number = known ?? /\d{11}/.exec(url)?.[0];
  if (!webTab(ui.tab) || !number) return toast('Ouvre d’abord un ticket dans l’onglet : son numéro doit être dans l’adresse');
  localStorage.setItem(TICKET_URL_KEY, url.replace(number, '%s'));
  toast('Adresse des tickets apprise');
  render();
}

async function openTicket(t) {
  const template = ticketUrl();
  if (!template) {
    if (!ui.pass) {
      ui.view = 'bac';
      savePanel();
      render();
    }
    return toast('Règle d’abord l’adresse des tickets : « Ouvrir les tickets d’un clic »');
  }
  const url = template.replace('%s', encodeURIComponent(t.number));
  // Le panneau doit pouvoir revenir sur la page du ticket : l'autorisation se demande pendant le clic.
  try { await chrome.permissions.request({ origins: [`${new URL(url).origin}/*`] }); } catch {}
  try {
    await chrome.tabs.update(ui.tab?.id, { url });
  } catch {
    // Après une mise à jour de l'extension, ce panneau-ci ne peut plus rien ouvrir.
    toast('Le bac a été mis à jour : recharge la page (F5)');
  }
}

// --- Le passage du bac : tous les tickets, pris en charge ou pas, urgent ou pas ---
// La page de l'outil change à chaque ticket ouvert et le panneau se recharge : le passage est retenu.

const PANEL_KEY = 'bac-tickets-panel';

function savePanel() {
  localStorage.setItem(PANEL_KEY, JSON.stringify({ view: ui.view, pass: ui.pass, drafts: ui.drafts, big: ui.big }));
}

function restorePanel() {
  try {
    const saved = JSON.parse(localStorage.getItem(PANEL_KEY) ?? 'null');
    if (saved?.view) ui.view = saved.view;
    if (saved?.pass) ui.pass = saved.pass;
    if (saved?.drafts) ui.drafts = saved.drafts;
    if (saved?.big) ui.big = saved.big;
  } catch {}
}

/** Le ticket que montre l'onglet, d'après l'adresse des tickets. */
function ticketInTab() {
  const template = ticketUrl();
  const url = ui.tab?.url;
  if (!template || !url) return null;
  const prefix = template.slice(0, template.indexOf('%s'));
  if (!url.startsWith(prefix)) return null;
  const rest = decodeURIComponent(url.slice(prefix.length));
  return bacTickets().find((t) => t.status === 'open' && !t.missing_since && rest.startsWith(t.number)) ?? null;
}

/** Le passage suit la page : un ticket ouvert dans l'outil, même sans le panneau, devient le ticket en cours. */
function followPassToTab() {
  if (!ui.pass) return false;
  // Pendant un changement de page, Chrome donne encore l'adresse d'avant : on attend la page chargée.
  if (ui.tab?.status !== 'complete' || ui.tab?.pendingUrl) return false;
  const t = ticketInTab();
  if (!t || t.id === ui.pass.current) return false;
  ui.pass.current = t.id;
  ui.showCurrent = true;
  savePanel();
  return true;
}

/** L'ordre du passage ne bouge pas pendant qu'on répond : du plus ancien au plus récent. */
function passTickets() {
  const opened = (t) => t.opened_at ?? numberDate(t.number, tz()) ?? t.created_at;
  return bacTickets()
    .filter((t) => t.status === 'open' && !t.missing_since)
    .sort((a, b) => opened(a).localeCompare(opened(b)) || a.number.localeCompare(b.number));
}

/** Les tickets absents du dernier scan : avant le passage, tu dis pourquoi chacun est parti. */
const goneTickets = () => bacTickets().filter((t) => t.status === 'open' && t.missing_since).sort((a, b) => a.number.localeCompare(b.number));

function startPass() {
  ui.goneUndo = null;
  const list = passTickets();
  ui.pass = { current: (list.find((t) => t.charge_unknown) ?? list[0])?.id ?? null };
  ui.view = 'now';
  savePanel();
  render();
}

function endPass() {
  ui.goneUndo = null;
  ui.pass = null;
  ui.view = 'now';
  savePanel();
  render();
}

function setCurrent(t, { open = true } = {}) {
  ui.pass.current = t.id;
  ui.showCurrent = true;
  savePanel();
  render();
  if (open) openTicket(t);
}

/** Le prochain ticket pas encore vu : plus bas dans la liste, sinon le premier sauté plus haut. */
function nextToSee(t) {
  const list = passTickets();
  const i = list.findIndex((x) => x.id === t.id);
  return [...list.slice(i + 1), ...list.slice(0, Math.max(0, i))].find((x) => x.charge_unknown) ?? null;
}

/** Ouvre le prochain ticket pas encore vu. S'il n'y en a plus, on reste. */
function goNext(t) {
  const next = nextToSee(t);
  if (next) setCurrent(next);
  else {
    savePanel();
    render();
  }
}

/** « Suivant » : le ticket vu sans « Aucune action » a déjà eu un traitement (le tien ou celui du collègue). */
function passNext(t) {
  const fresh = ticketById(t.id);
  if (fresh.charge_unknown) commit({ tickets: [{ ...fresh, charge_unknown: false, taken_at: fresh.taken_at ?? new Date().toISOString() }] }, { quiet: true });
  goNext(t);
}

/** « Aucune action » : rien n'a été fait sur ce ticket, par personne. Il part dans « À prendre en charge ». Un second clic l'annule. */
function toggleNoAction(t) {
  const fresh = ticketById(t.id);
  const none = !fresh.charge_unknown && !fresh.taken_at;
  if (none) {
    commit({ tickets: [{ ...fresh, charge_unknown: true }] });
    return;
  }
  commit({ tickets: [{ ...fresh, charge_unknown: false, taken_at: null }] }, { quiet: true });
  goNext(t);
}

/** « Action rapide » : le débrief classique, déplié sous le ticket. Le brouillon survit au rechargement de la page. */
function openQuick(t) {
  ui.drafts[t.id] = {};
  ui.showCurrent = true;
  savePanel();
  render();
  document.querySelector('.p-quick textarea')?.focus({ preventScroll: true });
}

function closeQuick(t) {
  delete ui.drafts[t.id];
  savePanel();
  render();
}

function submitQuick(t, input) {
  // Le suivant se cherche avant : un ticket clôturé sort de la liste.
  const list = passTickets();
  const i = list.findIndex((x) => x.id === t.id);
  const next = nextToSee(t);
  delete ui.drafts[t.id];
  applyDebrief(ticketById(t.id), input, { quiet: true });
  if (next) return setCurrent(next);
  if (input.waiting === 'closed') ui.pass.current = (list[i + 1] ?? list[i - 1])?.id ?? null;
  savePanel();
  render();
}

function toggleUrgent(t) {
  const fresh = ticketById(t.id);
  // Le panneau se redessine tout de suite : « Urgent » répond au premier clic.
  commit({ tickets: [{ ...fresh, urgent: !fresh.urgent }] });
}

/** Le ticket en cours devient le premier visible, juste sous l'en-tête du passage qui reste collé en haut. */
function showCurrentRow(scroller) {
  const row = scroller?.querySelector('.p-pass-row.current');
  if (!row) return;
  const head = scroller.querySelector('.p-pass-head');
  const gap = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  scroller.scrollTop += gap - (head?.offsetHeight ?? 0) - 6;
}

// Au chargement, la mise en page du panneau peut encore bouger (styles, taille du cadre) : le ticket en cours
// est replacé à chaque changement, deux secondes durant, tant que tu ne fais pas défiler toi-même.
const PIN_MS = 2000;
const pinning = () => Date.now() < (ui.pinUntil ?? 0);

function pinCurrent(scroller) {
  if (!scroller) return;
  showCurrentRow(scroller);
  const again = () => { if (pinning() && scroller.isConnected) showCurrentRow(scroller); };
  const watch = new ResizeObserver(again);
  watch.observe(scroller);
  const list = scroller.querySelector('.p-pass-list');
  if (list) watch.observe(list);
  setTimeout(() => watch.disconnect(), PIN_MS + 100);
  requestAnimationFrame(() => requestAnimationFrame(again));
  const stop = () => { ui.pinUntil = 0; };
  for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) scroller.addEventListener(ev, stop, { once: true, passive: true });
}

/** Pourquoi le ticket n'est plus dans le bac. left_at : s'il revient dans un scan, il se rouvre tout seul. */
function answerGone(t, why) {
  const before = { ...ticketById(t.id) };
  const known = new Set(data.logs.map((l) => l.id));
  if (goneTickets().length === 1) ui.showCurrent = true;
  if (why === 'mine') {
    ui.goneUndo = { before, logId: null, text: `${t.number} : encore à toi` };
    commit({ tickets: [{ ...before, missing_since: null }] });
    return;
  }
  const closed = why === 'closed';
  const text = `${t.number} : ${closed ? 'clôturé' : 'passation / escalade'}`;
  ui.goneUndo = { before, logId: null, text };
  const over = { missing_since: null, left_at: new Date().toISOString(), ...(closed ? {} : { status: 'handed', next_touch_at: null }) };
  applyDebrief(before, { done: closed ? 'Clôturé' : 'Passation / escalade', remaining: closed ? '' : before.next_action ?? '', waiting: closed ? 'closed' : 'collegue', touch: 'tomorrow' }, { quiet: true, over, message: '' });
  ui.goneUndo.logId = data.logs.find((l) => !known.has(l.id))?.id ?? null;
  render();
}

function undoGone() {
  const { before, logId } = ui.goneUndo;
  ui.goneUndo = null;
  data.logs = data.logs.filter((l) => l.id !== logId);
  commit({ tickets: [{ left_at: null, ...before }] }, { message: `${before.number} : réponse annulée` });
}

const goneUndoLine = () => ui.goneUndo
  ? h('p', { class: 'p-gone-undo' }, h('span', null, ui.goneUndo.text), h('button', { class: 'p-link', onclick: undoGone }, 'Annuler'))
  : null;

function goneView(gone) {
  const n = gone.length;
  return h(
    'div',
    { class: 'p-scroll p-pass' },
    h(
      'header',
      { class: 'p-pass-head' },
      h('div', null, h('strong', null, 'Plus dans ton bac'), h('span', null, ` · ${n} à préciser`)),
      h('button', { class: 'p-btn p-plain p-btn-small', onclick: () => { ui.pass.later = true; ui.goneUndo = null; ui.showCurrent = true; savePanel(); render(); } }, 'Plus tard'),
    ),
    h('p', { class: 'p-muted p-pass-help' }, `${n > 1 ? 'Ces tickets ont disparu' : 'Ce ticket a disparu'} de ton bac. Dis pourquoi, puis le passage commence.`),
    ticketUrl() ? null : ticketUrlSetting({ folded: true }),
    goneUndoLine(),
    h('ul', { class: 'p-pass-list' }, gone.map((t) => {
      const last = logsOf(t.id).find((l) => l.done && l.done !== SET_ASIDE);
      return h('li', { class: 'p-pass-row p-gone-row' },
        h('button', { class: 'p-pass-open', onclick: () => openTicket(t), title: 'Ouvrir ce ticket dans l’onglet' },
          h('span', { class: 'p-line-num' }, t.number),
          h('span', { class: 'p-line-label' }, t.label ?? 'Sans intitulé'),
          last ? h('span', { class: 'p-line-label' }, `Dernière fois : ${last.done}`) : null,
        ),
        h('div', { class: 'p-gone-actions', role: 'group', 'aria-label': `Pourquoi ${t.number} n’est plus dans ton bac` },
          h('button', { class: 'p-btn p-soft p-btn-small', onclick: () => answerGone(t, 'closed') }, 'Clôturé'),
          h('button', { class: 'p-btn p-soft p-btn-small', onclick: () => answerGone(t, 'handed') }, 'Passation / escalade'),
          h('button', { class: 'p-link', onclick: () => answerGone(t, 'mine') }, 'Encore à moi'),
        ),
      );
    })),
  );
}

function passView() {
  const gone = goneTickets();
  if (gone.length && !ui.pass.later) return goneView(gone);
  const list = passTickets();
  const seen = list.filter((t) => !t.charge_unknown).length;
  const none = list.filter((t) => !t.charge_unknown && !t.taken_at).length;
  const urgent = list.filter((t) => t.urgent).length;
  const done = seen === list.length;
  const current = list.find((t) => t.id === ui.pass?.current) ?? null;
  const last = current && !nextToSee(current);
  const quick = current && ui.drafts[current.id];
  return h(
    'div',
    { class: 'p-scroll p-pass' },
    h(
      'header',
      { class: 'p-pass-head' },
      h('div', null, h('strong', null, 'Passage du bac'), h('span', null, ` · ${seen} / ${list.length}`)),
      h('div', { class: 'p-pass-nav' },
        !done && current && !quick ? h('button', { class: 'p-btn p-primary p-btn-small', onclick: () => passNext(current) }, last ? 'Terminer' : 'Suivant') : null,
        h('button', { class: `p-btn ${done ? 'p-primary' : 'p-plain'} p-btn-small`, onclick: endPass }, done ? 'Voir ma file' : 'Arrêter'),
      ),
    ),
    h('div', { class: 'p-progress', role: 'progressbar', 'aria-label': 'Tickets vus', 'aria-valuemin': 0, 'aria-valuemax': list.length, 'aria-valuenow': seen }, h('span', { style: `width:${list.length ? (seen / list.length) * 100 : 0}%` })),
    goneUndoLine(),
    ticketUrl() ? null : ticketUrlSetting({ folded: true }),
    done
      ? h('p', { class: 'p-pass-done' }, `C’est fait : ${none} sans aucune action, ${urgent} urgent${urgent > 1 ? 's' : ''}. La file est triée.`)
      : h('p', { class: 'p-muted p-pass-help' }, 'Ouvre chaque ticket. Rien n’a été fait dessus, même par le collègue : « Aucune action ». Tu fais quelque chose dessus : « Action rapide ». Sinon : « Suivant ».'),
    h(
      'ul',
      { class: 'p-pass-list' },
      list.map((t) => {
        const noAction = !t.charge_unknown && !t.taken_at;
        const isCurrent = current?.id === t.id;
        return h(
          'li',
          { class: `p-pass-row${isCurrent ? ' current' : ''}${t.urgent ? ' is-urgent' : ''}${t.charge_unknown ? '' : ' is-seen'}` },
          h('button', { class: 'p-pass-open', onclick: () => setCurrent(t), title: 'Ouvrir ce ticket dans l’onglet' },
            h('span', { class: 'p-line-num' }, t.number),
            h('span', { class: 'p-line-label' }, t.label ?? 'Sans intitulé'),
          ),
          h(
            'div',
            { class: 'p-pass-actions' },
            isCurrent && quick ? null : h('button', { class: `p-tag p-noaction${noAction ? ' on' : ''}`, 'aria-pressed': String(noAction), onclick: () => toggleNoAction(t) }, 'Aucune action'),
            h('button', { class: `p-tag p-urgent${t.urgent ? ' on' : ''}`, 'aria-pressed': String(!!t.urgent), onclick: () => toggleUrgent(t) }, 'Urgent'),
          ),
          !isCurrent ? null : quick
            ? h('div', { class: 'p-quick p-debrief' }, debriefForm(t, {
              draft: quick,
              onDraft: (draft) => { ui.drafts[t.id] = draft; savePanel(); },
              onSubmit: (input) => submitQuick(t, input),
              submitLabel: last ? 'Valider' : 'Valider et suivant',
              onCancel: () => closeQuick(t),
            }))
            : h('button', { class: 'p-btn p-soft p-btn-small p-quick-open', onclick: () => openQuick(t) }, 'Action rapide'),
        );
      }),
    ),
  );
}

// --- Les textes ---

function whenText(iso) {
  const day = localDate(iso, tz());
  const t = today();
  const hour = formatHour(localTime(iso, tz()));
  if (day === t) return `aujourd’hui ${hour}`;
  if (day === addDays(t, 1)) return `demain ${hour}`;
  if (day === addDays(t, -1)) return `hier ${hour}`;
  return `${formatDayShort(day)} ${hour}`;
}

function staleText(s) {
  if (s.neverTouched) return `Jamais touché, ouvert il y a ${Math.floor(s.ageDays)} j`;
  const idle = Math.floor(s.idleDays);
  return idle >= 1 ? `${idle} j sans mise à jour` : `Vieux de ${Math.floor(s.ageDays)} j`;
}

const takeChargeShort = (c) => (c.daysLeft < 0 ? 'Prise en charge en retard' : `Prise en charge : J-${c.daysLeft}`);

function takeChargeText(c) {
  const day = formatDayShort(localDate(c.due, tz()));
  if (c.daysLeft < 0) return `Prise en charge en retard de ${-c.daysLeft} j ouvré${c.daysLeft < -1 ? 's' : ''} (échéance ${day})`;
  if (c.daysLeft === 0) return `Prise en charge à faire aujourd’hui`;
  return `Prise en charge avant ${day} (${c.daysLeft} j ouvré${c.daysLeft > 1 ? 's' : ''})`;
}

/** La raison en une ligne : pourquoi ce ticket est à cette place. */
function reason(key, t, now) {
  switch (key) {
    case 'urgent':
      return t.next_touch_at ? `Urgent, prévu ${whenText(t.next_touch_at)}` : 'Marqué urgent, pas encore renseigné';
    case 'verifier': {
      const due = localDate(takeChargeDue(t, tz()), tz());
      const late = due < today(now);
      return `${late ? 'Délai des 5 jours dépassé' : 'Délai des 5 jours'} : ${formatDayShort(due)}`;
    }
    case 'priseEnCharge':
      return takeChargeText(takeCharge(t, today(now), tz()));
    case 'traine':
      return staleText(staleness(t, now));
    case 'retard':
      return `Prévu il y a ${lateBy(t.next_touch_at, now)}`;
    case 'mouvement':
      return `Mis à jour dans l’outil il y a ${lateBy(t.tool_updated_at, now)}`;
    case 'aujourdhui':
      return `À revoir ${whenText(t.next_touch_at)}`;
    case 'cloturer':
      return 'Il ne reste qu’à le clôturer';
    case 'absent':
      return `Absent de ta copie depuis ${lateBy(t.missing_since, now)}`;
    case 'trier':
      return `Arrivé il y a ${lateBy(t.opened_at ?? t.created_at, now)}`;
    default:
      return t.next_touch_at ? `À revoir ${whenText(t.next_touch_at)}` : '';
  }
}

const waitingChip = (t) => h('span', { class: `chip wait-${t.waiting_on}` }, `Attente : ${WAITING_LABELS[t.waiting_on]}`);

// --- L'écran ---

function render() {
  const app = document.getElementById('app');
  const now = new Date();
  if (COMPACT) {
    document.body.classList.add('compact');
    // Tout est redessiné : la liste garde sa place, sauf quand le passage doit montrer le ticket ouvert.
    const kept = app.querySelector('.p-scroll')?.scrollTop ?? 0;
    if (ui.showCurrent) ui.pinUntil = Date.now() + PIN_MS;
    ui.showCurrent = false;
    app.replaceChildren(...panelView(now));
    const scroller = app.querySelector('.p-scroll');
    if (ui.pass && pinning()) pinCurrent(scroller);
    else if (scroller) scroller.scrollTop = kept;
    document.body.classList.toggle('mini', !!app.querySelector('.p-mini-bar'));
    sendSize();
    if (ui.drawer) renderDrawer();
    return tick();
  }
  const forgot = forgotten(now);
  if (forgot) {
    app.replaceChildren(h('main', { id: 'main', class: 'main' }, forgottenView(forgot)));
    return;
  }
  app.replaceChildren(band(now), h('div', { class: 'layout' }, h('main', { id: 'main', class: 'main' }, mainColumn(now)), h('aside', { class: 'side' }, sideColumn(now))));
  if (ui.drawer) renderDrawer();
  tick();
}

function band(now) {
  const day = openDay(data.activities);
  const current = currentActivity(data.activities);
  const session = openSession(data.activities, data.logs);
  const brand = h('div', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '', width: 28, height: 28 }), h('div', null, h('strong', null, 'Bac de tickets'), h('span', null, formatDayShort(today(now)))));
  if (!day) {
    return h('header', { class: 'band' }, brand, h('div', { class: 'band-state' }, h('span', { class: 'band-idle' }, 'Journée pas commencée')), h('div', { class: 'band-actions' }, ui.undoDay ? h('button', { class: 'btn btn-ghost', onclick: undoFinishDay }, 'Rouvrir ma journée') : null, h('button', { class: 'btn btn-signal', onclick: startDay }, 'Je commence ma journée')));
  }
  const label = current
    ? current.kind === 'ticket'
      ? `Ticket ${ticketById(current.ticket_id)?.number ?? ''}`
      : current.kind === 'autre' && current.detail
        ? (OTHER_LABELS[current.detail] ?? ACTIVITY_LABELS.autre)
        : ACTIVITY_LABELS[current.kind]
    : 'Temps mort';
  const since = current ? current.started_at : idleSince(data.activities, day);
  const pick = (kind, text) =>
    h('button', { class: `pill${current?.kind === kind ? ' on' : ''}`, 'aria-pressed': String(current?.kind === kind), onclick: () => (current?.kind === kind ? stopActivity() : switchTo(kind)) }, text);
  const other = h(
    'div',
    { class: 'other' },
    h('button', { class: `pill${current?.kind === 'autre' ? ' on' : ''}`, 'aria-expanded': String(ui.otherOpen), onclick: () => { ui.otherOpen = !ui.otherOpen; render(); } }, 'Autre…'),
    ui.otherOpen
      ? h('div', { class: 'menu', role: 'menu' }, Object.entries(OTHER_LABELS).map(([k, v]) => h('button', { role: 'menuitem', onclick: () => switchTo('autre', k) }, v)))
      : null,
  );
  const totals = dayTotals(data.activities, day, now);
  const segs = ['ticket', 'bac', 'appel', 'autre', 'pause', 'mort'];
  const names = { ...ACTIVITY_LABELS, mort: 'Temps mort' };
  return h(
    'header',
    { class: `band state-${current?.kind ?? 'mort'}` },
    brand,
    h('div', { class: 'band-state' }, h('span', { class: 'band-label' }, label), h('span', { class: 'band-clock', 'data-since': since }, '0:00')),
    h(
      'div',
      { class: 'band-actions' },
      session && !session.running ? h('button', { class: 'pill resume', onclick: resumeSession }, `Reprendre ${ticketById(session.ticketId)?.number ?? ''}`) : null,
      pick('bac', 'Gestion du bac'),
      pick('appel', 'Appel'),
      pick('pause', 'Pause'),
      other,
      current ? h('button', { class: 'pill ghost', onclick: stopActivity }, 'Rien en cours') : null,
      h('button', { class: 'pill end', onclick: finishDay }, '■ Terminer ma journée'),
    ),
    h(
      'div',
      { class: 'daybar', role: 'img', 'aria-label': `Journée : ${segs.map((k) => `${names[k]} ${formatDuration(totals[k])}`).join(', ')}` },
      h('div', { class: 'daybar-track' }, segs.map((k) => (totals[k] >= 0.5 ? h('span', { class: `seg seg-${k}`, style: `flex-grow:${totals[k]}`, title: `${names[k]} : ${formatDuration(totals[k])}` }) : null))),
      h('div', { class: 'daybar-legend' }, segs.filter((k) => totals[k] >= 0.5).map((k) => h('span', null, h('i', { class: `dot seg-${k}` }), `${names[k]} ${formatDuration(totals[k])}`))),
    ),
  );
}

function mainColumn(now) {
  const bac = currentBac();
  if (!bac) {
    return h('section', { class: 'hero empty' }, h('h1', null, 'Pas de bac en cours'), h('p', null, 'Un bac regroupe les tickets qui te sont attribués, jusqu’à la passation.'), h('button', { class: 'btn btn-signal', onclick: createBac }, 'Créer le bac'));
  }
  const tickets = bacTickets();
  const groups = workQueue(tickets, now, today(now), tz(), cutoff());
  const open = tickets.filter((t) => t.status === 'open');
  const count = (k) => groups.find((g) => g.key === k).tickets.length;
  return [
    hero(now, groups),
    h(
      'section',
      { class: 'tiles', 'aria-label': 'Le bac en chiffres' },
      tile('Ouverts', open.length),
      tile('À prendre en charge', count('priseEnCharge'), count('priseEnCharge') ? 'bad' : 'ok'),
      tile('Qui traînent', count('traine'), count('traine') ? 'warn' : 'ok'),
      tile('Plus de 48 h', count('retard'), count('retard') ? 'bad' : 'ok'),
      tile('À revoir demain', dueNextWorkday(tickets, today(now), tz(), cutoff())),
    ),
    groups.filter((g) => g.tickets.length > 0).map((g) => queueGroup(g, now)),
    open.length === 0 ? h('p', { class: 'muted center' }, 'Aucun ticket ouvert. Colle ta liste de tickets dans « Ajouter des tickets ».') : null,
  ];
}

function tile(label, value, tone = '') {
  return h('div', { class: `tile ${tone}` }, h('span', { class: 'tile-value' }, String(value)), h('span', { class: 'tile-label' }, label));
}

const ORDER_FOR_NEXT = ['urgent', 'priseEnCharge', 'traine', 'retard', 'mouvement', 'aujourdhui', 'cloturer', 'trier'];

function hero(now, groups) {
  const session = openSession(data.activities, data.logs);
  const sessionTicket = session ? ticketById(session.ticketId) : null;
  if (sessionTicket && sessionTicket.status === 'open') return focusCard(sessionTicket, session, now);
  const toSort = groups.find((g) => g.key === 'verifier').tickets.length;
  if (toSort > 0 && groups.find((g) => g.key === 'urgent').tickets.length === 0) {
    return h(
      'section',
      { class: 'hero next-verifier', 'aria-labelledby': 'hero-title' },
      h('p', { class: 'kicker' }, 'Bac repris'),
      h('h1', { id: 'hero-title' }, `${toSort} ticket${toSort > 1 ? 's' : ''} à trier`),
      h('p', null, 'Pour chacun, dans la liste juste en dessous : quelqu’un a-t-il déjà vraiment agi ? Réponds oui ou non. Les échéances les plus proches sont en haut.'),
    );
  }
  const next = ORDER_FOR_NEXT.map((k) => groups.find((g) => g.key === k)).find((g) => g.tickets.length > 0);
  if (!next) {
    return h('section', { class: 'hero calm' }, h('p', { class: 'kicker' }, 'Prochain ticket'), h('h1', null, 'Rien à prendre maintenant'), h('p', null, 'Tous tes tickets ont une date de passage plus tard. Note ce qu’on te demande, ou ajoute des tickets.'));
  }
  const t = next.tickets[0];
  const last = logsOf(t.id).find((l) => l.done && l.done !== SET_ASIDE);
  return h(
    'section',
    { class: `hero next-${next.key}`, 'aria-labelledby': 'hero-title' },
    h('p', { class: 'kicker' }, 'Prochain ticket · ', QUEUE_TITLES[next.key]),
    h('h1', { id: 'hero-title' }, ticketNumber(t.number, 'num num-hero')),
    h('p', { class: 'hero-label' }, t.label ?? 'Sans intitulé'),
    h('p', { class: 'hero-why' }, reason(next.key, t, now)),
    t.next_action ? h('p', { class: 'hero-line' }, h('b', null, 'Reste à faire : '), t.next_action) : null,
    last ? h('p', { class: 'hero-line' }, h('b', null, 'Dernière fois : '), last.done) : null,
    h('div', { class: 'hero-actions' }, plannedPicker(), h('button', { class: 'btn btn-signal', onclick: () => startTicket(t, ui.planned) }, 'Je m’y mets'), h('button', { class: 'btn btn-quiet', onclick: () => openDrawer(t.id) }, 'Voir la fiche')),
  );
}

function plannedPicker() {
  return h(
    'div',
    { class: 'seg-pick', role: 'radiogroup', 'aria-label': 'Durée de la séance' },
    [15, 30, 45].map((m) =>
      h('button', { role: 'radio', 'aria-checked': String(ui.planned === m), class: ui.planned === m ? 'on' : '', onclick: () => { ui.planned = m; render(); } }, `${m} min`),
    ),
  );
}

function focusCard(t, session, now) {
  const last = logsOf(t.id).find((l) => l.done && l.done !== SET_ASIDE);
  const debriefing = ui.debrief === t.id;
  return h(
    'section',
    { class: `hero focus${session.running ? '' : ' paused'}`, 'aria-labelledby': 'hero-title' },
    h('p', { class: 'kicker' }, session.running ? 'En cours' : 'Séance en pause'),
    h('h1', { id: 'hero-title' }, ticketNumber(t.number, 'num num-hero')),
    h('p', { class: 'hero-label' }, t.label ?? 'Sans intitulé'),
    t.next_action ? h('p', { class: 'hero-line' }, h('b', null, 'Reste à faire : '), t.next_action) : null,
    last ? h('p', { class: 'hero-line' }, h('b', null, 'Dernière fois : '), last.done) : null,
    h(
      'div',
      { class: 'timer' },
      h('span', { class: 'timer-value', 'data-session': session.sessionId }, clock(sessionMinutes(data.activities, session.sessionId, now) * 60)),
      session.planned ? h('span', { class: 'timer-of' }, `sur ${session.planned} min`) : null,
      session.planned ? h('div', { class: 'timer-bar' }, h('span', { 'data-progress': session.sessionId, 'data-planned': session.planned })) : null,
    ),
    debriefing ? null : overrunBlock(now),
    debriefing
      ? debriefForm(t, { onCancel: () => { ui.debrief = null; render(); } })
      : h(
          'div',
          { class: 'hero-actions' },
          h('button', { class: 'btn btn-signal', onclick: () => { ui.debrief = t.id; render(); document.querySelector('.debrief textarea')?.focus(); } }, 'Terminer et débriefer'),
          session.running ? h('button', { class: 'btn btn-quiet', onclick: () => switchTo('pause') }, 'Pause') : h('button', { class: 'btn btn-quiet', onclick: resumeSession }, 'Reprendre'),
          h('button', { class: 'btn btn-quiet', onclick: setAside }, 'Mettre de côté'),
          h('button', { class: 'btn btn-quiet', onclick: () => openDrawer(t.id) }, 'Fiche et notes'),
        ),
  );
}

const MONTH = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const FULL_DAY = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const HOURS = ['09:00', '11:00', '14:00', '16:00'];

/** Le jour et l'heure de passage, dans la page : deux semaines à la fois, et l'heure par quarts d'heure. La valeur est dans data-at. */
function whenPicker(value, onChange) {
  let [day, time] = value.split('T');
  const box = h('div', { class: 'when-pick', role: 'group', 'aria-label': 'Jour et heure de passage', hidden: true });
  const monday = (d) => addDays(d, 1 - isoWeekday(d));
  const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const toTime = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  const nowDay = () => localDate(new Date(), tz());
  // Le premier quart d'heure à venir aujourd'hui ; les autres jours, toute la journée est libre.
  const floor = () => (day === nowDay() ? Math.min(1425, Math.ceil((minutes(localTime(new Date(), tz())) + 1) / 15) * 15) : 0);
  let from = monday(day);
  if (from > monday(nowDay()) && addDays(from, -7) === monday(nowDay())) from = monday(nowDay());

  function pick(nextDay, nextMinutes, key) {
    day = nextDay;
    time = toTime(Math.min(1425, Math.max(floor(), nextMinutes)));
    draw(key);
    onChange();
  }
  function move(days, key) {
    from = addDays(from, days);
    draw(key);
  }
  function draw(key) {
    box.dataset.at = `${day}T${time}`;
    const first = nowDay();
    const least = floor();
    const at = minutes(time);
    const step = (label, delta, name) => h('button', { type: 'button', class: 'wp-round', 'data-key': name, 'aria-label': name, disabled: delta < 0 ? at <= least : at >= 1425, onclick: () => pick(day, at + delta, name) }, label);
    box.replaceChildren(
      h('div', { class: 'wp-head' },
        h('button', { type: 'button', class: 'wp-round', 'data-key': 'prev', 'aria-label': 'Semaines précédentes', disabled: from <= monday(first), onclick: () => move(-14, 'prev') }, '‹'),
        h('strong', null, MONTH.format(new Date(`${addDays(from, 6)}T12:00:00Z`))),
        h('button', { type: 'button', class: 'wp-round', 'data-key': 'next', 'aria-label': 'Semaines suivantes', onclick: () => move(14, 'next') }, '›'),
      ),
      h('div', { class: 'wp-days' },
        ['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d) => h('span', { 'aria-hidden': 'true' }, d)),
        Array.from({ length: 14 }, (_, i) => addDays(from, i)).map((d) =>
          h('button', {
            type: 'button',
            class: `wp-day${d === day ? ' on' : ''}${d === first ? ' today' : ''}${isoWeekday(d) > 5 ? ' off' : ''}`,
            'data-key': d,
            'aria-label': FULL_DAY.format(new Date(`${d}T12:00:00Z`)),
            'aria-pressed': String(d === day),
            disabled: d < first,
            onclick: () => pick(d, at, d),
          }, String(Number(d.slice(8)))),
        ),
      ),
      h('div', { class: 'wp-time' }, step('−', -15, 'Un quart d’heure plus tôt'), h('strong', { 'aria-live': 'polite' }, formatHour(time)), step('+', 15, 'Un quart d’heure plus tard'),
        HOURS.map((t) => h('button', { type: 'button', class: `wp-hour${t === time ? ' on' : ''}`, 'data-key': t, 'aria-pressed': String(t === time), disabled: minutes(t) < least, onclick: () => pick(day, minutes(t), t) }, formatHour(t))),
      ),
    );
    if (key) box.querySelector(`[data-key="${key}"]:not(:disabled)`)?.focus({ preventScroll: true });
  }
  draw();
  return box;
}

/** Une saisie est en cours : on ne redessine pas l'écran sous les doigts. */
function typing() {
  const a = document.activeElement;
  return !!a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || !!a.closest('.when-pick'));
}

/** draft / onDraft : la saisie en cours, rendue à chaque frappe pour survivre à un nouveau dessin. */
function debriefForm(t, { onCancel, title, draft = {}, onDraft, onSubmit, submitLabel = 'Valider' } = {}) {
  const name = `w-${t.id}`;
  const when = `t-${t.id}`;
  const picker = whenPicker(draft.at || `${addDays(today(), 1)}T09:00`, () => onDraft?.(read()));
  const form = h(
    'form',
    { class: 'debrief', onsubmit: (e) => { e.preventDefault(); submit(); }, oninput: () => onDraft?.(read()) },
    title ? h('h3', null, title) : null,
    h('label', null, h('span', null, 'Ce que j’ai fait'), h('textarea', { name: 'done', rows: 2, maxlength: 300 }, draft.done ?? '')),
    h('label', null, h('span', null, 'Ce qu’il reste à faire'), h('textarea', { name: 'remaining', rows: 2, maxlength: 300 }, draft.remaining ?? t.next_action ?? '')),
    h(
      'fieldset',
      null,
      h('legend', null, 'Qui doit agir ?'),
      h('div', { class: 'chips' }, [...Object.entries(WAITING_LABELS), ['closed', 'Clôturé']].map(([k, v]) =>
        h('label', { class: `choice${k === 'closed' ? ' choice-closed' : ''}` }, h('input', { type: 'radio', name, value: k, checked: k === (draft.waiting ?? t.waiting_on ?? 'moi'), onchange: sync }), h('span', null, v)),
      )),
    ),
    h(
      'fieldset',
      { class: 'when' },
      h('legend', null, 'Quand repasser ? Jamais au-delà de 48 h ouvrées.'),
      h('div', { class: 'chips' }, [...Object.entries(TOUCH_LABELS), ['other', 'Autre…']].map(([k, v]) =>
        h('label', { class: 'choice' }, h('input', { type: 'radio', name: when, value: k, checked: k === (draft.touch ?? 'tomorrow'), onchange: sync }), h('span', null, v)),
      )),
      picker,
    ),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-signal', type: 'submit' }, submitLabel), onCancel ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: onCancel }, 'Annuler') : null),
  );
  function sync() {
    const closed = form.querySelector(`input[name="${name}"]:checked`)?.value === 'closed';
    form.querySelector('.when').hidden = closed;
    const other = form.querySelector(`input[name="${when}"]:checked`)?.value === 'other';
    const opening = other && picker.hidden;
    picker.hidden = !other;
    if (opening && picker.isConnected) picker.scrollIntoView({ block: 'nearest' });
  }
  function read() {
    return {
      done: form.elements.done.value,
      remaining: form.elements.remaining.value,
      waiting: form.querySelector(`input[name="${name}"]:checked`)?.value ?? 'moi',
      touch: form.querySelector(`input[name="${when}"]:checked`)?.value ?? 'tomorrow',
      at: picker.dataset.at,
    };
  }
  function submit() {
    const { done, remaining, waiting, touch, at } = read();
    const input = {
      done,
      remaining,
      waiting,
      touch: touch === 'other' ? 'tomorrow' : touch,
      touchAt: touch === 'other' && at ? zonedToIso(at.slice(0, 10), at.slice(11, 16), tz()) : null,
    };
    if (onSubmit) onSubmit(input);
    else applyDebrief(t, input);
  }
  sync();
  return form;
}

/** Oui / non : ce ticket repris est-il déjà vraiment pris en charge ? */
function chargeAnswer(t) {
  const set = (taken) => commit({ tickets: [{ ...ticketById(t.id), charge_unknown: false, taken_at: taken ? new Date().toISOString() : null }] }, { message: taken ? `${t.number} : déjà pris en charge` : `${t.number} : pas encore pris en charge` });
  return h(
    'div',
    { class: 'sort-answer', role: 'group', 'aria-label': `Ticket ${t.number} déjà pris en charge ?` },
    h('button', { class: 'btn btn-quiet', onclick: () => set(true) }, 'Oui, déjà fait'),
    h('button', { class: 'btn btn-quiet', onclick: () => set(false) }, 'Non, pas encore'),
  );
}

function queueGroup(g, now) {
  const collapsed = g.key === 'ensuite' || g.key === 'absent';
  const list = h('ol', { class: 'rows' }, g.tickets.map((t) => h('li', g.key === 'verifier' ? { class: 'sort-row' } : null, row(t, g.key, now), g.key === 'verifier' ? chargeAnswer(t) : null)));
  const head = [h('span', { class: 'group-title' }, QUEUE_TITLES[g.key]), h('span', { class: 'count' }, String(g.tickets.length))];
  if (collapsed) {
    return h('details', { class: `group group-${g.key}` }, h('summary', null, head), h('p', { class: 'hint' }, QUEUE_HINTS[g.key]), list);
  }
  return h('section', { class: `group group-${g.key}`, 'aria-label': QUEUE_TITLES[g.key] }, h('h2', null, head), h('p', { class: 'hint' }, QUEUE_HINTS[g.key]), list);
}

function row(t, key, now) {
  return h(
    'button',
    { class: 'row', onclick: () => openDrawer(t.id) },
    h('span', { class: 'row-main' }, ticketNumber(t.number), h('span', { class: 'row-label' }, t.label ?? 'Sans intitulé')),
    h(
      'span',
      { class: 'row-meta' },
      t.urgent ? h('span', { class: 'chip chip-urgent' }, 'Urgent') : null,
      hasMovement(t) && key !== 'mouvement' ? h('span', { class: 'chip chip-new' }, 'Du nouveau') : null,
      h('span', { class: `why why-${key}` }, reason(key, t, now)),
      key !== 'priseEnCharge' && takeCharge(t, today(now), tz()) ? h('span', { class: 'chip chip-charge' }, takeChargeShort(takeCharge(t, today(now), tz()))) : null,
      t.next_touch_at ? waitingChip(t) : null,
    ),
  );
}

function sideColumn(now) {
  const bac = currentBac();
  return [bac ? addCard() : null, requestsCard(), paceCard(now), bac ? bacCard() : null];
}

function addCard() {
  const area = h('textarea', { rows: 4, placeholder: '26121100031 bruit sur la ligne\n[#26121100067] Portabilité…', 'aria-label': 'Liste de tickets à ajouter' });
  const full = h('input', { type: 'checkbox' });
  const inherited = h('input', { type: 'checkbox' });
  return h(
    'section',
    { class: 'card' },
    h('h2', null, 'Ajouter des tickets'),
    h('p', { class: 'hint' }, 'Colle ta liste telle quelle : un numéro par ligne, ou la copie de l’outil. Seuls le numéro, l’intitulé et les dates sont gardés.'),
    area,
    h('label', { class: 'check' }, full, h('span', null, 'C’est la copie complète de mon bac')),
    h('label', { class: 'check' }, inherited, h('span', null, 'Je reprends un bac déjà suivi (retour de cours, de congés) : je trierai ceux déjà pris en charge')),
    h('button', { class: 'btn btn-quiet', onclick: () => { if (addTickets(area.value, full.checked, inherited.checked)) { area.value = ''; inherited.checked = false; } } }, 'Ajouter au bac'),
  );
}

function requestsCard() {
  const pending = data.requests.filter((r) => !r.done_at).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const input = h('input', { type: 'text', maxlength: 300, placeholder: 'Rappeler, envoyer, vérifier…', 'aria-label': 'Nouvelle demande' });
  const add = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    commit({ requests: [{ id: uid(), text, ticket_id: null, done_at: null, created_at: new Date().toISOString() }] });
  };
  return h(
    'section',
    { class: 'card' },
    h('h2', null, 'On me demande… ', pending.length ? h('span', { class: 'count' }, String(pending.length)) : null),
    h('form', { class: 'inline', onsubmit: add }, input, h('button', { class: 'btn btn-quiet', type: 'submit' }, 'Noter')),
    pending.length
      ? h('ul', { class: 'requests' }, pending.map((r) =>
          h('li', null, h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: () => commit({ requests: [{ ...r, done_at: new Date().toISOString() }] }, { message: 'Fait' }) }), h('span', null, r.text)), h('span', { class: 'muted small' }, whenText(r.created_at))),
        ))
      : h('p', { class: 'muted small' }, 'Rien en attente. Note ici ce qu’on te demande au vol, pour ne pas lâcher ton ticket.'),
  );
}

function paceCard(now) {
  const pace = dailyPace(data.logs, today(now), tz(), cutoff());
  const avg = averagePace(pace);
  const max = Math.max(1, ...pace.map((d) => d.handled));
  const fmt = (n) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
  const t = pace[pace.length - 1];
  return h(
    'section',
    { class: 'card' },
    h('h2', null, 'Ton rythme'),
    h('div', { class: 'pace-today' }, h('div', null, h('b', null, String(t.handled)), h('span', null, 'traités aujourd’hui')), h('div', null, h('b', null, String(t.closed)), h('span', null, 'clôturés')), h('div', null, h('b', null, t.minutes ? formatDuration(t.minutes) : '—'), h('span', null, 'temps noté'))),
    h(
      'div',
      { class: 'pace-chart', role: 'img', 'aria-label': `10 derniers jours ouvrés : ${pace.map((d) => `${formatDayShort(d.date)} ${d.handled} traités dont ${d.closed} clôturés`).join(', ')}` },
      pace.map((d, i) =>
        h(
          'div',
          { class: `pace-col${i === pace.length - 1 ? ' today' : ''}`, title: `${formatDayShort(d.date)} : ${d.handled} traités, ${d.closed} clôturés` },
          h('div', { class: 'pace-bar', style: `height:${(d.handled / max) * 100}%` }, h('span', { class: 'pace-closed', style: `height:${d.handled ? (d.closed / d.handled) * 100 : 0}%` })),
          h('span', { class: 'pace-day' }, formatDayShort(d.date).slice(0, 3)),
        ),
      ),
    ),
    h('p', { class: 'small' }, avg.days ? `En moyenne ${fmt(avg.handled)} traités et ${fmt(avg.closed)} clôturés par jour travaillé.` : 'Pas encore d’historique.'),
    h('p', { class: 'legend small' }, h('i', { class: 'dot dot-handled' }), 'traités ', h('i', { class: 'dot dot-closed' }), 'dont clôturés'),
  );
}

function bacCard() {
  const bac = currentBac();
  const tickets = bacTickets();
  const closed = tickets.filter((t) => t.status === 'closed').length;
  return h(
    'section',
    { class: 'card' },
    h('h2', null, `Bac du ${formatDayShort(bac.started_on)}`),
    h('p', { class: 'small' }, `${tickets.filter((t) => t.status === 'open').length} ouverts, ${closed} clôturé${closed > 1 ? 's' : ''}.`),
    h('div', { class: 'stack' }, h('button', { class: 'btn btn-quiet', onclick: showHandover }, 'Passation'), h('button', { class: 'btn btn-ghost', onclick: exportData }, 'Sauvegarder'), h('button', { class: 'btn btn-ghost', onclick: importData }, 'Restaurer'), FILE_OK ? h('button', { class: 'btn btn-ghost', onclick: changeFile }, 'Changer de fichier') : null, h('button', { class: 'btn btn-ghost', onclick: () => openModal('Supprimer ton bac ?', h('p', null, 'Tout est effacé : tickets, journal et temps, dans le navigateur et dans le fichier. Ça ne se rattrape pas.'), [h('button', { class: 'btn btn-danger', onclick: () => { document.getElementById('modal').close(); deleteBac(); } }, 'Supprimer le bac')]) }, 'Supprimer le bac…')),
    h('p', { class: 'small' }, fileHandle ? `Enregistré dans « ${fileHandle.name} ».` : 'Enregistré dans ce navigateur seulement.'),
  );
}

// --- La fiche d'un ticket ---

function openDrawer(id) {
  ui.drawer = id;
  renderDrawer();
  const d = document.getElementById('drawer');
  if (!d.open) d.showModal();
}

function closeDrawer() {
  ui.drawer = null;
  const d = document.getElementById('drawer');
  if (d.open) d.close();
}

function renderDrawer() {
  const t = ticketById(ui.drawer);
  const d = document.getElementById('drawer');
  if (!t) return closeDrawer();
  const now = new Date();
  const session = openSession(data.activities, data.logs);
  const inSession = session?.ticketId === t.id;
  const logs = logsOf(t.id);
  const s = t.status === 'open' ? staleness(t, now) : null;
  const notes = h('textarea', { rows: 5, maxlength: NOTES_MAX, 'aria-label': 'Notes du ticket', placeholder: 'En mots à toi : ce que tu as vérifié, à qui tu as parlé… Pas de mot de passe ni de configuration.' }, t.notes ?? '');
  let timer = 0;
  notes.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => commit({ tickets: [{ ...ticketById(t.id), notes: notes.value || null }] }, { quiet: true }), 600);
  });
  const save = (patch, message) => commit({ tickets: [{ ...ticketById(t.id), ...patch }] }, { message });
  const btn = (label, onclick) => h('button', { class: 'btn btn-quiet', onclick }, label);
  // Ce qui attend une réponse, en haut de la fiche : une phrase, puis son bouton.
  const asks = [];
  const ask = (text, ...answers) => asks.push(h('div', { class: 'drawer-ask' }, h('span', null, text), answers));
  if (t.status === 'open') {
    if (hasMovement(t)) ask('Il y a du nouveau dans l’outil.', btn('Vu, rien de mon côté', () => save({ seen_at: new Date().toISOString() }, 'Marqué vu')));
    if (t.charge_unknown) ask('Déjà pris en charge ?', chargeAnswer(t));
    else if (takeCharge(t, today(now), tz())) ask('Pas encore pris en charge.', btn('Déjà fait', () => save({ taken_at: new Date().toISOString() }, 'Marqué pris en charge')));
    if (t.missing_since) ask('Absent de ta dernière récupération.', btn('Toujours à moi', () => save({ missing_since: null }, 'Gardé dans le bac')));
  } else {
    ask(t.status === 'closed' ? 'Ce ticket est clôturé.' : 'Ce ticket n’est plus dans ton bac.', btn('Rouvrir', () => save({ status: 'open', left_at: null, bac_id: currentBac()?.id ?? t.bac_id }, 'Rouvert')));
  }
  d.replaceChildren(
    h(
      'div',
      { class: 'drawer' },
      h('header', { class: 'drawer-head' },
        h('div', null, h('h2', { id: 'drawer-title' }, ticketNumber(t.number, 'num num-big')), h('p', null, t.label ?? 'Sans intitulé')),
        h('button', { class: 'close', 'aria-label': 'Fermer la fiche', onclick: closeDrawer }, '×'),
      ),
      h('div', { class: 'drawer-meta' },
        t.status === 'open' ? waitingChip(t) : h('span', { class: 'chip' }, t.status === 'closed' ? 'Clôturé' : 'Retiré du bac'),
        t.next_touch_at && t.status === 'open' ? h('span', { class: 'chip' }, `À revoir ${whenText(t.next_touch_at)}`) : null,
        s ? h('span', { class: 'chip chip-warn' }, staleText(s)) : null,
        t.opened_at ? h('span', { class: 'chip' }, `Ouvert il y a ${lateBy(t.opened_at, now)}`) : null,
        t.status === 'open' && takeCharge(t, today(now), tz()) ? h('span', { class: 'chip chip-charge' }, takeChargeText(takeCharge(t, today(now), tz()))) : null,
        t.taken_at
          ? h('span', { class: 'chip' }, `Pris en charge ${whenText(t.taken_at)}`,
              t.status === 'open' ? h('button', { class: 'chip-undo', 'aria-label': 'Annuler la prise en charge', onclick: () => save({ taken_at: null }, 'Prise en charge annulée') }, 'Annuler') : null)
          : null,
        t.status === 'open'
          ? h('label', { class: 'check urgent-toggle' }, h('input', { type: 'checkbox', checked: !!t.urgent, onchange: (e) => commit({ tickets: [{ ...t, urgent: e.target.checked }] }, { message: e.target.checked ? 'Marqué urgent' : 'Plus urgent' }) }), h('span', null, 'Urgent'))
          : null,
      ),
      asks.length ? h('div', { class: 'drawer-asks' }, asks) : null,
      t.next_action ? h('p', { class: 'hero-line' }, h('b', null, 'Reste à faire : '), t.next_action) : null,
      t.status === 'open' && !inSession ? h('div', { class: 'hero-actions' }, plannedPicker(), h('button', { class: 'btn btn-signal', onclick: () => startTicket(t, ui.planned) }, 'Je m’y mets')) : null,
      t.status === 'open' ? debriefForm(t, { title: inSession ? 'Débriefer la séance' : t.next_touch_at ? 'Noter un passage' : 'Renseigner sans m’y mettre' }) : null,
      h('section', null, h('h3', null, 'Notes'), notes, h('p', { class: 'muted small' }, 'Enregistrées au fil de la frappe.')),
      h('section', null, h('h3', null, 'Historique'),
        logs.length
          ? h('ol', { class: 'history' }, logs.map((l) =>
              h('li', null,
                h('span', { class: 'history-when' }, whenText(l.at), l.minutes ? ` · ${formatDuration(l.minutes)}` : ''),
                h('span', null, l.done ?? 'Passage sans note'),
                l.remaining ? h('span', { class: 'muted small' }, `Reste : ${l.remaining}`) : null,
                h('span', { class: 'muted small' }, l.waiting_on === 'closed' ? 'Clôturé' : `Attente : ${WAITING_LABELS[l.waiting_on]}`),
              ),
            ))
          : h('p', { class: 'muted small' }, 'Aucun passage noté.'),
      ),
      t.status === 'open'
        ? h('section', { class: 'drawer-leave' },
            h('div', null, h('h3', null, 'Plus à toi ?'), h('p', { class: 'muted small' }, 'Donné à un collègue ou escaladé. Il quitte ton bac sans être clôturé.')),
            btn('Retirer du bac', () => { save({ status: 'handed', missing_since: null }, `${t.number} retiré du bac`); closeDrawer(); }))
        : null,
    ),
  );
}

// --- Fenêtres ---

function openModal(title, body, actions) {
  const m = document.getElementById('modal');
  m.replaceChildren(h('div', { class: 'modal' }, h('h2', { id: 'modal-title' }, title), body, h('div', { class: 'form-actions' }, actions, h('button', { class: 'btn btn-quiet', onclick: () => m.close() }, 'Fermer'))));
  m.showModal();
}

function showHandover() {
  const text = handover(bacTickets(), data.logs, tz());
  const area = h('textarea', { rows: 16, readonly: true, class: 'mono', 'aria-label': 'Texte de passation' }, text);
  openModal('Passation', [h('p', { class: 'hint' }, 'Le texte à coller pour le collègue qui reprend le bac.'), area], [
    h('button', { class: 'btn btn-signal', onclick: async () => { await navigator.clipboard?.writeText(text).catch(() => area.select()); toast('Passation copiée'); } }, 'Copier'),
    h('button', { class: 'btn btn-ghost', onclick: () => { document.getElementById('modal').close(); openModal('Archiver le bac ?', h('p', null, 'Les tickets encore ouverts passent au collègue. Tu repars d’un bac vide.'), [h('button', { class: 'btn btn-danger', onclick: () => { document.getElementById('modal').close(); archiveBac(); } }, 'Archiver le bac')]); } }, 'Archiver le bac…'),
  ]);
}

// --- Le temps qui passe ---

function tick() {
  if (!data) return;
  const now = Date.now();
  for (const el of document.querySelectorAll('[data-since]')) el.textContent = clock((now - Date.parse(el.dataset.since)) / 1000);
  for (const el of document.querySelectorAll('[data-session]')) el.textContent = clock(sessionMinutes(data.activities, el.dataset.session, new Date(now)) * 60);
  for (const el of document.querySelectorAll('[data-progress]')) {
    const ratio = sessionMinutes(data.activities, el.dataset.progress, new Date(now)) / Number(el.dataset.planned);
    el.style.width = `${Math.min(100, ratio * 100)}%`;
    el.classList.toggle('over', ratio >= 1);
  }
}
setInterval(tick, 1000);
// Toutes les minutes, la file se recalcule (un ticket passe « en retard »), sauf pendant une saisie.
setInterval(() => {
  if (!data || typing() || document.querySelector('dialog[open]')) return;
  render();
}, 60_000);

document.getElementById('drawer').addEventListener('close', () => { ui.drawer = null; });
document.getElementById('drawer').addEventListener('click', (e) => { if (e.target.id === 'drawer') closeDrawer(); });
document.addEventListener('click', (e) => {
  if (ui.otherOpen && !e.target.closest('.other')) { ui.otherOpen = false; render(); }
});

// Le bac est ouvert ailleurs (le panneau flottant, un autre onglet) : on suit ses changements.
addEventListener('storage', (e) => {
  if (e.key !== STORE || !data || !e.newValue) return;
  data = parseData(e.newValue);
  writeFile(e.newValue);
  if (!typing() && !document.querySelector('dialog[open]')) render();
});

if (EXT) {
  followTab();
  chrome.tabs.onActivated.addListener(followTab);
  chrome.tabs.onUpdated.addListener((id, info, tab) => { if (tab.active) followTab(); });
  chrome.windows?.onFocusChanged?.addListener(followTab);
}

load();
