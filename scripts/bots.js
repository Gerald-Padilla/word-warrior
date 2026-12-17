// Fill a room with bot heroes for testing.
// Usage: npm run bots -- ROOMCODE [count] [serverUrl]
const { io } = require('socket.io-client');
const DRAW_WORDS = require('../draw-words');
const DRAW_CHARACTERS = require('../draw-characters');
const DRAW_TITLES = require('../draw-titles');
const DRAW_FOOD = require('../draw-food');
const DRAW_PEOPLE = require('../draw-people');
const DRAW_VERBS = require('../draw-verbs');
const DRAW_ANIMALS = require('../draw-animals');
const BR = require('../public/js/brawl-rules');
const AR = require('../public/js/arty-rules');
const LR = require('../public/js/lock-rules');

// Draw battle: bots can't see the drawing, so they guess words (verbs, animals, characters, titles, food and people too,
// by the name before any "|") from every category's lists that fit the blanks and any letters filled in
// so far. Their own drawings are scribbles.
const ALL_DRAW_WORDS = [DRAW_WORDS, DRAW_VERBS, DRAW_ANIMALS, ...[DRAW_CHARACTERS, DRAW_TITLES, DRAW_FOOD, DRAW_PEOPLE].flatMap(Object.values)]
  .flatMap((set) => [...set.easy, ...set.medium, ...set.hard]).map((w) => w.split('|')[0]);
const fits = (word, hint) => word.length === hint.length && [...hint].every((ch, i) => (ch === '_' ? /[a-z]/.test(word[i]) : ch === word[i]));

const code = String(process.argv[2] || '').toUpperCase();
const count = Number(process.argv[3]) || 4;
const url = process.argv[4] || 'http://localhost:3000';
if (!code) {
  console.log('Usage: npm run bots -- ROOMCODE [count] [serverUrl]');
  process.exit(1);
}

const NAMES = ['Aria', 'Borin', 'Cyra', 'Dax', 'Elora', 'Fenn', 'Gwyn', 'Hale', 'Iris', 'Jarek', 'Kael', 'Lyra'];
const LINES = ['hi everyone!', 'ready to type!', 'gl hf', 'who picked the wizard?', "let's go!", 'my fingers are warmed up', 'good luck all', 'first to 10k wins'];
const CLASSES = ['knight', 'wizard', 'archer', 'rogue', 'cleric', 'barbarian', 'ninja', 'necromancer', 'druid', 'pirate', 'bard', 'valkyrie'];

