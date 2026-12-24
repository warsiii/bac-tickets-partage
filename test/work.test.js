import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addBusinessDays,
  dailyPace,
  dayTotals,
  debriefWrites,
  finishForgotten,
  fixOverrun,
  forgottenDay,
  handover,
  mergeTicketPaste,
  missingFromPaste,
  nextAsk,
  openSession,
  overrun,
  parseTicketList,
  setAsideLog,
  shiftEnd,
  staleness,
  numberDate,
  takeCharge,
  workQueue,
} from '../public/core/work.js';
import { localDate } from '../public/core/dates.js';

const TZ = 'Europe/Paris';
const NOW = new Date('2026-12-11T10:00:00Z'); // un vendredi
const D = 24 * 3_600_000;
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();

const ticket = (id, fields = {}) => ({
  id,
  bac_id: 'b',
  number: `100${id.charCodeAt(0)}`,
  label: null,
  waiting_on: 'moi',
  status: 'open',
  next_action: null,
  next_touch_at: null,
  last_touch_at: null,
  created_at: ago(D / 2),
  ...fields,
});

test('lit une liste simple, un numéro par ligne, sans doublon', () => {
  const parsed = parseTicketList('48213 tunnel lyon\n(#48214) Changement SIM\n48213\n48215 48216\n\nrien ici');
  assert.deepEqual(parsed, [
    { number: '48213', label: 'tunnel lyon' },
    { number: '48214', label: 'Changement SIM' },
    { number: '48215', label: null },
    { number: '48216', label: null },
  ]);
});

test('lit la copie de l’outil : numéro, titre, type et dates, sans le reste', () => {
  const text = '[#26121100099] Fax qui ne part plus ‏(‎3)\nSociété : ACME\nType de demande : Incident\nCréé : 2 hours ago\nMis à jour : 10 minutes ago';
  const [t] = parseTicketList(text, NOW);
  assert.equal(t.number, '26121100099');
  assert.equal(t.label, 'Fax qui ne part plus · Incident');
  assert.equal(t.opened_at, ago(2 * 3_600_000));
  assert.equal(t.tool_updated_at, ago(11 * 60_000));
});

test('une liste recollée ne recrée pas un ticket connu et met à part les absents', () => {
  const existing = [ticket('a', { number: '1001' }), ticket('b', { number: '1002' })];
  const parsed = [{ number: '1001', label: 'Renommé' }, { number: '1003', label: null }];
  const { fresh, updated } = mergeTicketPaste(existing, 'b', parsed);
  assert.deepEqual(fresh.map((p) => p.number), ['1003']);
  assert.equal(updated[0].label, 'Renommé');
  assert.deepEqual(missingFromPaste(existing, 'b', parsed, NOW).map((t) => t.number), ['1002']);
  assert.deepEqual(missingFromPaste(existing, 'b', [], NOW), []);
});

test('48 h ouvrées : du vendredi au mardi', () => {
  assert.equal(addBusinessDays('2026-12-11T10:00:00Z', 2, TZ), '2026-12-15T10:00:00.000Z');
});

test('un ticket jamais touché passe avant un ticket récemment mis à jour', () => {
  // Déjà pris en charge : seule la règle « qui traînent » joue ici.
  const never = ticket('n', { opened_at: ago(17 * D), tool_updated_at: ago(1.2 * D), taken_at: ago(16 * D) });
  const touched = ticket('t', { opened_at: ago(60 * D), last_touch_at: ago(3 * D), next_touch_at: ago(D), taken_at: ago(50 * D) });
  assert.equal(staleness(never, NOW).neverTouched, true);
  const groups = workQueue([touched, never], NOW, '2026-12-11', TZ, '05:00');
  assert.deepEqual(groups.find((g) => g.key === 'traine').tickets.map((t) => t.id), ['n', 't']);
});

