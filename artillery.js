// Artillery: the battle on the server. Heroes take turns (two teams, or free for all): on a team battle's
// turn the whole team aims at once and, once everyone has locked in their shot, they all fire together
// (free for all: one hero at a time). Heroes whose turn it is can walk a little, jump, aim and fire. A castle
// battle starts with everyone building blocks on their side. A shot is worked out here in full the moment it's fired
// (where it flies, what it blows up, who gets hurt or falls) and sent to every screen to play out. Heroes
// who are knocked out haunt the field as ghosts, and sudden death floods it. No sockets here: server.js
// runs the turns' clocks and passes things on. The numbers live in public/js/arty-rules.js, which the
// screens load too.
const A = require('./public/js/arty-rules');

const { MAP, HERO_MID, HERO_R } = A;

// Free for all: everyone is on "team 0" (so the turns go round them all), and every other hero is a foe.
const foe = (G, H, T) => (G.ffa ? H.id !== T.id : H.team !== T.team);
const ally = (G, H, T) => (G.ffa ? H.id === T.id : H.team === T.team);

// together: a team battle's turns are the whole team at once (else one hero at a time). castle: a building
// phase first (and battlefields to build on). flood: when sudden death starts (see FLOODS). map: the
// battlefield's key, or 'random'.
function createArty({ players, length = 'full', level = 'normal', specials = true, ffa = false, together = false, castle = false,
  flood = 'normal', map = 'random', rng = Math.random }) {
  const seed = Math.floor(rng() * 1e9);
  if (castle) ffa = false;
  // Team battles and free for all each have their own battlefields (and castles theirs).
  const pool = A.stylesOf({ ffa, castle });
  const any = pool[Math.floor(rng() * pool.length)];
  const style = A.pickedStyle(map, { ffa, castle }) ?? any;
  const G = {
    seed,
    style,
    ffa: Boolean(ffa),
    together: Boolean(together) && !ffa,
    castle: Boolean(castle),
    bricks: [], // castle blocks: [column, top row, team, hero] in the order they went up
    group: [], // whose turn it is: the team's heroes standing (free for all: one hero)
    terrain: new A.Terrain(seed, style),
    craters: [], // [x, y, r, grow?] in the order they happened, so a screen that joins late can rebuild the ground
    heroes: new Map(),
    order: [[], []], // each team's heroes, in turn order (free for all: everyone in order[0])
    next: [0, 0], // whose turn it is next, in each team
    team: rng() < 0.5 ? 0 : 1, // the team that just went (the other goes first)
    turn: 0,
    turns: A.suddenTurn({ length, flood, together: together && !ffa }) ?? Infinity, // sudden death starts at this one
    level: A.LEVELS[level] || A.LEVELS.normal,
    specials,
    wind: 0,
    water: null, // sudden death: the water's surface (y), rising every turn
    // 'build' (castle: building), 'start', 'aim' (someone's turn), 'fly' (a shot playing out), 'pass' (time
    // ran out), 'over'
    phase: castle ? 'build' : 'start',
    active: null, // the first of the group
    endsAt: 0,
    mult: 1, // the shot being worked out hits this much harder (FURY)
    orbs: [], // power-ups floating over the field: { id, kind, x, y }
    orbSeq: 0,
    winner: null,
    rng,
  };
  if (G.ffa) {
    // Everyone spread out across the whole field, in a random order.
    const list = players.slice();
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    list.forEach((p, i) => addHero(G, p, 0, i, list.length));
  } else {
    const teams = [players.filter((p) => p.team === 0), players.filter((p) => p.team === 1)];
    teams.forEach((list, team) => list.forEach((p, i) => addHero(G, p, team, i, list.length)));
  }
  return G;
}

// A spot with ground under it: on the hero's own side, evenly spread for the starting line-up (i of n), or
// anywhere on their side for someone joining later. Free for all: on a perch (see perchSpot), or anywhere.
function spotFor(G, team, i = null, n = 1) {
  const perched = G.ffa ? perchSpot(G, i, n) : null;
  if (perched) return perched;
  const pick = G.ffa ? (f) => 0.05 + f * 0.9 : (f) => (team === 0 ? 0.05 + f * 0.32 : 0.95 - f * 0.32);
  const tries = [];
  if (i !== null) tries.push(pick((i + 0.5) / Math.max(1, n)));
  for (let k = 0; k < 40; k++) tries.push(pick(G.rng()));
  for (const f of tries) {
    for (const nudge of [0, 20, -20, 40, -40, 80, -80, 120, -120]) {
      const x = Math.max(30, Math.min(MAP.W - 30, f * MAP.W + nudge));
      const y = G.terrain.groundBelow(x, 0);
      if (y !== null && y > 40 && !G.terrain.solid(x, y - HERO_MID * 2)) return { x, y };
    }
  }
  const x = pick(0.5) * MAP.W;
  return { x, y: G.terrain.groundBelow(x, 0) ?? MAP.H / 2 };
}

// Free for all: a perch each (heroes share them when there are more heroes than perches), as far apart as
// they can be, across the field and in height. Someone joining later gets the perch farthest from anyone
// standing. null if there are no perches (or the one picked has been blown away).
function perchSpot(G, i, n) {
  const P = G.terrain.perches;
  if (!P.length) return null;
  let k = 0;
  let slot = 0.5; // where on the perch, from its left (0) to its right (1)
  if (i !== null && n <= P.length) k = perchPlan(G, n)[i];
  else if (i !== null) {
    k = i % P.length;
    slot = (Math.floor(i / P.length) + 0.5) / Math.ceil(n / P.length);
  } else {
    let far = -1;
    P.forEach(([a, b, top], j) => {
      const x = ((a + b) / 2) * MAP.CELL;
      const y = top * MAP.CELL;
      let d = Infinity;
      for (const H of G.heroes.values()) if (H.alive) d = Math.min(d, Math.hypot(H.x - x, H.y - y));
      if (d > far) [far, k] = [d, j];
    });
  }
  const [a, b, top] = P[k];
  for (const f of [slot, slot + 0.2, slot - 0.2, 0.5, 0.2, 0.8]) {
    const x = (a + (b - a) * Math.max(0, Math.min(1, f))) * MAP.CELL;
    const y = G.terrain.groundBelow(x, (top - 6) * MAP.CELL);
    if (y !== null && Math.abs(y - top * MAP.CELL) < 40 && !G.terrain.solid(x, y - HERO_MID * 2)) return { x, y };
  }
  return null;
}

