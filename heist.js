// Lockpick: one vault of the game, on the server. Every hero has their own lock (see public/js/lock-rules.js,
// which the phones run too). A phone says what it did and when; this runs it on the server's copy, hands out
// the bonus for being first to open a lock, and finds who a sabotage hits.
const L = require('./public/js/lock-rules');

const LATE_MS = 1000; // how far back a tap may say it happened (a slow connection)
const EARLY_MS = 120; // and how far ahead (a phone's clock is never quite right)

function createHeist({ now, seed, duration, tier, mult, level, sab, perks }) {
  return {
    R: { seed, tier, level, mult, sab, start: now },
    endsAt: now + duration,
    perks,
    heroes: new Map(), // playerId -> { S, base (the gold they came in with), here }
    firsts: new Set(), // locks somebody has opened already
    dirty: new Set(), // heroes the big screen hasn't heard the latest about
    news: [], // what happened, for the big screen
    boardStale: true,
  };
}

function addHero(H, p, now) {
  const perk = H.perks ? L.PERK_OF[p.cls] || null : null;
  H.heroes.set(p.id, { S: L.create(H.R, now, perk), base: p.score, here: p.connected !== false });
  H.dirty.add(p.id);
  H.boardStale = true;
}

function removeHero(H, id) {
  H.heroes.delete(id);
  H.boardStale = true;
}

function setHere(H, id, here) {
  const h = H.heroes.get(id);
  if (!h || h.here === here) return;
  h.here = here;
  H.boardStale = true;
}

const scoreOf = (h) => h.base + h.S.gold;
const rows = (H) => [...H.heroes].map(([id, h]) => ({ id, score: scoreOf(h), opened: h.S.opened, guard: h.S.guard, here: h.here }));

const KINDS = ['pick', 'rush', 'calm', 'sab'];

// What a phone says it did: { n: its count, k: what, t: when }. Returns the verdict and the hero's lock as it
// stands (and, for a sabotage, who it hit), or null if it can't be.
function act(H, id, msg, now) {
  const h = H.heroes.get(id);
  if (!h || !msg || !KINDS.includes(msg.k) || !Number.isFinite(msg.t)) return null;
  const S = h.S;
  const t = Math.min(now + EARLY_MS, Math.max(S.t, now - LATE_MS, Math.round(msg.t)));
  if (t >= H.endsAt) return null;
  if (Number.isFinite(msg.n)) S.seq = msg.n;

  if (msg.k === 'sab') {
    const to = H.R.sab && S.held.length ? L.targetOf(rows(H), id, now) : null;
    if (!to) return { res: { r: 'none', pts: 0 }, S };
    const res = L.act(S, H.R, 'sab', t);
    const victim = H.heroes.get(to);
    const from = now + L.HEX_LEAD_MS;
    const fx = L.hex(victim.S, res.kind, from, S.perk === 'hexer');
    res.pts = L.POINTS.sabotage * H.R.mult;
    S.gold += res.pts;
    S.sent += 1;
    const hit = { type: 'sab', by: id, to, kind: res.kind, from: fx.from, until: fx.until, guard: victim.S.guard };
    H.news.push(hit);
    H.dirty.add(id).add(to);
    H.boardStale = true;
    return { res, S, hit };
  }

  const lock = S.n;
  const res = L.act(S, H.R, msg.k, t);
  if (res.r === 'open' && !H.firsts.has(lock)) {
    H.firsts.add(lock);
    res.first = L.POINTS.first * H.R.mult;
    res.pts += res.first;
    S.gold += res.first;
  }
  if (res.pts) H.boardStale = true;
  H.dirty.add(id);
  if (['pin', 'open', 'blue', 'miss'].includes(res.r)) H.news.push({ type: res.r, id, n: lock, pts: res.pts, perfect: res.perfect, first: res.first, give: res.give });
  return { res, S };
}

// For the big screen: the locks that changed since last time, and what happened.
function takeUpdates(H) {
  if (!H.dirty.size && !H.news.length) return null;
  const u = [...H.dirty].filter((id) => H.heroes.has(id)).map((id) => [id, H.heroes.get(id).S]);
  const n = H.news;
  H.dirty = new Set();
  H.news = [];
  return { u, n };
}

// For every screen: each hero's gold, the locks they've opened, and until when they can't be sabotaged again.
function takeBoard(H) {
  if (!H.boardStale) return null;
  H.boardStale = false;
  return board(H);
}
const board = (H) => rows(H).map((r) => [r.id, r.score, r.opened, r.guard, r.here ? 1 : 0]);

// What every screen needs to run the locks itself.
function stateOf(H) {
  return { ...H.R, endsAt: H.endsAt, perks: H.perks };
}

module.exports = { createHeist, addHero, removeHero, setHere, act, takeUpdates, takeBoard, board, stateOf, scoreOf };