for (let i = 0; i < count; i++) {
  const socket = io(url, { transports: ['websocket'] });
  const cps = 2.5 + Math.random() * 3; // typing speed, characters per second
  const alive = new Map(); // falling words on screen
  const name = NAMES[i % NAMES.length] + (i >= NAMES.length ? i : '');
  let me = null;
  let team = 0;
  const trackTeam = (players) => {
    const p = players && players.find((pl) => pl.id === me);
    if (p) team = p.team;
  };
  // Claims carry the gaps between keystrokes, uneven like a person's, adding up to the time spent typing.
  const claim = (w) => {
    const weights = Array.from({ length: w.text.length - 1 }, () => 0.25 + Math.random() * 1.5);
    const mean = weights.reduce((a, b) => a + b, 0) / weights.length;
    const keys = weights.map((x) => Math.round(((x / mean) * 1000) / cps));
    socket.emit('player:claim', { id: w.id, text: w.text, keys }, (res) => {
      if (res && res.reason === 'auto') console.log(`${name} was blocked as an auto-typer (${res.why})`);
    });
  };

  socket.on('connect', () => {
    const hero = { code, name, cls: CLASSES[i % CLASSES.length], color: i % 8, skin: i % 4, pet: 1 + (i % 5), bot: true }; // bots stay out of the hall of fame
    socket.emit('player:join', hero, (res) => {
      console.log(res.ok ? `${name} joined (${cps.toFixed(1)} cps)` : `${name} failed: ${res.error}`);
      if (res.ok) {
        me = res.you;
        trackTeam(res.snapshot.players);
        const mine = (res.snapshot.locks || [])[0];
        if (mine) vault = { R: res.snapshot.heist, S: mine[1] }; // a lockpick game already under way
        // Say hello in the lobby chat now and then.
        if (res.snapshot.state === 'lobby' && Math.random() < 0.6) {
          setTimeout(() => socket.emit('chat:send', { text: LINES[Math.floor(Math.random() * LINES.length)] }, () => {}), 800 + Math.random() * 5000);
        }
      }
    });
  });
  socket.on('room:players', trackTeam);
  // Use the class skill a moment after it's charged.
  socket.on('skill:charge', ({ on, charge, max }) => {
    if (on && charge >= max) setTimeout(() => socket.emit('player:skill', {}, () => {}), 500 + Math.random() * 2500);
  });
  // Draw battle: pick a word and scribble on your turn; otherwise guess now and then from the words that fit.
  let drawState = null;
  let tried = new Set();
  let scribble = null;
  let guessAt = 0;
  socket.on('draw:secret', (sec) => {
    if (sec && sec.choices) setTimeout(() => socket.emit('draw:pick', { i: Math.floor(Math.random() * 3) }), 1000 + Math.random() * 3000);
  });
  socket.on('draw:hint', ({ hint }) => { if (drawState) drawState.hint = hint; });
  socket.on('draw:guessed', (g) => { if (drawState) drawState.guessed = drawState.guessed.concat(g); });
  socket.on('room:state', (s) => {
    const D = s.mode === 'draw' && s.state === 'playing' ? s.draw : null;
    if (D && (!drawState || drawState.turn !== D.turn)) tried = new Set();
    drawState = D;
    clearInterval(scribble);
    scribble = null;
    if (D && D.phase === 'draw' && D.drawer === me) {
      let id = Math.floor(Math.random() * 1e6) * 10;
      let at = [500, 375];
      scribble = setInterval(() => {
        if (Math.random() < 0.3) at = [100 + Math.random() * 800, 80 + Math.random() * 590];
        id += 1;
        const p = [];
        for (let k = 0; k < 6; k++) {
          at = [Math.min(1000, Math.max(0, at[0] + (Math.random() - 0.5) * 120)), Math.min(750, Math.max(0, at[1] + (Math.random() - 0.5) * 120))];
          p.push(Math.round(at[0]), Math.round(at[1]));
        }
        socket.emit('draw:line', { s: id, c: Math.floor(Math.random() * 12), w: Math.floor(Math.random() * 3), p });
      }, 400);
    }
  });
  setInterval(() => {
    const D = drawState;
    if (!D || D.phase !== 'draw' || D.drawer === me || D.guessed.some((g) => g.id === me) || Date.now() < guessAt) return;
    guessAt = Date.now() + 3000 + Math.random() * 6000 - cps * 400;
    const fitting = ALL_DRAW_WORDS.filter((w) => fits(w, D.hint) && !tried.has(w));
    const text = fitting.length ? fitting[Math.floor(Math.random() * fitting.length)] : NAMES[Math.floor(Math.random() * NAMES.length)].toLowerCase();
    tried.add(text);
    socket.emit('draw:guess', { text }, (res) => {
      if (res && res.correct) console.log(`${name} guessed "${res.word}" (+${res.points})`);
    });
  }, 500);

  // Duel: head for the nearest foe (or a power-up close by), keep to your class's range, strafe a little,
  // hold attack while something's in reach, and use the skill when it's charged.
  let arena = null;
  const kit = BR.KITS[CLASSES[i % CLASSES.length]];
  let strafe = Math.random() < 0.5 ? 1 : -1;
  socket.on('brawl:snap', (snap) => { arena = snap; });
  socket.on('room:state', (s) => { if (s.mode !== 'brawl' || s.state !== 'playing') arena = null; });
  setInterval(() => {
    const A = arena;
    if (!A) return;
    const mine = A.h.find((h) => h[0] === me);
    if (!mine || !(mine[5] & BR.F.alive)) return;
    const [x, y] = [mine[1], mine[2]];
    const foes = A.h.filter((h) => h[0] !== me && (h[5] & BR.F.alive) && !(h[5] & (BR.F.away | BR.F.stealth))).map((h) => ({ x: h[1], y: h[2], hero: true }))
      .concat(A.m.filter((m) => m[5] !== me).map((m) => ({ x: m[2], y: m[3] })));
    const near = (list) => list.reduce((b, o) => (!b || Math.hypot(o.x - x, o.y - y) < Math.hypot(b.x - x, b.y - y) ? o : b), null);
    const foe = near(foes);
    const item = near(A.i.map((it) => ({ x: it[2], y: it[3] })));
    let mx = 0;
    let my = 0;
    let fire = false;
    if (item && Math.hypot(item.x - x, item.y - y) < 260) {
      mx = item.x - x;
      my = item.y - y;
    } else if (foe) {
      const d = Math.hypot(foe.x - x, foe.y - y) || 1;
      const want = kit.atk.range * 0.7;
      const ux = (foe.x - x) / d;
      const uy = (foe.y - y) / d;
      const k = d > want + 40 ? 1 : d < want - 60 ? -1 : 0;
      if (Math.random() < 0.02) strafe = -strafe;
      mx = ux * k - uy * strafe * 0.7;
      my = uy * k + ux * strafe * 0.7;
      fire = d < kit.atk.range;
    }
    const m = Math.hypot(mx, my) || 1;
    socket.emit('brawl:in', { mx: mx / m, my: my / m, ax: 0, ay: 0, fire });
    if (mine[6] >= BR.CHARGE_MAX && foe && Math.random() < 0.2) socket.emit('brawl:skill', {}, () => {});
  }, 150);

  // Artillery: keep a copy of the ground; on our turn, try angles and powers against it, aim at the
  // nearest enemy (walking a step first now and then), charge up and fire, a little off like a person.
  let field = null; // { key, terrain }
  let planned = 0; // the turn we've already fired on
  const err = 6 + Math.random() * 12;
  socket.on('arty:shot', (shot) => {
    if (!field) return;
    for (const sh of shot.shells) for (const b of sh.booms) {
      if (b.grow) field.terrain.grow(b.x, b.y, b.grow);
      else if (b.crater) field.terrain.carve(b.x, b.y, b.crater);
    }
  });
  let haunted = 0; // the turn our ghost last dropped a bomb on
  let built = null; // the castle battle (its seed) we've built for
  let pos = null; // where our hero is, as the server says while it moves
  let afterBounce = null; // what to do once a trampoline has thrown us up onto a perch
  socket.on('arty:pos', (p) => {
    if (p.id === me) pos = { x: p.x, y: p.y };
  });
  socket.on('arty:jump', (j) => {
    if (j.id !== me) return;
    pos = { x: j.x, y: j.y };
    if (!afterBounce) return;
    const go = afterBounce;
    afterBounce = null;
    setTimeout(go, j.t + 400);
  });
  socket.on('room:state', (s) => {
    const A = s.arty;
    if (!A || s.state !== 'playing') return;
    const key = `${A.seed}:${A.style}`;
    if (!field || field.key !== key) field = { key, terrain: new AR.Terrain(A.seed, A.style) };
    const heroes = A.heroes.map(([id, team, x, y, hp, alive, , , special, , , , , , , ghostWait]) => ({ id, team, x, y, hp, alive, special, ghostWait }));
    const H = heroes.find((h) => h.id === me);
    if (!H) return;
    // Free for all: everyone else is a foe.
    const foes = heroes.filter((h) => h.alive && (A.ffa ? h.id !== me : h.team !== H.team)).sort((a, b) => Math.abs(a.x - H.x) - Math.abs(b.x - H.x));
    // A ghost: float over a foe (the one whose turn it is, if it's one) and drop the bomb when it's ready.
    if (!H.alive) {
      if (H.ghostWait === 0 && A.phase === 'aim' && haunted !== A.turn && foes.length) {
        haunted = A.turn;
        const T = foes.find((f) => f.id === A.active) || foes[Math.floor(Math.random() * foes.length)];
        const wait = 800 + Math.random() * 2500;
        // Float down to just over them.
        const at = { x: Math.round(T.x + (Math.random() - 0.5) * 60), y: Math.round(T.y - 160 - Math.random() * 120) };
        setTimeout(() => socket.emit('arty:haunt', at), wait);
        setTimeout(() => socket.emit('arty:drop', {}, () => {}), wait + 400);
      }
      return;
    }
    // Castle: build a wall in front of us (toward the other side), a block at a time, then say we're done.
    if (A.phase === 'build') {
      if (built === A.seed || !H.alive) return;
      built = A.seed;
      const dir = H.team === 0 ? 1 : -1;
      const C = AR.CASTLE;
      const size = C.block * AR.MAP.CELL;
      const n = Math.floor(AR.MAP.W / size);
      const zone = Math.floor(n * C.zone);
      const lo = H.team === 0 ? 0 : n - zone;
      const hi = H.team === 0 ? zone - 1 : n - 1;
      const c0 = Math.floor((H.x + dir * 70) / size);
      const cols = [];
      for (let k = 0; k < 3; k++) for (let up = 0; up < 4; up++) cols.push(Math.max(lo, Math.min(hi, c0 + dir * k)));
      cols.forEach((bx, k) => setTimeout(() => socket.emit('arty:build', { bx }, () => {}), 800 + k * (350 + Math.random() * 400)));
      setTimeout(() => socket.emit('arty:done', { done: true }, () => {}), 800 + cols.length * 800 + 500);
      return;
    }
    // Our turn (a team's: all of us at once), and we haven't locked in our shot yet.
    if (A.phase !== 'aim' || !(A.group && A.group.length ? A.group : [A.active]).includes(me) || (A.ready || []).includes(me) || planned === A.turn) return;
    planned = A.turn;
    if (!foes.length) return;
    pos = { x: H.x, y: H.y };
    // Free for all, down on the floor: walk to the nearest trampoline, let it throw us up onto a perch,
    // then shoot from there (or from wherever we got to, if it's taking too long).
    const T0 = field.terrain;
    const lowest = T0.perches.length ? Math.max(...T0.perches.map((q) => q[2])) * AR.MAP.CELL : Infinity;
    if (A.ffa && T0.springs.length && H.y > lowest + 60) {
      const sx = T0.springs.map(([a, b]) => ((a + b + 1) / 2) * AR.MAP.CELL).sort((p, q) => Math.abs(p - H.x) - Math.abs(q - H.x))[0];
      const dir = sx >= H.x ? 1 : -1;
      setTimeout(() => socket.emit('arty:walk', { dir }), 600);
      afterBounce = () => shoot(heroes, foes, pos, A);
      setTimeout(() => {
        if (!afterBounce) return;
        socket.emit('arty:walk', { dir: 0 });
        const go = afterBounce;
        afterBounce = null;
        go();
      }, 7000);
      return;
    }
    shoot(heroes, foes, H, A);
  });

  // Aim at the nearest foe from `from` by trying shots against the ground, charge up and fire, a little off.
  function shoot(heroes, foes, from, A) {
    const H = { ...heroes.find((h) => h.id === me), x: from.x, y: from.y };
    foes.sort((a, b) => Math.abs(a.x - H.x) - Math.abs(b.x - H.x));
    const T = foes[0];
    const kit = AR.SHOTS[CLASSES[i % CLASSES.length]];
    const special = A.specials && H.special >= AR.SPECIAL_MAX;
    // SHOT 2 now and then: the ones a bot can aim (nothing that splits, rolls or bursts).
    const a2 = kit.alt.shot;
    const alt = !special && !a2.split && !a2.roll && !a2.cluster && Math.random() < 0.4;
    const def = special ? kit.special.shot : alt ? a2 : kit.shot;
    const face = T.x >= H.x ? 1 : -1;
    let best = null;
    const live = heroes.filter((h) => h.alive).map((h) => (h.id === me ? H : h));
    for (let angle = 20; angle <= 80; angle += 4) {
      for (let power = 25; power <= 100; power += 3) {
        const { end } = AR.fly(field.terrain, live, me, AR.launch(H.x, H.y, face, angle, power), def, A.wind);
        if (end.hit === 'gone') continue;
        const miss = end.hit === 'hero' && end.hero === T.id ? 0 : Math.hypot(end.x - T.x, end.y - T.y + AR.HERO_MID);
        if (!best || miss < best.miss) best = { angle, power, miss };
      }
    }
    const shot = best || { angle: 45, power: 70 };
    const power = Math.max(10, Math.min(100, Math.round(shot.power + (Math.random() - 0.5) * err)));
    const think = 1200 + Math.random() * 2500;
    setTimeout(() => socket.emit('arty:aim', { angle: shot.angle, face }), think * 0.5);
    for (let k = 1; k <= 4; k++) setTimeout(() => socket.emit('arty:charge', { power: Math.round((power * k) / 4) }), think + k * 250);
    setTimeout(() => socket.emit('arty:fire', { angle: shot.angle, face, power, shot: special ? 'special' : alt ? 'two' : 'one' }, () => {}), think + 1100);
  }

  // Lockpick: watch our own lock, tap when the pick's over a bar (a little early or late, like a person),
  // rush the long stretches, and throw a sabotage soon after getting one.
  let vault = null; // { R, S }
  let lockSeq = 0;
  let lockBusy = 0;
  let aimed = ''; // the bar we've made up our mind about: one tap each
  let throwAt = 0;
  const slip = 18 + Math.random() * 45; // how many ms off this bot's taps tend to be
  const lockAct = (k) => {
    lockSeq += 1;
    socket.emit('heist:act', { n: lockSeq, k, t: Date.now() }, (ack) => {
      if (vault && ack && ack.ok && ack.n === lockSeq) vault.S = ack.S;
    });
  };
  socket.on('room:state', (s) => {
    if (!s.heist) vault = null;
    else if (!vault || vault.R.seed !== s.heist.seed) vault = { R: s.heist, S: LR.create(s.heist, s.heist.start) };
  });
  socket.on('heist:hex', (h) => { if (vault) vault.S.fx[h.kind] = { from: h.from, until: h.until }; });
  setInterval(() => {
    if (!vault) return;
    const now = Date.now();
    const { R, S } = vault;
    if (now >= R.endsAt || now < lockBusy || now < S.hold || now < S.jam) return;
    if (S.held.length && !throwAt) throwAt = now + 800 + Math.random() * 3000;
    if (S.held.length && now > throwAt) {
      throwAt = 0;
      lockBusy = now + 250;
      lockAct('sab');
      return;
    }
    const lock = LR.lockOf(R, S.n);
    const a = LR.angleAt(S, R, now);
    const v = LR.pace(S, R, lock, now);
    if (!v) return;
    const away = (bar) => LR.norm((LR.barAt(R, lock, bar, now) - a) * Math.sign(v)) / Math.abs(v); // ms until we're over it
    const bars = [S.bar].concat(S.blue === null ? [] : [S.blue]).map((bar) => ({ bar, ms: away(bar) })).sort((x, y) => x.ms - y.ms);
    const next = bars[0];
    if (!S.rush && next.ms > 900 && Math.random() < 0.05) { lockBusy = now + 120; lockAct('rush'); return; }
    if (S.rush && next.ms < 350) { lockBusy = now + 120; lockAct('calm'); return; }
    const key = `${S.n}:${S.pin}:${next.bar}`;
    if (next.ms > 120 || (aimed === key && S.misses === 0)) return;
    aimed = key;
    lockBusy = now + 400;
    setTimeout(() => lockAct('pick'), Math.max(0, next.ms + (Math.random() - 0.5) * 2 * slip));
  }, 25);

  socket.on('room:state', (s) => {
    trackTeam(s.players);
    // Now and then a bot sends an emote between rounds.
    if (['intermission', 'finished'].includes(s.state) && Math.random() < 0.4) {
      setTimeout(() => socket.emit('player:emote', { e: Math.floor(Math.random() * 6) }), 500 + Math.random() * 4000);
    }
  });

  const duel = new Map(); // team battle words: attack slots, attacks in the air, power-ups
  let busyUntil = 0;

  // Falling words: one at a time, like a person (see the loop at the bottom). A slow bot falls behind
  // when words come faster than it types; in a battle royale, that hurts.
  socket.on('word:spawn', (w) => {
    if (w.kind) {
      duel.set(w.id, w);
      return;
    }
    alive.set(w.id, w);
  });
  socket.on('duel:launch', ({ slot, missile }) => {
    duel.delete(slot);
    duel.set(missile.id, missile);
  });
  socket.on('duel:retime', (list) => list.forEach((r) => duel.has(r.id) && Object.assign(duel.get(r.id), r)));
  for (const ev of ['word:kill', 'word:escape', 'duel:block', 'duel:hit', 'duel:power']) {
    socket.on(ev, ({ id }) => {
      alive.delete(id);
      duel.delete(id);
    });
  }
  socket.on('word:clear', () => {
    alive.clear();
    duel.clear();
  });
  socket.on('royale:out', ({ id, place }) => {
    if (id === me) console.log(`${name} was knocked out (#${place})`);
  });

  // Falling words: when free, "read" a word on screen (usually the one closest to the ground) and type it.
  // If someone else gets it first, that time was wasted, as it would be for a person.
  setInterval(() => {
    const now = Date.now();
    if (!alive.size || now < busyUntil) return;
    const shown = [...alive.values()].filter((w) => now >= w.spawn).sort((a, b) => (now - b.spawn) / b.dur - (now - a.spawn) / a.dur);
    if (!shown.length) return;
    const target = Math.random() < 0.7 ? shown[0] : shown[Math.floor(Math.random() * shown.length)];
    const ms = 400 + Math.random() * 900 + (target.text.length / cps) * 1000;
    busyUntil = now + ms;
    setTimeout(() => {
      if (alive.has(target.id) && Math.random() < 0.9) claim(target);
    }, ms);
  }, 150);

  // Team battle: when free, block the most urgent incoming attack, go for a power-up, or launch an attack.
  setInterval(() => {
    const now = Date.now();
    if (!duel.size || now < busyUntil) return;
    const typeMs = (w) => 400 + Math.random() * 900 + (w.text.length / cps) * 1000;
    const words = [...duel.values()];
    const power = words.find((w) => w.kind === 'power');
    const incoming = words
      .filter((w) => w.kind === 'missile' && w.team !== team && w.launch + w.dur - now > 1500)
      .sort((a, b) => a.launch + a.dur - (b.launch + b.dur));
    const slots = words.filter((w) => w.kind === 'attack' && w.team === team);
    const r = Math.random();
    let target = slots[Math.floor(Math.random() * slots.length)];
    if (power && r < 0.3) target = power;
    else if (incoming.length && r < 0.7) target = incoming[0];
    if (!target) return;
    const ms = typeMs(target);
    busyUntil = now + ms;
    setTimeout(() => {
      if (duel.has(target.id) && Math.random() < 0.9) claim(target);
    }, ms);
  }, 150);
}