// Which perches n heroes start on: one at random, then each the one farthest from those already picked,
// where being from the lowest perch to the highest counts as far as from one end of the field to the other
// (so they don't all end up as high, or as low, as each other).
function perchPlan(G, n) {
  if (G.perchPlan && G.perchPlan.n === n) return G.perchPlan.picks;
  const P = G.terrain.perches;
  const tops = P.map((p) => p[2]);
  const range = Math.max(1, Math.max(...tops) - Math.min(...tops));
  const apart = (j, k) => Math.abs(P[j][0] + P[j][1] - P[k][0] - P[k][1]) / 2 / A.COLS + Math.abs(P[j][2] - P[k][2]) / range;
  const picks = [Math.floor(G.rng() * P.length)];
  while (picks.length < Math.min(n, P.length)) {
    let far = -1;
    let k = 0;
    P.forEach((p, j) => {
      if (picks.includes(j)) return;
      const d = Math.min(...picks.map((q) => apart(j, q)));
      if (d > far) [far, k] = [d, j];
    });
    picks.push(k);
  }
  G.perchPlan = { n, picks };
  return picks;
}

// The hero's mount: their pet, and how it moves (see MOUNTS).
const mountOf = (H) => A.MOUNTS[H.pet] || A.MOUNTS[0];

// Where something moving along a path ([[t, x, y], ...]) is at time t.
function pathAt(path, t) {
  let i = 1;
  while (i < path.length && path[i][0] < t) i++;
  if (i >= path.length) return [path[path.length - 1][1], path[path.length - 1][2]];
  const [ta, xa, ya] = path[i - 1];
  const [tb, xb, yb] = path[i];
  const k = tb > ta ? Math.max(0, Math.min(1, (t - ta) / (tb - ta))) : 1;
  return [xa + (xb - xa) * k, ya + (yb - ya) * k];
}

function addHero(G, p, team = p.team, i = null, n = 1) {
  if (G.ffa) team = 0;
  const spot = spotFor(G, team, i, n);
  const pet = Number.isInteger(p.pet) && A.MOUNTS[p.pet] ? p.pet : 0;
  const stamina = A.STAMINA * (A.MOUNTS[pet].stamina || 1);
  const face = G.ffa ? (spot.x < MAP.W / 2 ? 1 : -1) : team === 0 ? 1 : -1;
  const H = {
    id: p.id, team, cls: A.SHOTS[p.cls] ? p.cls : 'knight', pet, x: spot.x, y: spot.y, face, angle: 45,
    hp: A.HP, max: A.HP, alive: true, special: 0, items: { heal: 1, double: 1 }, stamina, maxStamina: stamina, away: false,
    fury: false, shield: false, haste: false, twin: false, // power-ups waiting to be used
    ghostWait: 0, gx: spot.x, gy: 0, armed: false, // once knocked out: turns until its ghost bomb is ready, where it floats, and whether it's dropping one
    streak: 0, // shots in a row (their own turns) that hit a foe
    plan: null, // the shot they've locked in this turn: { power, special, alt }
    dbl: false, // DOUBLE used this turn
    busy: 0, hop: null, flapped: false, fallAt: 0, // in the air until busy (their jump, and a bat's flap in it); off the bottom: out at fallAt
    bricks: 0, done: false, // castle: blocks they've built, and whether they're done building
    score: 0, dealt: 0, kos: 0, deaths: 0, best: 0, far: 0, power: 0, lastPower: 0, orbs: 0, haunted: 0,
  };
  G.heroes.set(H.id, H);
  G.order[team].push(H.id);
  return H;
}

function removeHero(G, id) {
  const H = G.heroes.get(id);
  if (!H) return;
  G.heroes.delete(id);
  G.order[H.team] = G.order[H.team].filter((x) => x !== id);
}

const aliveIn = (G, team) => [...G.heroes.values()].filter((H) => H.team === team && H.alive);

// The next turn: the other team if it has anyone standing. Team turns: all its heroes standing at once;
// otherwise its heroes in turn (free for all: the next hero standing, round and round). Returns the first
// hero whose turn it is (null: nobody's left).
function startTurn(G, now) {
  let team = 1 - G.team;
  if (!aliveIn(G, team).length) team = G.team;
  const list = G.order[team];
  let group = [];
  if (G.together) group = list.map((id) => G.heroes.get(id)).filter((h) => h && h.alive);
  else {
    for (let k = 0; k < list.length && !group.length; k++) {
      const h = G.heroes.get(list[(G.next[team] + k) % list.length]);
      if (h && h.alive) {
        group = [h];
        G.next[team] = (G.next[team] + k + 1) % list.length;
      }
    }
  }
  if (!group.length) return null;
  G.team = team;
  G.turn += 1;
  G.group = group.map((h) => h.id);
  G.active = G.group[0];
  G.phase = 'aim';
  G.wind = Math.round((G.rng() * 2 - 1) * G.level.wind);
  G.endsAt = now + G.level.turnMs + (G.together ? A.TOGETHER.ms : 0);
  for (const H of group) {
    // Your shield lasts until now; HASTE doubles how far you can go this turn.
    H.shield = false;
    H.maxStamina = A.STAMINA * (mountOf(H).stamina || 1) * (H.haste ? A.ORBS.haste.stamina : 1);
    H.haste = false;
    H.stamina = H.maxStamina;
    H.power = 0;
    H.plan = null;
    H.dbl = false;
    H.busy = 0;
    H.hop = null;
    H.flapped = false;
    if (G.specials) H.special = Math.min(A.SPECIAL_MAX, H.special + A.SPECIAL_PER_TURN);
  }
  const H = group[0];
  if (G.turn === 1 || (G.turn % A.ORB.every === 1 && G.orbs.length < A.ORB.max)) spawnOrb(G);
  // Ghosts get closer to their next bomb.
  for (const T of G.heroes.values()) if (!T.alive && T.ghostWait > 0) T.ghostWait -= 1;
  return H;
}

