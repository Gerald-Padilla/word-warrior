// Lockpick: the rules both the server and the screens use. Everyone picks locks at the same time, each on
// their own vault. A pick runs round the lock; tap while it's over the gold bar to set a pin, and once
// every pin is set the lock opens and a harder one takes its place. A blue bar hands you a sabotage to
// throw at a rival. In the code the mode is called "heist".
//
// A hero's lock (S) is plain data that only changes through act() and hex(), each at a given moment
// (server ms). The phone runs the same code on its own copy the instant you tap, so there's no lag to
// aim around; the server runs it again on the tap's own time and has the last word.
(function (root) {
  // A full game is three vaults, each harder and worth more than the last; one round is a single vault.
  // tier: how hard its first lock is (see lockOf).
  const VAULTS = [
    { name: 'COPPER', title: 'The Copper Vault', tier: 0, multiplier: 1 },
    { name: 'SILVER', title: 'The Silver Vault', tier: 3, multiplier: 2 },
    { name: 'GOLD', title: 'The Gold Vault', tier: 6, multiplier: 3 },
  ];
  const VAULT_MS = 60000;
  const ONE = { name: 'ONE VAULT', title: 'The Royal Vault', tier: 1, multiplier: 1 };
  const ONE_MS = 90000;

  const LEVELS = {
    easy: { speed: 0.82, width: 1.25 },
    normal: { speed: 1, width: 1 },
    hard: { speed: 1.18, width: 0.86 },
  };

  const HARDEST = 12; // locks stop getting harder here
  const RUSH = 1.8; // holding RUSH: how much faster the pick runs
  const JAM_MS = 900; // a miss: no picking for this long, and the pick crawls
  const JAM_PACE = 0.35;
  const OPEN_MS = 650; // the next lock swings in: nothing moves and taps don't count
  const EARLY = 2; // degrees before a bar that still count
  const GRACE_MS = 45; // a tap this late still counts: screens and fingers lag a little behind
  const PERFECT = 0.36; // the middle part of a gold bar
  const HOLD_MAX = 2; // sabotages you can carry
  const BLUE_CHANCE = 0.21; // how many pins have a blue bar on the way: about as many as there are heroes free to hit

  const POINTS = {
    pin: 10, perfect: 20, combo: 2, comboMax: 20, // a pin, plus this for each one in a row before it
    open: 40, openStep: 10, // a lock, plus this for each step of its difficulty
    first: 25, // the first hero to open that lock
    blue: 10, spare: 25, // a blue bar (spare: when you can't carry more, or sabotage is off)
    sabotage: 15, // hitting a rival with one
  };

  // Sabotages: what they do to the rival they hit, and for how long.
  const SABOTAGES = {
    oil: { name: 'OIL', verb: 'OILED', ms: 6000, color: '#b277ff', text: 'their pick slips round half as fast again' },
    rust: { name: 'RUST', verb: 'RUSTED', ms: 6000, color: '#ff8a3d', text: 'their bars shrink to half the width' },
    smoke: { name: 'SMOKE', verb: 'SMOKED OUT', ms: 7000, color: '#c9c4d6', text: 'they only see the bars near their pick' },
    flip: { name: 'SPRING', verb: 'SPRUNG', ms: 5000, color: '#4de1d0', text: 'their pick keeps jumping into reverse' },
  };
  const SABOTAGE_KEYS = Object.keys(SABOTAGES);
  const OIL_PACE = 1.5;
  const RUST_WIDTH = 0.5;
  const FLIP_MS = 1250; // sprung: it turns round this often
  const HEX_LEAD_MS = 250; // a thrown sabotage lands this much later, so both ends agree when it starts
  const GUARD_MS = 4000; // and nobody can hit the same hero again until this long after it wears off

  // Class perks, one for every two classes.
  const PERKS = {
    wrist: { name: 'STEADY WRIST', text: 'a miss jams you for half as long' },
    hexer: { name: 'DIRTY TRICKS', text: 'your sabotages last 40% longer' },
    eye: { name: 'KEEN EYE', text: 'the perfect part of each gold bar is half as big again' },
    greed: { name: 'GREED', text: '+25% gold for every lock you open' },
    ward: { name: 'WARDED', text: 'sabotages on you last 40% shorter' },
    beat: { name: 'RHYTHM', text: 'your combo bonus grows twice as fast, and higher' },
  };
  const PERK_OF = {
    knight: 'wrist', barbarian: 'wrist', wizard: 'hexer', necromancer: 'hexer', archer: 'eye', ninja: 'eye',
    rogue: 'greed', pirate: 'greed', cleric: 'ward', druid: 'ward', bard: 'beat', valkyrie: 'beat',
  };

  // The same numbers for everyone in a room: pick n of lock b of this vault.
  function roll(seed, a, b, c) {
    let h = (seed ^ Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b) ^ Math.imul(c + 1, 0xc2b2ae35)) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  }

  const norm = (deg) => ((deg % 360) + 360) % 360;
  const diff = (a, b) => ((a - b + 540) % 360 + 360) % 360 - 180; // a from b, -180 to 180

  const METALS = ['IRON', 'COPPER', 'BRONZE', 'SILVER', 'GOLD', 'RUBY', 'OBSIDIAN'];

  // Lock n of a vault (R: { seed, tier, level, mult, sab, start }). Harder locks are faster with narrower
  // bars and more pins; a TWIST lock turns the pick round after every pin, a DRIFT lock's bars slide about.
  function lockOf(R, n) {
    const d = Math.min(HARDEST, R.tier + n);
    const lv = LEVELS[R.level] || LEVELS.normal;
    const twist = d >= 2 && roll(R.seed, n, 90, 0) < 0.45;
    const drift = d >= 4 && roll(R.seed, n, 90, 1) < 0.42;
    return {
      d, twist, drift,
      pins: 3 + Math.min(3, Math.floor(d / 3)),
      speed: (135 + 13 * d) * lv.speed, // degrees a second
      half: (19 - 0.85 * d) * lv.width, // half a gold bar, in degrees
      dir: roll(R.seed, n, 90, 2) < 0.5 ? 1 : -1,
      metal: Math.min(METALS.length - 1, Math.floor(d / 2)),
      kind: twist && drift ? 'MASTER' : twist ? 'TWIST' : drift ? 'DRIFT' : 'PLAIN',
    };
  }
  const blueHalf = (lock) => Math.max(6, lock.half * 0.7);

  // Where a bar is at a moment: a drifting lock's bars slide back and forth.
  function barAt(R, lock, at, t) {
    return lock.drift ? norm(at + 16 * Math.sin(((t - R.start) / 2600) * Math.PI * 2)) : at;
  }

  // The bars for the pin S is on: ahead of the pick, never too close to it from either side.
  function setBars(S, R, lock) {
    const gap = 85 + Math.round(roll(R.seed, S.n, S.pin, 3) * 190);
    S.bar = norm(Math.round(S.a) + S.dir * gap);
    S.blue = null;
    if (roll(R.seed, S.n, S.pin, 4) < BLUE_CHANCE) {
      const u = roll(R.seed, S.n, S.pin, 5);
      const at = gap >= 130 ? 45 + u * (gap - 90) : gap + 50 + u * 90;
      S.blue = norm(Math.round(S.a) + S.dir * Math.round(at));
      S.gift = SABOTAGE_KEYS[Math.floor(roll(R.seed, S.n, S.pin, 6) * SABOTAGE_KEYS.length)];
    }
  }

  function create(R, t, perk = null) {
    const S = {
      n: 0, pin: 0, a: 0, t, dir: 1, rush: false, hold: 0, jam: 0, bar: 0, blue: null, gift: null,
      combo: 0, best: 0, gold: 0, opened: 0, hits: 0, perfects: 0, misses: 0, sent: 0,
      held: [], fx: {}, guard: 0, perk, seq: 0,
    };
    const lock = lockOf(R, 0);
    S.dir = lock.dir;
    setBars(S, R, lock);
    return S;
  }

  const active = (S, kind, t) => Boolean(S.fx[kind]) && t >= S.fx[kind].from && t < S.fx[kind].until;

  // How fast the pick is running at a moment, in degrees a millisecond (negative: anticlockwise).
  function pace(S, R, lock, t) {
    if (t < S.hold) return 0;
    let v = (lock.speed / 1000) * S.dir;
    if (t < S.jam) v *= JAM_PACE;
    else if (S.rush) v *= RUSH;
    if (active(S, 'oil', t)) v *= OIL_PACE;
    if (active(S, 'flip', t) && Math.floor((t - S.fx.flip.from) / FLIP_MS) % 2 === 0) v = -v;
    return v;
  }

  // Where the pick is at t: its speed only changes at a handful of known moments, so add up the stretches
  // between them.
  function angleAt(S, R, t) {
    if (t <= S.t) return S.a;
    const lock = lockOf(R, S.n);
    const marks = [S.hold, S.jam];
    for (const k of ['oil', 'flip']) if (S.fx[k]) marks.push(S.fx[k].from, S.fx[k].until);
    if (S.fx.flip) for (let m = S.fx.flip.from + FLIP_MS; m < S.fx.flip.until; m += FLIP_MS) marks.push(m);
    let a = S.a;
    let at = S.t;
    for (const m of marks.filter((x) => x > S.t && x < t).sort((x, y) => x - y).concat(t)) {
      a += pace(S, R, lock, (at + m) / 2) * (m - at);
      at = m;
    }
    return norm(a);
  }

  function advance(S, R, t) {
    if (t <= S.t) return;
    S.a = angleAt(S, R, t);
    S.t = t;
  }

  const goldHalf = (S, lock, t) => lock.half * (active(S, 'rust', t) ? RUST_WIDTH : 1);
  const perfectPart = (S) => PERFECT * (S.perk === 'eye' ? 1.5 : 1);

  // A tap. r: 'wait' (the next lock is swinging in) or 'jam' (still jammed): nothing happens; 'miss';
  // 'blue' (with what it gave you); 'pin', or 'open' when that was the last one. pts: the gold it earned.
  function pick(S, R, t) {
    advance(S, R, t);
    if (t < S.hold) return { r: 'wait', pts: 0 };
    if (t < S.jam) return { r: 'jam', pts: 0 };
    const lock = lockOf(R, S.n);
    const v = pace(S, R, lock, t);
    const way = v < 0 ? -1 : 1;
    const late = Math.abs(v) * GRACE_MS;
    const past = (bar) => diff(S.a, barAt(R, lock, bar, t)) * way; // how far past its middle the pick is
    const over = (bar, half) => past(bar) >= -half - EARLY && past(bar) <= half + late;
    const half = goldHalf(S, lock, t);

    if (over(S.bar, half)) {
      const off = past(S.bar);
      const perfect = off >= -half * perfectPart(S) && off <= half * perfectPart(S) + late * 0.4;
      const beat = S.perk === 'beat';
      const bonus = Math.min(POINTS.comboMax * (beat ? 1.5 : 1), S.combo * POINTS.combo * (beat ? 2 : 1));
      let pts = ((perfect ? POINTS.perfect : POINTS.pin) + bonus) * R.mult;
      S.combo += 1;
      S.best = Math.max(S.best, S.combo);
      S.hits += 1;
      if (perfect) S.perfects += 1;
      S.pin += 1;
      let opened = 0;
      if (S.pin >= lock.pins) {
        opened = Math.round((POINTS.open + POINTS.openStep * lock.d) * R.mult * (S.perk === 'greed' ? 1.25 : 1));
        pts += opened;
        S.opened += 1;
        S.n += 1;
        S.pin = 0;
        S.hold = t + OPEN_MS;
        S.dir = lockOf(R, S.n).dir;
      } else if (lock.twist) {
        S.dir = -S.dir;
      }
      setBars(S, R, lockOf(R, S.n));
      S.gold += pts;
      return { r: opened ? 'open' : 'pin', pts, perfect, opened };
    }

    if (S.blue !== null && over(S.blue, blueHalf(lock))) {
      const give = R.sab && S.held.length < HOLD_MAX ? S.gift : null;
      if (give) S.held.push(give);
      const pts = (give ? POINTS.blue : POINTS.spare) * R.mult;
      S.blue = null;
      S.combo += 1;
      S.best = Math.max(S.best, S.combo);
      S.hits += 1;
      S.gold += pts;
      return { r: 'blue', pts, give };
    }

    S.combo = 0;
    S.misses += 1;
    S.jam = t + JAM_MS * (S.perk === 'wrist' ? 0.5 : 1);
    return { r: 'miss', pts: 0 };
  }

  // Everything a phone can do: pick, start or stop rushing, or throw a sabotage (the server finds who it
  // hits; here it only leaves your hand).
  function act(S, R, k, t) {
    if (k === 'pick') return pick(S, R, t);
    advance(S, R, t);
    if (k === 'rush' || k === 'calm') {
      S.rush = k === 'rush';
      return { r: k, pts: 0 };
    }
    if (k === 'sab' && S.held.length) return { r: 'sab', pts: 0, kind: S.held.shift() };
    return { r: 'none', pts: 0 };
  }

  // A sabotage lands on S at `from`. long: thrown by a hexer.
  function hex(S, kind, from, long) {
    const ms = Math.round(SABOTAGES[kind].ms * (long ? 1.4 : 1) * (S.perk === 'ward' ? 0.6 : 1));
    S.fx[kind] = { from, until: from + ms };
    S.guard = from + ms + GUARD_MS;
    return S.fx[kind];
  }

  // Who a sabotage from `id` hits: the hero just ahead of them, or further up if that one's still guarded;
  // the leader (or anyone with nobody free ahead) hits the next one down. rows: { id, score, guard, here }.
  function targetOf(rows, id, t) {
    const list = rows.filter((r) => r.here || r.id === id).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
    const me = list.findIndex((r) => r.id === id);
    if (me < 0) return null;
    const order = list.slice(0, me).reverse().concat(list.slice(me + 1));
    const hit = order.find((r) => r.guard <= t);
    return hit ? hit.id : null;
  }

  // The vaults a game goes through, for the host's game length.
  function vaultsFor(length) {
    return length === 'one' ? [{ ...ONE, duration: ONE_MS }] : VAULTS.map((v) => ({ ...v, duration: VAULT_MS }));
  }

  const LockRules = {
    VAULTS, VAULT_MS, ONE_MS, LEVELS, RUSH, JAM_MS, OPEN_MS, HOLD_MAX, POINTS, SABOTAGES, SABOTAGE_KEYS, HEX_LEAD_MS, GUARD_MS,
    PERKS, PERK_OF, METALS, HARDEST, FLIP_MS,
    roll, norm, diff, lockOf, blueHalf, barAt, create, active, pace, angleAt, goldHalf, perfectPart, act, hex, targetOf, vaultsFor,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = LockRules;
  else root.LockRules = LockRules;
})(typeof window !== 'undefined' ? window : globalThis);