test('la file range chaque ticket à sa place', () => {
  const tickets = [
    ticket('u', { urgent: true }),
    ticket('r', { last_touch_at: ago(D), next_touch_at: ago(3_600_000) }),
    ticket('c', { last_touch_at: ago(D), next_touch_at: ago(-3_600_000), waiting_on: 'cloture' }),
    ticket('m', { last_touch_at: ago(D), next_touch_at: ago(-D), tool_updated_at: ago(3_600_000) }),
    ticket('x', { missing_since: ago(3_600_000), next_touch_at: ago(-D), last_touch_at: ago(D) }),
    ticket('s'),
    ticket('l', { last_touch_at: ago(3_600_000), next_touch_at: ago(-3 * D) }),
    ticket('f', { status: 'closed' }),
  ];
  const groups = Object.fromEntries(workQueue(tickets, NOW, '2026-12-11', TZ, '05:00').map((g) => [g.key, g.tickets.map((t) => t.id)]));
  assert.deepEqual(groups.urgent, ['u']);
  assert.deepEqual(groups.retard, ['r']);
  assert.deepEqual(groups.cloturer, ['c']);
  assert.deepEqual(groups.mouvement, ['m']);
  assert.deepEqual(groups.absent, ['x']);
  assert.deepEqual(groups.trier, ['s']);
  assert.deepEqual(groups.ensuite, ['l']);
});

test('le débrief met la fiche à jour et garde la trace', () => {
  const t = ticket('a');
  const { ticket: after, log } = debriefWrites(
    t,
    { done: 'Appelé le client', remaining: 'Attendre ses logs', waiting: 'client', touch: '48h' },
    { now: NOW, timeZone: TZ, sessionId: 's1', minutes: 12.4, logId: 'l1' },
  );
  assert.equal(after.waiting_on, 'client');
  assert.equal(after.next_action, 'Attendre ses logs');
  assert.equal(after.next_touch_at, '2026-12-15T10:00:00.000Z');
  assert.equal(log.minutes, 12);
  const closed = debriefWrites(t, { done: 'Fini', remaining: '', waiting: 'closed', touch: 'soon' }, { now: NOW, timeZone: TZ, sessionId: null, minutes: 0, logId: 'l2' });
  assert.equal(closed.ticket.status, 'closed');
  assert.equal(closed.ticket.next_touch_at, null);
});