// A power-up, floating somewhere over the middle of the field, in the open and not too near another.
function spawnOrb(G) {
  const kinds = Object.keys(A.ORBS);
  for (let k = 0; k < 40; k++) {
    const x = MAP.W * (0.3 + G.rng() * 0.4);
    const ground = G.terrain.groundBelow(x, 0);
    const y = Math.round(Math.max(90, (ground === null ? MAP.H * 0.65 : ground) - 110 - G.rng() * 220));
    const T = G.terrain;
    if ([[0, 0], [0, A.ORB.r], [0, -A.ORB.r], [A.ORB.r, 0], [-A.ORB.r, 0]].some(([dx, dy]) => T.solid(x + dx, y + dy))) continue;
    if (G.orbs.some((o) => Math.hypot(o.x - x, o.y - y) < 200)) continue;
    const o = { id: ++G.orbSeq, kind: kinds[Math.floor(G.rng() * kinds.length)], x: Math.round(x), y };
    G.orbs.push(o);
    return o;
  }
  return null;
}

// The shooter takes a power-up their shot hit (a ghost's bomb goes straight through them).
function grab(G, H, orbId, t, events) {
  if (!H.alive) return;
  const i = G.orbs.findIndex((o) => o.id === orbId);
  if (i < 0) return;
  const [o] = G.orbs.splice(i, 1);
  events.push({ t: Math.round(t), type: 'orb', id: H.id, orb: o.id, kind: o.kind, x: o.x, y: o.y });
  H.orbs += 1;
  if (o.kind === 'potion') {
    const before = H.hp;
    H.hp = Math.min(H.max, H.hp + A.ORBS.potion.hp);
    if (H.hp > before) events.push({ t: Math.round(t), type: 'heal', id: H.id, d: H.hp - before });
  } else if (o.kind === 'fury') H.fury = true;
  else if (o.kind === 'shield') H.shield = true;
  else if (o.kind === 'haste') H.haste = true;
  else if (o.kind === 'triple') H.twin = true;
}

// A hero whose turn it is, standing, who hasn't locked in their shot yet.
const mine = (G, id) => {
  const H = G.heroes.get(id);
  return G.phase === 'aim' && H && H.alive && !H.plan && G.group.includes(id) ? H : null;
};

// Walk the active hero dir (-1 or 1) for dt seconds, along the ground, while their stamina lasts (their
// mount sets how fast, and how high a step they can climb). Returns 'fell' if they walked off into the drop,
// { warp } if they walked into a portal (and came out of its twin: { warp, fell } if there was nothing
// under that), or { bounce } if they stepped onto a trampoline (a jump for the screens to play, like jump's).
function walk(G, id, dir, dt, now = 0) {
  const H = mine(G, id);
  if (!H || !dir) return null;
  H.face = dir;
  if (onSpring(G, H.x, H.y)) return { bounce: spring(G, H, now, dir) };
  const M = mountOf(H);
  const climb = A.CLIMB * (M.climb || 1);
  let left = Math.min(H.stamina, A.WALK_SPEED * (M.speed || 1) * dt);
  while (left > 0) {
    const nx = H.x + dir * Math.min(2, left);
    left -= 2;
    if (nx < 12 || nx > MAP.W - 12) break;
    const y = G.terrain.standAt(nx, H.y, climb);
    if (y === false) break; // a wall
    if (y === null && M.sure) break; // a goat stops at the edge of the drop
    const was = portalAt(G, H.x, H.y);
    H.stamina = Math.max(0, H.stamina - 2);
    H.x = nx;
    if (y === null) {
      knockOut(G, H, null, 0, [], 'fell');
      return 'fell';
    }
    H.y = y;
    const gate = portalAt(G, H.x, H.y);
    if (gate && gate !== was) return warp(G, H, gate);
    if (onSpring(G, H.x, H.y)) return { bounce: spring(G, H, now, dir) };
  }
  return 'ok';
}

// ---- trampolines and portals (free-for-all battlefields) -------------------------------
const onSpring = (G, x, y) => G.terrain.kind(x, y) === 6;
const portalAt = (G, x, y) => G.terrain.portals.find((p) => Math.abs(x - p.x) < A.PORTAL.r && Math.abs(y - p.y) < 50) || null;

// Through a portal: out of its twin, a step past it the way it faces, onto the ground there (or falling to
// whatever's under it: off the bottom, a KO).
function warp(G, H, gate) {
  const twin = G.terrain.portals.find((p) => p.pair === gate.pair && p !== gate);
  const from = [Math.round(H.x), H.y];
  H.x = Math.max(20, Math.min(MAP.W - 20, twin.x + twin.side * (A.PORTAL.r + 14)));
  H.face = twin.side;
  const y = G.terrain.groundBelow(H.x, twin.y - 60);
  const w = { id: H.id, from, to: [Math.round(H.x), y ?? MAP.H + 80], pair: gate.pair, face: H.face };
  if (y === null) {
    knockOut(G, H, null, 0, [], 'fell');
    return { warp: w, fell: true };
  }
  H.y = y;
  return { warp: w };
}

// Where a trampoline at (x, y) throws a hero going dir: a jump onto the nearest perch higher up that way
// (the next ones if it can't get there, then the other way), the first arc that lands on it; or, if none
// does, straight up and down again.
function fling(G, x, y, dir) {
  const T = G.terrain;
  const g = A.JUMP.grav;
  const C = MAP.CELL;
  const spots = T.perches.map(([a, b, top]) => ({ a: a * C, b: b * C, y: top * C, x: ((a + b) / 2) * C })).filter((q) => q.y < y - 40);
  const near = (q, r) => Math.abs(q.x - x) - Math.abs(r.x - x);
  const ahead = spots.filter((q) => (q.x - x) * dir > 0).sort(near).slice(0, 3);
  const behind = spots.filter((q) => (q.x - x) * dir <= 0).sort(near).slice(0, 2);
  for (const q of ahead.concat(behind)) {
    for (const lift of [140, 240, 360, 500]) {
      for (const f of [0.5, 0.3, 0.7]) {
        const tx = q.a + (q.b - q.a) * f;
        const ty = T.groundBelow(tx, q.y - 60);
        if (ty === null || Math.abs(ty - q.y) > 40) continue; // that bit of the perch is gone
        const apex = Math.min(y, ty) - lift;
        const vy = -Math.sqrt(2 * g * (y - apex));
        const time = -vy / g + Math.sqrt((2 * (ty - apex)) / g);
        const j = A.hop(T, x, y, (tx - x) / time, vy);
        if (!j.fell && j.x >= q.a - 8 && j.x <= q.b + 8 && Math.abs(j.y - ty) < 30) return j;
      }
    }
  }
  return A.hop(T, x, y, 0, -A.SPRING.up);
}

// The hero bounces off the trampoline they're on: like a jump (no walk used), for the screens to play.
function spring(G, H, now, dir) {
  const j = fling(G, H.x, H.y, dir);
  return leap(G, H, now, [{ t: 0, x: Math.round(H.x), y: H.y }], j);
}

// A jump (or a bounce) worked out: the hero goes along its path, and lands (or falls off the bottom: a KO
// once they've fallen). boings: when (and where) a trampoline threw them, for the screens.
function leap(G, H, now, boings, j, flap = false) {
  if (!flap && Math.abs(j.x - H.x) > 4) H.face = j.x > H.x ? 1 : -1;
  H.x = Math.round(j.x);
  H.y = j.y;
  H.busy = now + j.t;
  H.hop = { t0: now, path: j.path };
  H.flapped = flap;
  H.fallAt = j.fell ? now + j.t : 0;
  return { id: H.id, path: j.path, t: j.t, fell: j.fell, flap, x: H.x, y: H.y, stamina: Math.round(H.stamina), boings };
}

// Jump the way they face (their mount sets how far and how high, and what it costs). Worked out in full
// now: returns the path for the screens to play, how long it takes (they can't do anything else until
// they land), and whether it ends off the bottom (a KO once they've fallen: see fallNow). A bat can jump
// once more in mid-air (a flap: half the cost, a little lower), from wherever it is on its way.
// null: not now, or not enough stamina left.
function jump(G, id, now) {
  const H = mine(G, id);
  if (!H) return null;
  const M = mountOf(H);
  let from = [H.x, H.y];
  const flap = now < H.busy;
  if (flap) {
    if (!M.flap || H.flapped || !H.hop) return null;
    from = pathAt(H.hop.path, now - H.hop.t0);
  }
  if (!flap && onSpring(G, H.x, H.y)) return spring(G, H, now, H.face);
  const cost = Math.round(A.JUMP.cost * (M.jumpCost || 1) * (flap ? 0.5 : 1));
  if (H.stamina < cost) return null;
  let j = A.hop(G.terrain, from[0], from[1], H.face * A.JUMP.vx * (M.jumpX || 1), -A.JUMP.vy * (M.jumpY || 1) * (flap ? 0.85 : 1), M.glide || 0);
  H.stamina = Math.max(0, H.stamina - cost);
  const boings = [];
  if (!j.fell && onSpring(G, j.x, j.y)) {
    // Landed on a trampoline: off they go again, on from there.
    const b = fling(G, j.x, j.y, H.face);
    boings.push({ t: j.t, x: Math.round(j.x), y: j.y });
    j = { path: j.path.concat(b.path.slice(1).map(([t, x, y]) => [t + j.t, x, y])), x: b.x, y: b.y, t: j.t + b.t, fell: b.fell };
  }
  return leap(G, H, now, boings, j, flap);
}

// Heroes who jumped off the bottom are out once they've fallen. Returns their ids (null: nobody).
function fallNow(G, now) {
  const out = [];
  for (const H of G.heroes.values()) {
    if (!H.fallAt || now < H.fallAt) continue;
    H.fallAt = 0;
    if (!H.alive) continue;
    knockOut(G, H, null, 0, [], 'fell');
    out.push(H.id);
  }
  return out.length ? out : null;
}

function aim(G, id, angle, face) {
  const H = mine(G, id);
  if (!H) return false;
  if (Number.isFinite(Number(angle))) H.angle = Math.max(A.ANGLE_MIN, Math.min(A.ANGLE_MAX, Math.round(Number(angle))));
  if (face === 1 || face === -1) H.face = face;
  return true;
}

function useItem(G, id, item) {
  const H = mine(G, id);
  if (!H || !A.ITEMS[item] || !H.items[item]) return false;
  if (item === 'heal') {
    if (H.hp >= H.max) return false;
    H.hp = Math.min(H.max, H.hp + A.ITEMS.heal.hp);
  }
  if (item === 'double') {
    if (H.dbl) return false;
    H.dbl = true;
  }
  H.items[item] = 0;
  return true;
}

// ---- castle: the building phase --------------------------------------------------------------
// A hero drops a block on column `bx` (in blocks): on their own side, landing on whatever's highest under
// it, not too high, not on anyone. Returns it, [column, top row, team, hero], or null.
function build(G, id, bx) {
  const H = G.heroes.get(id);
  const C = A.CASTLE;
  if (G.phase !== 'build' || !H || H.done || H.bricks >= C.per) return null;
  bx = Math.floor(Number(bx));
  if (!Number.isFinite(bx) || bx < 0 || bx >= A.COLS / C.block) return null;
  const x0 = bx * C.block * MAP.CELL;
  const x1 = x0 + C.block * MAP.CELL;
  const side = H.team === 0 ? [0, MAP.W * C.zone] : [MAP.W * (1 - C.zone), MAP.W];
  if (x0 < side[0] || x1 > side[1]) return null;
  const top = G.terrain.landing(bx, C.block);
  if (top === null || top * MAP.CELL < C.top) return null;
  if ([...G.heroes.values()].some((T) => T.alive && T.x > x0 - 16 && T.x < x1 + 16)) return null;
  G.terrain.brick(bx * C.block, top, C.block, 7 + H.team);
  H.bricks += 1;
  const b = [bx, top, H.team, H.id];
  G.bricks.push(b);
  return b;
}

// Takes back the hero's last block (not if another is sitting on it). Returns it, or null.
function unbuild(G, id) {
  const H = G.heroes.get(id);
  const C = A.CASTLE;
  if (G.phase !== 'build' || !H || H.done) return null;
  for (let i = G.bricks.length - 1; i >= 0; i--) {
    const [bx, top] = G.bricks[i];
    if (G.bricks[i][3] !== id) continue;
    for (let cx = bx * C.block; cx < (bx + 1) * C.block; cx++) {
      const k = top > 0 ? G.terrain.cells[(top - 1) * A.COLS + cx] : 0;
      if (k === 7 || k === 8) return null;
    }
    G.terrain.unbrick(bx * C.block, top, C.block);
    H.bricks -= 1;
    return G.bricks.splice(i, 1)[0];
  }
  return null;
}

// A hero's done building (or isn't).
function doneBuilding(G, id, done = true) {
  const H = G.heroes.get(id);
  if (G.phase !== 'build' || !H) return false;
  H.done = Boolean(done);
  return true;
}

// Is everyone who's here done building (and is anyone here)?
function built(G, here = () => true) {
  const live = [...G.heroes.values()].filter((H) => here(H.id));
  return live.length > 0 && live.every((H) => H.done);
}