test('la passation liste les tickets ouverts avec leur dernière action', () => {
  const t = ticket('a', { number: '555', label: 'Box HS', next_action: 'Relancer' });
  const text = handover([t], [{ id: 'l', ticket_id: 'a', at: NOW.toISOString(), done: 'Diagnostic', waiting_on: 'moi', minutes: 5 }], TZ);
  assert.match(text, /#555 — Box HS/);
  assert.match(text, /Dernière action \(11\/12 11h00\) : Diagnostic/);
  assert.match(text, /Reste à faire : Relancer/);
});

test('la prise en charge : 5 jours ouvrés, en tête de file à 2 jours, réglée par le premier débrief', () => {
  // Ouvert le lundi 7 décembre à 10 h : échéance le lundi 14 décembre.
  const t = { ...ticket('p'), opened_at: '2026-12-07T09:00:00Z', next_touch_at: '2026-12-20T09:00:00Z', last_touch_at: '2026-12-10T09:00:00Z' };
  const c = takeCharge(t, '2026-12-11', TZ);
  assert.equal(c.due.slice(0, 10), '2026-12-14');
  assert.equal(c.daysLeft, 1);
  const groups = workQueue([t], NOW, '2026-12-11', TZ, '05:00');
  assert.equal(groups.find((g) => g.key === 'priseEnCharge').tickets.length, 1);
  assert.equal(takeCharge(t, '2026-12-15', TZ).daysLeft, -1);

  const ctx = { now: NOW, timeZone: TZ, sessionId: null, minutes: 5, logId: 'l1' };
  const real = debriefWrites(t, { done: 'Route ajoutée', remaining: '', waiting: 'client', touch: '48h' }, ctx).ticket;
  assert.equal(real.taken_at, NOW.toISOString());
  assert.equal(takeCharge(real, '2026-12-11', TZ), null);
});

test('la date d’ouverture se lit dans le numéro quand la liste ne la donne pas', () => {
  assert.equal(numberDate('26121000412', TZ).slice(0, 10), '2026-12-09'); // minuit à Paris, la veille en UTC
  assert.equal(numberDate('48213', TZ), null);
  assert.equal(numberDate('26133100412', TZ), null);
  const t = ticket('q', { number: '26120700107', created_at: NOW.toISOString() });
  assert.equal(localDate(takeCharge(t, '2026-12-11', TZ).due, TZ), '2026-12-14');
});

test('un bac repris : chaque ticket attend un oui / non avant de compter dans le délai', () => {
  const late = ticket('a', { number: '26120100001', charge_unknown: true });
  const soon = ticket('b', { number: '26121000002', charge_unknown: true });
  assert.equal(takeCharge(late, '2026-12-11', TZ), null);
  const groups = workQueue([soon, late], NOW, '2026-12-11', TZ, '05:00');
  assert.deepEqual(groups.find((g) => g.key === 'verifier').tickets.map((t) => t.id), ['a', 'b']);
  assert.equal(groups.find((g) => g.key === 'priseEnCharge').tickets.length, 0);
  // « Non, pas encore » : le délai reprend, et il est déjà dépassé pour le plus ancien.
  const no = { ...late, charge_unknown: false };
  assert.ok(takeCharge(no, '2026-12-11', TZ).daysLeft < 0);
  const ctx = { now: NOW, timeZone: TZ, sessionId: null, minutes: 5, logId: 'l2' };
  assert.equal(debriefWrites(late, { done: 'x', remaining: '', waiting: 'client', touch: '48h' }, ctx).ticket.charge_unknown, false);
});

test('un ticket mis de côté garde son temps mais ne compte pas comme traité', () => {
  const aside = setAsideLog(ticket('a'), { now: NOW, sessionId: 's', minutes: 12, logId: 'l1' });
  const pace = (logs) => dailyPace(logs, '2026-12-11', TZ, '05:00', 1).at(-1);
  assert.deepEqual(pace([aside]), { date: '2026-12-11', handled: 0, closed: 0, minutes: 12 });
  // Débriefé le même jour, il compte bien une fois.
  const { log } = debriefWrites(ticket('a'), { done: 'Relancé', remaining: '', waiting: 'client', touch: 'tomorrow' }, { now: NOW, timeZone: TZ, sessionId: null, minutes: 3, logId: 'l2' });
  assert.deepEqual(pace([aside, log]), { date: '2026-12-11', handled: 1, closed: 0, minutes: 15 });
});

test('un ticket parti du bac avec une raison se rouvre s’il revient dans la liste', () => {
  const [p] = parseTicketList('48213 tunnel', NOW);
  const gone = ticket('a', { number: '48213', label: 'tunnel', status: 'handed', left_at: ago(D), last_touch_at: ago(D) });
  const [t] = mergeTicketPaste([gone], 'b', [p]).updated;
  assert.equal(t.status, 'open');
  assert.equal(t.left_at, null);
  assert.equal(t.charge_unknown, true);
  // Clôturé sans avoir quitté la liste : il reste clôturé.
  assert.equal(mergeTicketPaste([{ ...gone, status: 'closed', left_at: null }], 'b', [p]).updated.length, 0);
});

const row = (kind, from, to, fields = {}) => ({ id: `${kind}${from}`, kind, detail: null, ticket_id: null, session_id: null, planned_minutes: null, started_at: ago(from * 60_000), ended_at: to === null ? null : ago(to * 60_000), ...fields });
const SEANCE = { ticket_id: 'a', session_id: 's', planned_minutes: 15 };
const apply = (rows, writes) => [...rows.filter((r) => !writes.some((w) => w.id === r.id)), ...writes];
let n = 0;
const newId = () => `n${n++}`;

test('chrono oublié : le ticket garde la durée prévue, la pause prend le reste, puis on est sur le bac', () => {
  const rows = [row('journee', 200, null), row('ticket', 133, null, SEANCE)];
  assert.equal(overrun([rows[0], row('ticket', 14, null, SEANCE)], [], NOW), null);
  const over = overrun(rows, [], NOW);
  assert.equal(over.minutes, 133);
  assert.equal(over.since, ago(118 * 60_000));
  const after = apply(rows, fixOverrun(rows, [], { kind: 'pause' }, NOW, newId));
  const totals = dayTotals(after, rows[0], NOW);
  assert.deepEqual([totals.ticket, totals.pause, totals.bac, totals.mort], [15, 118, 0, 67]);
  assert.equal(after.find((a) => a.kind === 'bac').ended_at, null);
  assert.equal(openSession(after, []).running, false);
  assert.equal(overrun(after, [], NOW), null);
});

test('chrono oublié en deux morceaux : on compte la séance entière ; « sur le bac » reste en cours', () => {
  const rows = [row('journee', 200, null), row('ticket', 100, 90, SEANCE), row('ticket', 60, null, SEANCE)];
  assert.equal(overrun(rows, [], NOW).since, ago(55 * 60_000));
  const after = apply(rows, fixOverrun(rows, [], { kind: 'bac' }, NOW, newId));
  const totals = dayTotals(after, rows[0], NOW);
  assert.deepEqual([totals.ticket, totals.bac], [15, 55]);
});

test('« encore dessus » repose la question après une nouvelle durée prévue', () => {
  const session = { planned: 15, askAfter: 15 };
  assert.equal(nextAsk(session, 20), 35);
  assert.equal(nextAsk(session, 6), 15);
  assert.equal(overrun([row('ticket', 30, null, { ...SEANCE, ask_after: 35 })], [], NOW), null);
});

test('un ancien déjeuner compte comme une pause', () => {
  const day = row('journee', 100, null);
  assert.equal(dayTotals([day, row('dejeuner', 60, 20), row('pause', 10, 5)], day, NOW).pause, 45);
});

// NOW : vendredi 11, 11 h à Paris. La veille, 8 h à Paris = 27 h plus tôt.
const H = 60;
const CUT = '05:00';

test('fin de journée oubliée : le chrono s’arrête à l’heure dite, la veille', () => {
  const rows = [row('journee', 27 * H, null), row('appel', 20 * H, 19 * H), row('bac', 19 * H, null)];
  const forgot = forgottenDay(rows, [], NOW, TZ, CUT);
  assert.equal(forgot.date, '2026-12-10');
  assert.equal(forgot.min, ago(19 * H * 60_000)); // 16 h
  assert.equal(forgot.guess, ago(18 * H * 60_000)); // 17 h
  const after = apply(rows, finishForgotten(rows, [], ago(17.5 * H * 60_000), NOW, TZ, CUT, newId));
  assert.equal(after.some((a) => !a.ended_at), false);
  const totals = dayTotals(after, after.find((a) => a.kind === 'journee'), NOW);
  assert.deepEqual([totals.total, totals.bac, totals.appel], [9.5 * H, 1.5 * H, H]);
  assert.equal(forgottenDay(after, [], NOW, TZ, CUT), null);
});

test('fin de journée oubliée : l’heure proposée est celle de la dernière journée, au quart d’heure', () => {
  const before = row('journee', 51 * H, 42.5 * H); // finie à 16 h 30
  const forgot = forgottenDay([before, row('journee', 27 * H, null)], [], NOW, TZ, CUT);
  assert.equal(forgot.guess, ago(18.5 * H * 60_000));
  assert.equal(shiftEnd(forgot.guess, 1, forgot), ago(18.25 * H * 60_000));
  assert.equal(shiftEnd(forgot.min, -1, forgot), forgot.min);
  assert.equal(shiftEnd(ago((18 * H + 10) * 60_000), -1, forgot), ago((18 * H + 15) * 60_000));
});

test('fin de journée oubliée : le ticket garde sa durée prévue, et ce qui est lancé ce matin ouvre aujourd’hui', () => {
  const day = row('journee', 27 * H, null);
  const alone = [day, row('ticket', 19 * H, null, SEANCE)];
  const cut = apply(alone, finishForgotten(alone, [], ago(18 * H * 60_000), NOW, TZ, CUT, newId));
  assert.equal(cut.find((a) => a.kind === 'ticket').ended_at, ago((19 * H - 15) * 60_000));
  const rows = [day, row('bac', 19 * H, 2 * H), row('appel', 2 * H, null)];
  const after = apply(rows, finishForgotten(rows, [], ago(18 * H * 60_000), NOW, TZ, CUT, newId));
  const open = after.filter((a) => !a.ended_at);
  assert.deepEqual(open.map((a) => [a.kind, a.started_at]).sort(), [['appel', ago(2 * H * 60_000)], ['journee', ago(2 * H * 60_000)]]);
  assert.equal(after.find((a) => a.kind === 'bac').ended_at, ago(18 * H * 60_000));
});

test('pas de question le même jour, en pleine nuit de travail, ni après « je n’ai pas arrêté »', () => {
  assert.equal(forgottenDay([row('journee', 5 * H, null)], [], NOW, TZ, CUT), null);
  assert.equal(forgottenDay([row('journee', 11 * H, null)], [], NOW, TZ, CUT), null);
  assert.equal(forgottenDay([row('journee', 27 * H, null, { still_on: '2026-12-11' })], [], NOW, TZ, CUT), null);
});