// ---- ghosts --------------------------------------------------------------------------
// A ghost floats to (x, y), anywhere over the field (any time; without y, it keeps its height). Returns
// where it is, [x, y], or null if it isn't a ghost (or its bomb is on its way).
function haunt(G, id, x, y) {
  const H = G.heroes.get(id);
  if (!H || H.alive || H.armed || !Number.isFinite(Number(x))) return null;
  [H.gx, H.gy] = A.ghostAt(Number(x), Number.isFinite(Number(y)) && y !== null ? Number(y) : H.gy);
  return [H.gx, H.gy];
}

// A ghost whose bomb is ready drops it where it floats: it falls once the turn's shot has landed.
function arm(G, id) {
  const H = G.heroes.get(id);
  if (!H || H.alive || H.armed || H.ghostWait > 0 || G.phase !== 'aim') return false;
  H.armed = true;
  return true;
}

// The ghosts' bombs, falling one after another from `t0` (ms into the shot `out`). Returns when the last
// one is done (or t0 if there are none).
function ghostBombs(G, out, t0) {
  let t = t0;
  let end = t0;
  for (const H of G.heroes.values()) {
    if (H.alive || !H.armed) continue;
    H.armed = false;
    H.ghostWait = A.GHOST.every;
    const from = { x: H.gx, y: H.gy + 24, vx: 0, vy: 120 };
    out.events.push({ t: Math.round(t), type: 'ghost', id: H.id, x: H.gx, y: H.gy });
    const dealt = H.dealt;
    end = Math.max(end, shell(G, H, A.GHOST.bomb, 0, 0, t, out, from));
    H.haunted += H.dealt - dealt;
    t += 300;
  }
  return end;
}

// A turn that ran out (or ended without a shot) with ghost bombs waiting: they fall on their own. Returns
// a shot for the screens to play, or null if no ghost is dropping one.
function ghostVolley(G, now) {
  if (![...G.heroes.values()].some((H) => !H.alive && H.armed)) return null;
  const out = { id: null, ghost: true, shells: [], events: [], total: 0 };
  ghostBombs(G, out, 0);
  out.total = Math.max(500, ...out.shells.map((s) => s.end));
  out.slow = out.events.filter((e) => e.type === 'ko').length;
  G.phase = 'fly';
  G.endsAt = now + out.total + A.SHOW_MS + out.slow * A.SLOWMO_EXTRA;
  return out;
}

// ---- firing --------------------------------------------------------------------------
// A hero locks in their shot (FIRE): the angle and facing they're aiming at, the power, which shot. It
// flies when everyone's ready (see ready and volley). false: not now (not their turn, already locked in,
// or in the air).
function lock(G, id, data, now) {
  const H = mine(G, id);
  if (!H || now < H.busy) return false;
  aim(G, id, data?.angle, data?.face);
  const power = Math.max(0, Math.min(100, Number(data?.power) || 0));
  const special = (data?.shot === 'special' || Boolean(data?.special)) && G.specials && H.special >= A.SPECIAL_MAX;
  H.plan = { power, special, alt: !special && data?.shot === 'two' };
  H.power = power;
  return true;
}

// Is everyone whose turn it is ready: every hero standing who's here (`here(id)`: their phone's
// connected) has locked in, and someone has?
function ready(G, here = () => true) {
  const live = G.group.map((id) => G.heroes.get(id)).filter((H) => H && H.alive && (H.plan || here(H.id)));
  return live.length > 0 && live.every((H) => H.plan);
}

// Fire! Every locked-in shot of the heroes whose turn it is (or just `ids`), together, a moment apart: every
// shell's path, what each blast does, who falls, then the ghosts' bombs. Returns what the screens need to
// play it out: { id (one shooter) or team, shooters: [{ id, angle, face, power, special, alt }], shells:
// [{ kind, t0, path, booms, by }], events, total, hype (how it went, for the callouts), slow (knockouts:
// each one plays in slow motion) }. null if nobody had locked in.
function volley(G, now, ids = G.group) {
  const shooters = ids.map((id) => G.heroes.get(id)).filter((H) => H && H.alive && H.plan);
  if (!shooters.length) return null;
  const out = { id: shooters.length === 1 ? shooters[0].id : null, team: G.team, wind: G.wind, shooters: [], shells: [], events: [], total: 0 };
  let last = 0;
  const hypes = [];
  shooters.forEach((H, i) => {
    const foes = [...G.heroes.values()].filter((T) => T.alive && foe(G, H, T));
    const e0 = out.events.length;
    const s0 = out.shells.length;
    const { def, end, info } = shoot(G, H, out, i * A.TOGETHER.gap);
    out.shooters.push(info);
    last = Math.max(last, end);
    hypes.push({ id: H.id, ...hypeOf(G, H, def, { events: out.events.slice(e0), shells: out.shells.slice(s0) }, foes) });
  });
  if (shooters.length === 1) Object.assign(out, out.shooters[0], { id: shooters[0].id });
  out.hype = together(hypes);
  // Then the ghosts' bombs, once it's all landed.
  ghostBombs(G, out, last + 350);
  out.total = Math.max(500, ...out.shells.map((s) => s.end));
  out.slow = out.events.filter((e) => e.type === 'ko').length;
  G.phase = 'fly';
  G.endsAt = now + out.total + A.SHOW_MS + out.slow * A.SLOWMO_EXTRA;
  return out;
}

// One hero's locked-in shot, from `t0` (ms into the volley `out`): `count` shells at once (fanned out) or one
// after another (`gap`); DOUBLE and TWIN SHOT fire it again, FURY hits harder. Returns the shot fired, when
// it's done, and what the screens need about it.
function shoot(G, H, out, t0) {
  const { power, special, alt } = H.plan;
  const kit = A.SHOTS[H.cls];
  const def = special ? kit.special.shot : alt ? kit.alt.shot : kit.shot;
  if (special) H.special = 0;
  H.lastPower = power;
  G.mult = H.fury ? A.ORBS.fury.mult : 1;
  const rounds = 1 + (H.dbl ? 1 : 0) + (H.twin ? 1 : 0);
  const info = { id: H.id, special, alt, angle: H.angle, face: H.face, power, fury: H.fury, twin: H.twin };
  H.fury = false;
  H.twin = false;
  H.dbl = false;
  H.plan = null;
  const volley = [];
  const n = def.count || 1;
  for (let i = 0; i < n; i++) volley.push({ t0: def.gap ? i * def.gap : 0, off: def.spread ? (i - (n - 1) / 2) * def.spread : 0 });
  let start = t0;
  let end = t0;
  for (let round = 0; round < rounds; round++) {
    for (const v of volley) {
      if (!H.alive && !def.teleport) break;
      end = Math.max(end, shell(G, H, def, power, v.off, start + v.t0, out));
    }
    start = end + 350;
  }
  G.mult = 1;
  return { def, end, info };
}

// One hero fires now, on their own (their shot locked in and fired at once).
function fire(G, id, data, now) {
  if (!lock(G, id, data, now)) return null;
  return volley(G, now, [id]);
}

// How a team's volley went, from each shooter's: knockouts add up, foes hit too (each once), a bullseye or
// an own goal from anyone counts. `who`: the shooter it was most about (for the callout's name), `hot`:
// the one on the longest run of hits.
function together(list) {
  if (list.length === 1) return { ...list[0], who: list[0].id, hot: list[0].id };
  const hit = new Set(list.flatMap((h) => h.ids));
  const best = list.slice().sort((a, b) => b.kos - a.kos || Number(b.direct) - Number(a.direct) || b.hits - a.hits)[0];
  const hot = list.slice().sort((a, b) => b.streak - a.streak)[0];
  return {
    kos: list.reduce((n, h) => n + h.kos, 0), hits: hit.size, ids: [...hit], direct: list.some((h) => h.direct),
    own: list.some((h) => h.own), ownKo: list.some((h) => h.ownKo), self: !hit.size && list.some((h) => h.self),
    close: !hit.size && list.some((h) => h.close), streak: hot.streak, who: best.id, hot: hot.id,
  };
}

// How the shot went, for the screens' callouts: foes knocked out and hit, a direct hit, hurting your own
// side (or yourself), a near miss, and how many of your shots in a row have hit a foe.
function hypeOf(G, H, def, out, foes) {
  const hit = new Set();
  let kos = 0;
  let direct = false;
  let own = false;
  let ownKo = false;
  let self = false;
  for (const e of out.events) {
    const T = G.heroes.get(e.id);
    if (!T) continue;
    if (e.type === 'dmg' && e.by === H.id) {
      if (T === H) self = true;
      else if (foe(G, H, T)) {
        hit.add(T.id);
        if (e.direct) direct = true;
      } else own = true;
    } else if (e.type === 'ko') {
      if (e.by === H.id) kos += 1;
      else if (T !== H && !foe(G, H, T) && e.why !== 'drowned') ownKo = true;
    }
  }
  H.streak = hit.size ? H.streak + 1 : 0;
  // A near miss: nothing hit, but a blast landed close to a foe.
  let close = false;
  if (!hit.size) {
    for (const s of out.shells.filter((sh) => sh.by === H.id)) {
      for (const b of s.booms) if (foes.some((T) => Math.hypot(T.x - b.x, T.y - HERO_MID - b.y) < (b.r || def.r) + HERO_R + 60)) close = true;
    }
  }
  return { kos, hits: hit.size, ids: [...hit], direct, own, ownKo, self, close, streak: H.streak };
}

// One shell: fly it, blow it up (and bounce it, roll it, split it, burst it), apply what happens.
// `from`: where and how fast it starts, for shells that come out of another (splits, bomblets, a ghost's
// bomb); otherwise it leaves the hero's hands. Returns when it's all done (ms).
function shell(G, H, def, power, off, t0, out, from = null) {
  const heroes = () => [...G.heroes.values()].filter((h) => h.alive).map((h) => ({ id: h.id, x: h.x, y: h.y }));
  let s = from || A.launch(H.x, H.y, H.face, H.angle + off, power);
  const record = { kind: def.kind, big: def.big || 1, t0, path: [], booms: [], end: t0, by: H.id };
  out.shells.push(record);
  let t = t0;
  let done = t0;
  let bounces = def.bounce || 0;
  for (;;) {
    const flight = A.fly(G.terrain, heroes(), from ? null : H.id, s, def, G.wind, G.orbs);
    for (const p of flight.path) record.path.push([Math.round(t + p[0]), p[1], p[2]]);
    for (const g of flight.grabs) grab(G, H, g.id, t + g.t, out.events);
    t += flight.end.t;
    let end = flight.end;
    if (end.hit === 'gone') break;
    if (end.hit === 'split') {
      // The top of its arc: it splits into several, fanning out.
      const child = { ...def, split: 0, big: 0.8 };
      for (let i = 0; i < def.split; i++) {
        const k = i - (def.split - 1) / 2;
        done = Math.max(done, shell(G, H, child, power, 0, t, out, { x: end.x, y: end.y, vx: end.vx + k * 110, vy: end.vy }));
      }
      break;
    }
    if (end.hit === 'ground' && def.roll) {
      const rolled = roll(G, H, end, def, t, record);
      t = rolled.t;
      end = rolled.end;
      if (end.hit === 'gone') break;
    }
    boom(G, H, def, end, t, record, out);
    if (def.cluster) {
      // Bomblets, flung up and out from the blast.
      const c = def.cluster;
      const bit = { kind: 'shard', dmg: c.dmg, r: c.r, crater: c.crater, big: 0.6 };
      for (let i = 0; i < c.n; i++) {
        const vx = -260 + (520 * (i + 0.5)) / c.n + (G.rng() - 0.5) * 80;
        done = Math.max(done, shell(G, H, bit, 0, 0, t, out, { x: end.x, y: end.y - 10, vx, vy: -380 - G.rng() * 200 }));
      }
    }
    if (end.hit !== 'ground' || bounces <= 0) break;
    bounces -= 1;
    // Off it goes again, a little slower.
    s = { x: end.x, y: end.y - 8, vx: (end.vx || 0) * 0.75, vy: -Math.abs(end.vy || 0) * 0.55 };
  }
  record.end = t;
  return Math.max(t, done);
}

// A shell that lands and rolls: along the ground the way it was going, over bumps, down slopes, until it
// has rolled its distance, meets a wall or a hero (then it blows), or rolls off into the drop.
const ROLL_SPEED = 300;
function roll(G, H, end, def, t, record) {
  const dir = Math.sign(end.vx || 0) || H.face;
  let x = end.x;
  let y = G.terrain.groundBelow(x, end.y - 16);
  if (y === null) return { t, end };
  let left = def.roll;
  let n = 0;
  while (left > 0) {
    const nx = x + dir * 4;
    if (nx < 4 || nx > MAP.W - 4) return { t, end: { x, y: y - 8, hit: 'gone' } };
    const ny = G.terrain.standAt(nx, y);
    if (ny === false) break; // a wall
    t += (4 / ROLL_SPEED) * 1000;
    if (ny === null) {
      record.path.push([Math.round(t), Math.round(nx), y], [Math.round(t + 500), Math.round(nx + dir * 40), MAP.H + 80]);
      return { t: t + 500, end: { x: nx, y: MAP.H + 80, hit: 'gone' } };
    }
    x = nx;
    y = ny;
    left -= 4;
    if (++n % 3 === 0) record.path.push([Math.round(t), Math.round(x), y - 8]);
    for (const T of G.heroes.values()) {
      if (!T.alive || T === H) continue;
      if (Math.hypot(T.x - x, T.y - HERO_MID - (y - 8)) < HERO_R + 10) {
        record.path.push([Math.round(t), Math.round(x), y - 8]);
        return { t, end: { x, y: y - 8, hit: 'hero', hero: T.id } };
      }
    }
  }
  record.path.push([Math.round(t), Math.round(x), y - 8]);
  return { t, end: { x, y: y - 8, hit: 'ground' } };
}

// A blast at the end of a shell: dig (or raise) the ground, hurt everyone near, heal teammates, strike
// lightning, move the shooter (Shadow Step), then let anyone left standing on air fall.
function boom(G, H, def, end, t, record, out) {
  const x = Math.round(end.x);
  const y = Math.round(end.y);
  record.booms.push({ t: Math.round(t), x, y, r: def.r, crater: def.crater || 0, grow: def.grow || 0 });
  if (def.grow) {
    G.terrain.grow(x, y, def.grow);
    G.craters.push([x, y, def.grow, 1]);
  } else if (def.crater) {
    G.terrain.carve(x, y, def.crater);
    G.craters.push([x, y, def.crater, 0]);
  }
  const hits = new Map();
  const directs = new Set();
  const boost = sudden(G);
  for (const T of G.heroes.values()) {
    if (!T.alive) continue;
    const d = Math.hypot(T.x - x, T.y - HERO_MID - y);
    if (d > def.r + HERO_R) continue;
    const direct = end.hit === 'hero' && end.hero === T.id;
    let dmg = def.dmg * (1 - 0.5 * Math.min(1, d / def.r));
    if (direct) {
      dmg = def.dmg * (def.direct || 1.25);
      directs.add(T.id);
    }
    hits.set(T.id, Math.round(dmg * boost));
  }
  if (def.bolt) {
    for (const T of G.heroes.values()) {
      if (T.alive && Math.abs(T.x - x) < def.boltR) hits.set(T.id, (hits.get(T.id) || 0) + Math.round(def.bolt * boost));
    }
    out.events.push({ t: Math.round(t), type: 'bolt', x, r: def.boltR });
  }
  // A power-up caught in the blast is the shooter's too.
  for (const o of [...G.orbs]) if (Math.hypot(o.x - x, o.y - y) < def.r + A.ORB.r) grab(G, H, o.id, t, out.events);
  let drained = 0;
  for (const [tid, raw] of hits) {
    const T = G.heroes.get(tid);
    // FURY on the shot hits harder; a SHIELD takes half, and a turtle a little.
    const dmg = Math.round(raw * G.mult * (T && T.shield ? A.ORBS.shield.guard : 1) * (T ? mountOf(T).guard || 1 : 1));
    if (!T || !T.alive || dmg <= 0) continue;
    T.hp -= dmg;
    const enemy = foe(G, H, T);
    const e = { t: Math.round(t), type: 'dmg', id: tid, d: dmg, by: H.id };
    if (directs.has(tid)) e.direct = true;
    out.events.push(e);
    if (enemy) {
      H.score += dmg;
      H.dealt += dmg;
      H.best = Math.max(H.best, dmg);
      H.far = Math.max(H.far, Math.round(Math.abs(T.x - (H.alive ? H.x : H.gx))));
      drained += dmg;
      if (G.specials) {
        if (H.alive) H.special = Math.min(A.SPECIAL_MAX, H.special + dmg * A.SPECIAL_PER_DMG);
        T.special = Math.min(A.SPECIAL_MAX, T.special + dmg * A.SPECIAL_PER_HURT);
      }
    }
    if (T.hp <= 0) knockOut(G, T, H, t, out.events);
  }
  if (def.heal) {
    for (const T of G.heroes.values()) {
      if (!T.alive || !ally(G, H, T) || Math.hypot(T.x - x, T.y - y) > def.healR) continue;
      const before = T.hp;
      T.hp = Math.min(T.max, T.hp + def.heal);
      if (T.hp > before) out.events.push({ t: Math.round(t), type: 'heal', id: T.id, d: T.hp - before });
    }
  }
  if (def.drain && drained && H.alive) {
    const before = H.hp;
    H.hp = Math.min(H.max, H.hp + Math.round(drained * def.drain));
    if (H.hp > before) out.events.push({ t: Math.round(t), type: 'heal', id: H.id, d: H.hp - before });
  }
  if (def.teleport && H.alive) {
    const y2 = G.terrain.groundBelow(x, Math.max(0, y - 60));
    if (y2 !== null) {
      H.x = Math.max(12, Math.min(MAP.W - 12, x));
      H.y = y2;
      out.events.push({ t: Math.round(t), type: 'tele', id: H.id, x: Math.round(H.x), y: H.y });
    }
  }
  settle(G, H, t, out.events);
}

// After the ground changes: heroes buried by a mound climb out on top; heroes over a hole drop to the
// ground below, or off the bottom (a KO, to whoever blew the hole if it was a foe).
function settle(G, H, t, events) {
  for (const T of G.heroes.values()) {
    if (!T.alive) continue;
    let y = T.y;
    let up = 0;
    while (G.terrain.solid(T.x, y - 1) && up < 300) {
      y -= MAP.CELL;
      up += MAP.CELL;
    }
    const ground = G.terrain.groundBelow(T.x, y);
    if (ground === null) {
      events.push({ t: Math.round(t), type: 'fall', id: T.id, y: MAP.H + 80, out: true });
      knockOut(G, T, foe(G, H, T) ? H : null, t, events, 'fell');
    } else if (ground !== T.y) {
      events.push({ t: Math.round(t), type: 'fall', id: T.id, y: ground });
      T.y = ground;
    }
  }
}

// Out: the hero becomes a ghost, floating over where they fell; its first bomb is ready in a few turns.
function knockOut(G, T, H, t, events, why = 'hp') {
  if (!T.alive) return;
  T.alive = false;
  T.hp = 0;
  T.deaths += 1;
  T.ghostWait = A.GHOST.first;
  [T.gx, T.gy] = A.ghostAt(T.x, A.ghostY(G.terrain, Math.max(40, Math.min(MAP.W - 40, T.x))));
  T.armed = false;
  T.fury = T.shield = T.haste = T.twin = false;
  if (why === 'fell') T.y = MAP.H + 80;
  const enemy = H && foe(G, H, T);
  if (enemy) {
    H.kos += 1;
    H.score += A.KO_POINTS;
  }
  events.push({ t: Math.round(t), type: 'ko', id: T.id, by: enemy ? H.id : null, why });
}

// Sudden death: from turn G.turns on, every hit is SUDDEN_STEP harder each turn (heals aren't).
function sudden(G) {
  return Math.min(A.SUDDEN_MAX, 1 + Math.max(0, G.turn - G.turns) * A.SUDDEN_STEP);
}

// Sudden death floods the field, between turns: when it starts the water fills the lowest dip, then it rises
// every turn. Feet in the water hurt; a hero under it drowns. Returns { water, events } for the screens, or
// null before sudden death.
function flood(G) {
  if (G.turn < G.turns) return null;
  if (G.water === null) {
    let deep = 0;
    for (let x = 4; x < MAP.W; x += 8) {
      const y = G.terrain.groundBelow(x, 0);
      if (y !== null) deep = Math.max(deep, y);
    }
    G.water = Math.min(MAP.H, deep || MAP.H);
  } else G.water = Math.max(A.WATER.top, G.water - A.WATER.rise);
  const events = [];
  for (const H of G.heroes.values()) {
    if (!H.alive || H.y <= G.water) continue;
    if (H.y - HERO_MID > G.water) {
      knockOut(G, H, null, 0, events, 'drowned');
      continue;
    }
    H.hp -= A.WATER.dmg;
    events.push({ t: 0, type: 'dmg', id: H.id, d: A.WATER.dmg, water: true });
    if (H.hp <= 0) knockOut(G, H, null, 0, events, 'drowned');
  }
  return { water: G.water, events };
}

// Who won, or null if it goes on. Teams: 0, 1, or -1 for a draw; the battle ends when a team is wiped out
// (or both are). Free for all: the last hero standing's id, or -1 if nobody is. `now`: end it here anyway
// (the host skipped, or LAST_TURN): the side (or hero) with the most HP wins.
function verdict(G, now = false) {
  if (G.ffa) {
    const up = [...G.heroes.values()].filter((H) => H.alive);
    if (G.heroes.size >= 2 && up.length === 1) return up[0].id;
    if (!up.length) return -1;
    if (!now && G.turn < A.LAST_TURN) return null;
    const most = Math.max(...up.map((H) => H.hp));
    const top = up.filter((H) => H.hp === most);
    return top.length === 1 ? top[0].id : -1;
  }
  const up = [aliveIn(G, 0), aliveIn(G, 1)];
  const had = [G.order[0].length, G.order[1].length];
  if (had[0] && had[1]) {
    if (!up[0].length && !up[1].length) return -1;
    if (!up[0].length) return 1;
    if (!up[1].length) return 0;
  } else if (!up[0].length && !up[1].length) return -1;
  if (!now && G.turn < A.LAST_TURN) return null;
  const hp = up.map((list) => list.reduce((s, h) => s + h.hp, 0));
  return hp[0] === hp[1] ? -1 : hp[0] > hp[1] ? 0 : 1;
}

function finish(G, winner) {
  G.phase = 'over';
  G.winner = winner;
  if (winner === -1 || winner === null) return;
  if (G.ffa) {
    const H = G.heroes.get(winner);
    if (H) H.score += A.FFA_WIN_POINTS;
    return;
  }
  for (const H of G.heroes.values()) if (H.team === winner) H.score += A.WIN_POINTS;
}

// What every screen gets with the room's state: the battlefield (seed and style), whose turn, the wind, the
// water (sudden death), the power-ups ([id, kind, x, y]) and every hero: [id, team, x, y, hp, alive, face,
// angle, special, heal item, double item, stamina, last power, power-ups waiting (1 fury, 2 shield, 4 haste,
// 8 twin, 16 DOUBLE this turn), most stamina, ghost: turns until its bomb is ready (-1 alive), where it
// floats (x), dropping a bomb, where it floats (y), castle: blocks built, done building]. `group`: whose
// turn it is, `ready`: who of them has locked in their shot. `bricks`: the castle blocks [column, top, team].
function stateOf(G) {
  return {
    seed: G.seed, style: G.style, ffa: G.ffa, together: G.together, castle: G.castle, turn: G.turn, turns: Number.isFinite(G.turns) ? G.turns : null, team: G.team, active: G.active,
    group: G.group, ready: G.group.filter((id) => G.heroes.get(id)?.plan), wind: G.wind, phase: G.phase,
    endsAt: G.endsAt, double: false, bricks: G.bricks.map(([bx, top, team]) => [bx, top, team]), winner: G.winner, specials: G.specials, turnMs: G.level.turnMs + (G.together ? A.TOGETHER.ms : 0), boost: Math.round(sudden(G) * 10) / 10,
    water: G.water,
    orbs: G.orbs.map((o) => [o.id, o.kind, o.x, o.y]),
    heroes: [...G.heroes.values()].map((H) => [H.id, H.team, Math.round(H.x), H.y, Math.max(0, H.hp), H.alive ? 1 : 0, H.face, H.angle,
      Math.floor(H.special), H.items.heal, H.items.double, Math.round(H.stamina), H.lastPower,
      (H.fury ? 1 : 0) | (H.shield ? 2 : 0) | (H.haste ? 4 : 0) | (H.twin ? 8 : 0) | (H.dbl ? 16 : 0), Math.round(H.maxStamina),
      H.alive ? -1 : H.ghostWait, H.gx, H.armed ? 1 : 0, H.gy, H.bricks, H.done ? 1 : 0]),
  };
}

module.exports = {
  createArty, addHero, removeHero, startTurn, walk, jump, fallNow, aim, useItem, lock, ready, volley, fire, build, unbuild, doneBuilding, built,
  haunt, arm, ghostVolley, flood,
  verdict, finish, stateOf, aliveIn, spawnOrb, mountOf,
};
