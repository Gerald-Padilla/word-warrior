// Lockpick on screen: the lock (drawn pixel by pixel), LockPlay (your own lock, played on your phone the
// moment you tap), LockView (your lock on the phone) and HeistView (everyone's on the big screen). The rules
// are in lock-rules.js, which the server runs too.
(function () {
  const L = window.LockRules;
  const { heroSprite } = window.Art;
  const INK = '#1b1426';
  const FONT = '"Press Start 2P", monospace';

  // ---- colors ------------------------------------------------------------------
  const rgba = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    return (255 << 24 | (n & 255) << 16 | (n >> 8 & 255) << 8 | n >> 16) >>> 0; // ABGR, as image data has it
  };
  // light, middle, dark, deep: one set for each of L.METALS
  const METALS = [
    ['#aab4c2', '#7c8798', '#565f70', '#3a4150'],
    ['#f0a070', '#c8723f', '#8f4a28', '#5f2f1a'],
    ['#e6bb6c', '#b08238', '#7a5722', '#4f3715'],
    ['#f2f6ff', '#c3cede', '#8d9ab0', '#5d687c'],
    ['#ffe98a', '#f5bd35', '#c08a1c', '#80550f'],
    ['#ff8a9a', '#e0354f', '#9c1c36', '#5f0f22'],
    ['#a08cdc', '#5f4a96', '#3b2e64', '#231b40'],
  ].map((m) => m.map(rgba));
  const C = Object.fromEntries(Object.entries({
    ink: INK, track: '#1f1733', tick: '#33284f', oil: '#2f1647', oilTick: '#5a2d85',
    gold: '#ffc21f', goldCore: '#fff8c4', goldEdge: '#b97f10', rust: '#b4552a', rustCore: '#ffa56a', rustEdge: '#6f2f17',
    blue: '#3d9bff', blueCore: '#c4e6ff', blueEdge: '#1d5aa8',
    trail1: '#2c2249', trail2: '#3d3063', trail3: '#564683', hot1: '#4a2430', hot2: '#8a3a2a', hot3: '#d8662c',
    pinOff: '#150f20', pinRim: '#2c2340', pinOn: '#8be36b', pinShine: '#dfffd0', pinNow: '#ffd23f',
    smoke1: '#6d6780', smoke2: '#8d879e', smoke3: '#a9a3b8',
  }).map(([k, v]) => [k, rgba(v)]));

  // ---- sabotage icons --------------------------------------------------------
  const ICONS = {
    oil: ['............', '.....oo.....', '.....oo.....', '....oooo....', '...oowooo...', '...owoooo...', '..oowooooo..', '..oooooooo..', '..oooooooo..', '...oooooo...', '....oooo....', '............'],
    rust: ['............', '.....oo.....', '..o.owwo.o..', '..oooooooo..', '...oo..oo...', '.ooo....ooo.', '.ooo....ooo.', '...oo..oo...', '..oooooooo..', '..o.oooo.o..', '.....oo.....', '............'],
    smoke: ['............', '....ooo.....', '..ooowoo....', '.oowwoooo...', '.owooooooo..', 'oooooooowoo.', 'ooooooowwoo.', '.oooooooooo.', '..oooooooo..', '....oo..oo..', '............', '............'],
    flip: ['............', '...oooooo...', '........oo..', '....wooo....', '..oo........', '...oooooo...', '........oo..', '....wooo....', '..oo........', '...oooooo...', '............', '............'],
  };
  const icons = new Map();
  function icon(kind) {
    if (icons.has(kind)) return icons.get(kind);
    const rows = ICONS[kind];
    const c = document.createElement('canvas');
    c.width = 14;
    c.height = 14;
    const g = c.getContext('2d');
    const on = (x, y) => rows[y] && rows[y][x] && rows[y][x] !== '.';
    for (let y = -1; y <= 12; y++) for (let x = -1; x <= 12; x++) {
      if (on(x, y)) g.fillStyle = rows[y][x] === 'w' ? '#ffffff' : L.SABOTAGES[kind].color;
      else if (on(x - 1, y) || on(x + 1, y) || on(x, y - 1) || on(x, y + 1)) g.fillStyle = INK;
      else continue;
      g.fillRect(x + 1, y + 1, 1, 1);
    }
    icons.set(kind, c);
    return c;
  }
  const iconURLs = new Map();
  function iconURL(kind) {
    if (!iconURLs.has(kind)) iconURLs.set(kind, icon(kind).toDataURL());
    return iconURLs.get(kind);
  }

  // ---- the lock ----------------------------------------------------------------
  // Radii, as parts of half the picture: the rim, the track the bars are in, and the plate inside it.
  const RIM = 0.955;
  const TRACK_OUT = 0.815;
  const TRACK_IN = 0.585;

  // The parts of an N x N lock that never change: which pixels are the track, which of STEPS slices of the
  // circle each is in (0 up, clockwise), and a blob of noise it belongs to.
  const STEPS = 1440;
  const shapes = new Map();
  function shapeOf(N) {
    if (shapes.has(N)) return shapes.get(N);
    const mid = (N - 1) / 2;
    const at = [];
    const slot = []; // its slice, plus STEPS if it's at the track's edge
    const blob = [];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x - mid;
      const dy = y - mid;
      const q = Math.hypot(dx, dy) / (N / 2);
      if (q >= TRACK_OUT || q < TRACK_IN) continue;
      const edge = q > TRACK_OUT - 2.4 / N || q < TRACK_IN + 2.4 / N;
      at.push(y * N + x);
      slot.push((Math.floor((L.norm((Math.atan2(dx, -dy) * 180) / Math.PI) / 360) * STEPS) % STEPS) + (edge ? STEPS : 0));
      blob.push(Math.floor(fuzz(x >> 2, y >> 2, 3) * 1024));
    }
    const s = { N, mid, at: Int32Array.from(at), slot: Uint16Array.from(slot), blob: Uint16Array.from(blob) };
    shapes.set(N, s);
    return s;
  }

  // The metal: a beveled rim with rivets, an empty track, and the door's plate with a keyhole.
  const plates = new Map();
  function plateOf(N, metal) {
    const key = `${N}:${metal}`;
    if (plates.has(key)) return plates.get(key);
    const M = METALS[metal];
    const out = new Uint32Array(N * N);
    const mid = (N - 1) / 2;
    const R = N / 2;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x - mid;
      const dy = y - mid;
      const r = Math.hypot(dx, dy);
      const q = r / R;
      if (q > 1) continue;
      const light = r ? (-dx * 0.55 - dy * 0.83) / r : 0; // from the top left
      let c = C.ink;
      if (q <= RIM && q > TRACK_OUT + 0.03) {
        const t = (q - TRACK_OUT - 0.03) / (RIM - TRACK_OUT - 0.03); // 0 inside, 1 outside
        const s = t > 0.75 ? light : t < 0.22 ? -light : light * 0.35;
        c = s > 0.45 ? M[0] : s > -0.15 ? M[1] : s > -0.6 ? M[2] : M[3];
        // A rivet every 30 degrees.
        const a = Math.atan2(dy, dx);
        const near = Math.round(a / (Math.PI / 6)) * (Math.PI / 6);
        const rr = ((TRACK_OUT + 0.03 + RIM) / 2) * R;
        const rd = Math.hypot(dx - Math.cos(near) * rr, dy - Math.sin(near) * rr) / R;
        if (rd < 0.028) c = M[0];
        else if (rd < 0.046) c = M[3];
      } else if (q <= TRACK_OUT && q > TRACK_IN) {
        const a = L.norm((Math.atan2(dx, -dy) * 180) / Math.PI);
        const tick = Math.abs(((a + 7.5) % 15) - 7.5) * (Math.PI / 180) * r < 0.6 && (q > TRACK_OUT - 0.05 || q < TRACK_IN + 0.05);
        c = tick ? C.tick : C.track;
      } else if (q <= TRACK_IN - 0.03) {
        const t = q / (TRACK_IN - 0.03);
        const s = t > 0.93 ? light : t > 0.86 ? -light : t > 0.46 && t < 0.5 ? -0.5 : light * 0.45 + (((x + y) & 7) === 0 ? 0.12 : 0);
        c = s > 0.5 ? M[1] : s > 0 ? M[2] : s > -0.45 ? M[2] : M[3];
        if (t > 0.93 && light > 0.5) c = M[0];
      }
      out[y * N + x] = c;
    }
    plates.set(key, out);
    return out;
  }

  // A cheap, steady bit of noise for the smoke.
  const fuzz = (x, y, t) => {
    let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(t + 1, 1103515245);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };

  // The track's colors for this frame, slice by slice (the second half: the edges). KEEP leaves the metal as
  // it is, SMOKY is smoke: both are told apart pixel by pixel.
  const slices = new Uint32Array(STEPS * 2);
  const KEEP = 0;
  const SMOKY = 1;
  const SMOKE = [C.smoke1, C.smoke2, C.smoke3];

  // One lock's picture, N x N. Kept between frames.
  class LockPicture {
    constructor() {
      this.canvas = document.createElement('canvas');
      this.N = 0;
    }

    draw(N, S, R, t) {
      if (N !== this.N) {
        this.N = N;
        this.canvas.width = N;
        this.canvas.height = N;
        this.g = this.canvas.getContext('2d', { willReadFrequently: true }); // we write every pixel ourselves
        this.img = this.g.createImageData(N, N);
        this.px = new Uint32Array(this.img.data.buffer);
      }
      const px = this.px;
      const lock = L.lockOf(R, S.n);
      const shape = shapeOf(N);
      px.set(plateOf(N, lock.metal));
      const a = L.angleAt(S, R, t);
      const v = L.pace(S, R, lock, t);
      const way = v < 0 ? -1 : 1;
      const oil = L.active(S, 'oil', t);
      const rust = L.active(S, 'rust', t);
      const smoke = L.active(S, 'smoke', t);
      const flip = L.active(S, 'flip', t);
      const jam = t < S.jam;
      const half = L.goldHalf(S, lock, t);
      const core = half * L.perfectPart(S);
      const bar = L.barAt(R, lock, S.bar, t);
      const blueAt = S.blue === null ? null : L.barAt(R, lock, S.blue, t);
      const blueHalf = L.blueHalf(lock);
      const trail = v === 0 || jam ? 0 : S.rush ? 70 : 34;
      const step = Math.floor(t / 160);

      // The track: the bars, the pick's trail, and whatever rivals have done to it. Every pixel in a slice
      // of the circle gets the same color, so work those out once and then just look them up.
      const turn = (g, from) => { // g - from, -180 to 180, for angles already 0 to 360
        const d = g - from;
        return d > 180 ? d - 360 : d < -180 ? d + 360 : d;
      };
      for (let i = 0; i < STEPS; i++) {
        const g = ((i + 0.5) / STEPS) * 360;
        let c = KEEP;
        let rim = KEEP; // the same slice at the track's edge
        if (trail) {
          const behind = turn(a, g) * way;
          if (behind > 2.5 && behind < trail) {
            const k = behind / trail;
            c = S.rush ? (k < 0.3 ? C.hot3 : k < 0.62 ? C.hot2 : C.hot1) : k < 0.3 ? C.trail3 : k < 0.62 ? C.trail2 : C.trail1;
            rim = c;
          }
        }
        const dg = Math.abs(turn(g, bar));
        if (dg <= half) {
          c = rust ? (dg <= core ? C.rustCore : C.rust) : dg <= core ? C.goldCore : C.gold;
          rim = dg <= core ? c : rust ? C.rustEdge : C.goldEdge;
        } else if (blueAt !== null) {
          const db = Math.abs(turn(g, blueAt));
          if (db <= blueHalf) {
            c = db <= blueHalf * 0.4 ? C.blueCore : C.blue;
            rim = db <= blueHalf * 0.4 ? c : C.blueEdge;
          }
        }
        // Smoke hides everything but the stretch the pick is running into.
        if (smoke) {
          const ahead = turn(g, a) * way;
          if (ahead < -14 || ahead > 52) {
            c = SMOKY;
            rim = SMOKY;
          }
        }
        slices[i] = c;
        slices[i + STEPS] = rim;
      }
      const { at, slot, blob } = shape;
      const drift = (step >> 1) * 173; // the smoke rolls
      for (let i = 0; i < at.length; i++) {
        const c = slices[slot[i]];
        if (c > SMOKY) px[at[i]] = c;
        else if (c === SMOKY) px[at[i]] = SMOKE[((blob[i] + drift) & 1023) * 3 >> 10];
        else if (oil) px[at[i]] = px[at[i]] === C.tick || blob[i] > 820 ? C.oilTick : C.oil;
      }

      // The pins: one lamp each, lit once it's set; the next one blinks.
      const mid = shape.mid;
      const Rr = N / 2;
      const dot = (cx, cy, rad, c) => {
        const r2 = rad * rad;
        for (let y = Math.ceil(cy - rad); y <= cy + rad; y++) for (let x = Math.ceil(cx - rad); x <= cx + rad; x++) {
          if ((x - cx) ** 2 + (y - cy) ** 2 <= r2 && x >= 0 && y >= 0 && x < N && y < N) px[y * N + x] = c;
        }
      };
      for (let i = 0; i < lock.pins; i++) {
        const th = (i / lock.pins) * Math.PI * 2;
        const cx = mid + Math.sin(th) * Rr * 0.4;
        const cy = mid - Math.cos(th) * Rr * 0.4;
        const on = i < S.pin;
        const next = i === S.pin && (step & 3) < 2;
        dot(cx, cy, Rr * 0.088, C.ink);
        dot(cx, cy, Rr * 0.066, on ? C.pinOn : next ? C.pinNow : C.pinRim);
        if (on) dot(cx - Rr * 0.02, cy - Rr * 0.02, Rr * 0.024, C.pinShine);
        else dot(cx, cy, Rr * 0.04, C.pinOff);
      }

      // The keyhole. The pick in it is drawn over the picture, sharp (see drawPick).
      dot(mid, mid - Rr * 0.02, Rr * 0.115, C.ink);
      this.a = a;
      this.tone = jam ? 'jam' : flip ? 'flip' : 'pick';
      this.g.putImageData(this.img, 0, 0);
      return this.canvas;
    }
  }

  // Draws S's lock in a square of device pixels, snapped so every pixel of it comes out the same size. A
  // fresh lock swings in: a flash where the last one was, then the new one drops into place.
  function paintLock(ctx, pic, S, R, t, x, y, size, fine) {
    const k = Math.max(1, Math.round(size / fine));
    const N = Math.max(24, Math.floor(size / k));
    const img = pic.draw(N, S, R, t);
    const left = S.hold - t;
    let z = 1;
    if (left > 0 && left <= L.OPEN_MS) {
      const p = 1 - left / L.OPEN_MS;
      if (p < 0.3) {
        ctx.fillStyle = p < 0.15 ? '#ffffff' : '#ffe98a';
        ctx.beginPath();
        ctx.arc(x + size / 2, y + size / 2, (size / 2) * (1 - p * 1.6), 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      const u = (p - 0.3) / 0.7;
      z = 0.4 + 0.6 * (1 - (1 - u) ** 3) + Math.sin(u * Math.PI) * 0.08;
    }
    const s = Math.round(N * k * z);
    const left0 = Math.round(x + (size - s) / 2);
    const top0 = Math.round(y + (size - s) / 2);
    ctx.drawImage(img, left0, top0, s, s);
    drawPick(ctx, left0 + s / 2, top0 + s / 2, s / 2, pic.a, pic.tone);
  }

  // The pick, drawn at the screen's own resolution over the pixel lock so you can see exactly where it
  // points: a thin shaft out of the keyhole, then a needle that narrows to a sharp point at the track's
  // outer edge. rad: the lock's radius on screen.
  const PICK_TONES = { pick: ['#fff4dc', '#c9b896'], jam: ['#ff5a4d', '#a3271f'], flip: ['#4de1d0', '#1f8f84'] };
  function drawPick(ctx, cx, cy, rad, deg, tone) {
    const [hi, lo] = PICK_TONES[tone] || PICK_TONES.pick;
    const th = (deg * Math.PI) / 180;
    const ux = Math.sin(th); // along the pick
    const uy = -Math.cos(th);
    const at = (r, side = 0) => [cx + ux * r - uy * side, cy + uy * r + ux * side];
    const shaft = Math.max(1.2, rad * 0.018); // half its width
    const base = Math.max(1.6, rad * 0.026); // the needle's, where it leaves the shaft
    const edge = Math.max(1, rad * 0.012); // the dark outline
    const r0 = rad * (TRACK_IN - 0.05);
    const tip = rad * TRACK_OUT;
    const needle = () => {
      ctx.beginPath();
      ctx.moveTo(...at(rad * 0.05, -shaft));
      ctx.lineTo(...at(r0, -shaft));
      ctx.lineTo(...at(r0 + rad * 0.03, -base));
      ctx.lineTo(...at(tip, 0));
      ctx.lineTo(...at(r0 + rad * 0.03, base));
      ctx.lineTo(...at(r0, shaft));
      ctx.lineTo(...at(rad * 0.05, shaft));
      ctx.closePath();
    };
    ctx.save();
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 12;
    needle();
    ctx.lineWidth = edge * 2;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = lo;
    ctx.fill();
    // The bright half, and a hairline down the middle to the point: that's where it's aiming.
    ctx.beginPath();
    ctx.moveTo(...at(rad * 0.05, 0));
    ctx.lineTo(...at(rad * 0.05, -shaft));
    ctx.lineTo(...at(r0, -shaft));
    ctx.lineTo(...at(r0 + rad * 0.03, -base));
    ctx.lineTo(...at(tip, 0));
    ctx.closePath();
    ctx.fillStyle = hi;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(...at(r0 * 0.5, 0));
    ctx.lineTo(...at(tip, 0));
    ctx.lineWidth = Math.max(1, rad * 0.007);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    // The hub.
    ctx.beginPath();
    ctx.arc(cx, cy, rad * 0.075, 0, Math.PI * 2);
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, rad * 0.05, 0, Math.PI * 2);
    ctx.fillStyle = hi;
    ctx.fill();
    ctx.restore();
  }

  // Text with a dark edge all round. Each piece is drawn once and kept, since most of it stays the same from
  // one frame to the next.
  const labels = new Map();
  function words(ctx, str, x, y, fs, color, align = 'center') {
    const key = `${fs}|${color}|${str}`;
    let c = labels.get(key);
    if (!c) {
      if (labels.size > 400) labels.clear();
      c = document.createElement('canvas');
      let g = c.getContext('2d');
      g.font = `${fs}px ${FONT}`;
      const o = Math.max(1, Math.round(fs / 8));
      c.width = Math.ceil(g.measureText(str).width) + o * 2 + 2;
      c.height = Math.ceil(fs * 1.5) + o * 2;
      g = c.getContext('2d');
      g.font = `${fs}px ${FONT}`;
      g.textBaseline = 'middle';
      g.fillStyle = INK;
      const mid = Math.round(c.height / 2);
      for (const [ox, oy] of [[-o, 0], [o, 0], [0, -o], [0, o], [o, o]]) g.fillText(str, o + ox, mid + oy);
      g.fillStyle = color;
      g.fillText(str, o, mid);
      // (Not if the pixel font's still loading: the next frame tries again.)
      if (!document.fonts || document.fonts.check(`${fs}px "Press Start 2P"`)) labels.set(key, c);
    }
    ctx.drawImage(c, Math.round(align === 'left' ? x : x - c.width / 2), Math.round(y - c.height / 2));
  }

  // ---- shared by both views ----------------------------------------------------
  class Stage {
    constructor(canvas, { now }) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.now = now;
      this.active = false;
      this.R = null;
      this.bits = []; // coins and sparks: { x, y, vx, vy, c, s, until }
      this.notes = []; // words that float up: { x, y, text, color, fs, at, ms }
      this.last = performance.now();
      new ResizeObserver(() => this.resize()).observe(canvas);
      this.resize();
      this.loop = this.loop.bind(this);
      requestAnimationFrame(this.loop);
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const shown = this.canvas.clientWidth ? this.canvas.getBoundingClientRect().width / this.canvas.clientWidth : 1;
      this.dpr = dpr * (shown > 1.01 ? Math.min(shown, 2.5) : 1);
      this.W = Math.max(1, Math.round(this.canvas.clientWidth * this.dpr));
      this.H = Math.max(1, Math.round(this.canvas.clientHeight * this.dpr));
      if (this.canvas.width !== this.W) this.canvas.width = this.W;
      if (this.canvas.height !== this.H) this.canvas.height = this.H;
      this.wall = null;
    }

    loop() {
      requestAnimationFrame(this.loop);
      const at = performance.now();
      const dt = Math.min(0.05, (at - this.last) / 1000);
      this.last = at;
      if (!this.active || this.W < 20 || this.H < 20) return;
      this.ctx.imageSmoothingEnabled = false;
      this.draw(this.now(), at, dt);
      this.drawBits(at, dt);
    }

    // A vault's wall: stone blocks in the dark, warmer the richer the vault.
    drawWall(scale) {
      const tier = this.R ? this.R.tier : 0;
      if (!this.wall || this.wall.tier !== tier) {
        const w = Math.ceil(this.W / scale);
        const h = Math.ceil(this.H / scale);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d');
        const tones = tier >= 6 ? ['#2b2030', '#33262f', '#3c2d30', '#1d1522'] : tier >= 3 ? ['#222539', '#292d44', '#31364f', '#171927'] : ['#261c35', '#2e2240', '#37294a', '#191224'];
        g.fillStyle = tones[3];
        g.fillRect(0, 0, w, h);
        for (let y = 0, row = 0; y < h; y += 13, row++) {
          for (let x = row % 2 ? -12 : 0; x < w; x += 25) {
            const f = fuzz(x + 40, row, 7);
            g.fillStyle = tones[f > 0.8 ? 2 : f > 0.35 ? 1 : 0];
            g.fillRect(x, y, 24, 12);
            g.fillStyle = tones[2];
            g.fillRect(x, y, 24, 1);
            if (f > 0.9) { // a chip out of the stone
              g.fillStyle = tones[3];
              g.fillRect(x + 8, y + 5, 3, 1);
              g.fillRect(x + 10, y + 6, 2, 2);
            }
          }
        }
        // Treasure along the bottom.
        const gold = tier >= 6 ? ['#ffe98a', '#f5bd35', '#b97f10'] : tier >= 3 ? ['#f2f6ff', '#b6c2d4', '#77849a'] : ['#f0a070', '#c8723f', '#8f4a28'];
        for (let x = 0; x < w; x++) {
          const hill = 3 + Math.round(4 * Math.abs(Math.sin(x / 17)) + 5 * Math.abs(Math.sin(x / 41 + 1)));
          for (let y = h - hill; y < h; y++) {
            const f = fuzz(x >> 1, y >> 1, 11);
            g.fillStyle = f > 0.86 ? gold[0] : f > 0.4 ? gold[1] : gold[2];
            g.fillRect(x, y, 1, 1);
          }
        }
        // Kept at full size: it's behind everything, every frame.
        const big = document.createElement('canvas');
        big.width = this.W;
        big.height = this.H;
        const b = big.getContext('2d');
        b.imageSmoothingEnabled = false;
        b.drawImage(c, 0, 0, w * scale, h * scale);
        this.wall = { canvas: big, tier };
      }
      this.ctx.drawImage(this.wall.canvas, 0, 0);
    }

    burst(x, y, n, colors, speed) {
      const at = performance.now();
      const u = this.dpr;
      for (let i = 0; i < n && this.bits.length < 400; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = (0.4 + Math.random() * 0.6) * speed * u;
        this.bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * u * 0.5, c: colors[i % colors.length], s: Math.ceil((2 + Math.random() * 3) * u), until: at + 500 + Math.random() * 500 });
      }
    }

    note(x, y, text, color, fs, ms = 900) {
      this.notes.push({ x, y, text, color, fs, at: performance.now(), ms });
      if (this.notes.length > 60) this.notes.shift();
    }

    drawBits(at, dt) {
      const ctx = this.ctx;
      this.bits = this.bits.filter((b) => b.until > at);
      for (const b of this.bits) {
        b.vy += 900 * this.dpr * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        ctx.fillStyle = b.c;
        ctx.fillRect(Math.round(b.x), Math.round(b.y), b.s, b.s);
      }
      this.notes = this.notes.filter((n) => at - n.at < n.ms);
      for (const n of this.notes) {
        const k = (at - n.at) / n.ms;
        ctx.globalAlpha = k > 0.7 ? (1 - k) / 0.3 : 1;
        words(ctx, n.text, n.x, n.y - n.fs * 3 * (1 - (1 - k) ** 2), n.fs, n.color);
        ctx.globalAlpha = 1;
      }
    }
  }

  const COINS = ['#ffe98a', '#f5bd35', '#b97f10', '#ffffff'];

  // ---- the phone: your lock ------------------------------------------------------
  // Runs your lock here and now, and tells the server what you did. Its answer is the lock as it has it:
  // we take that over unless we've done something since (then a newer answer is on its way).
  class LockPlay {
    constructor({ now, send }) {
      this.now = now;
      this.send = send;
      this.R = null;
      this.S = null;
      this.seq = 0;
      this.rushing = false; // RUSH is held down
      this.onAct = null; // (result) => ...: for the page's sounds and words
    }

    begin(R, S) {
      this.R = R;
      this.S = S;
      this.seq = S ? S.seq : 0;
      this.rushing = false;
      if (S && S.rush) this.act('calm');
    }

    end() {
      this.R = null;
      this.S = null;
      this.rushing = false;
    }

    // at: when the finger really came down (an event's own time), not when we got round to it.
    act(k, event) {
      const { R, S } = this;
      if (!R || !S) return null;
      const lag = event && event.timeStamp ? Math.min(200, Math.max(0, performance.now() - event.timeStamp)) : 0;
      const t = Math.max(S.t, Math.round(this.now() - lag));
      if (t >= R.endsAt) return null;
      const res = L.act(S, R, k, t);
      this.seq += 1;
      S.seq = this.seq;
      const n = this.seq;
      this.send({ n, k, t }, (ack) => {
        if (!ack || !ack.ok) return;
        if (ack.n === this.seq && this.R === R) this.S = ack.S;
        if (this.onAck) this.onAck(ack);
      });
      if (this.onAct) this.onAct(res);
      return res;
    }

    rush(on, event) {
      if (on === this.rushing) return;
      this.rushing = on;
      this.act(on ? 'rush' : 'calm', event);
    }

    // A rival's sabotage.
    hit(h) {
      if (!this.S) return;
      this.S.fx[h.kind] = { from: h.from, until: h.until };
      this.S.guard = h.guard;
    }
  }

  class LockView extends Stage {
    constructor(canvas, { now, play }) {
      super(canvas, { now });
      this.play = play;
      this.pic = new LockPicture();
      this.look = null;
      this.shakeUntil = 0;
      this.hopAt = -1e9;
    }

    place() {
      const size = Math.floor(Math.min(this.W * 0.96, this.H * 0.94));
      return { size, x: Math.round((this.W - size) / 2), y: Math.round((this.H - size) / 2) };
    }

    // What you just did, shown where the pick is.
    show(res) {
      const { S } = this.play;
      const { size, x, y } = this.place();
      const fs = Math.round(size * 0.05);
      const a = (S.a * Math.PI) / 180;
      const [px, py] = [x + size / 2 + Math.sin(a) * size * 0.3, y + size / 2 - Math.cos(a) * size * 0.3];
      const [tx, ty] = [x + size / 2 + Math.sin(a) * size * 0.35, y + size / 2 - Math.cos(a) * size * 0.35];
      if (res.r === 'pin' || res.r === 'open') {
        this.burst(tx, ty, res.perfect ? 14 : 7, COINS, 150);
        this.note(px, py, res.perfect ? `PERFECT +${res.pts - (res.opened || 0)}` : `+${res.pts - (res.opened || 0)}`, res.perfect ? '#fff6b0' : '#ffd23f', fs);
        this.hopAt = performance.now();
      }
      if (res.r === 'open') {
        this.burst(x + size / 2, y + size / 2, 40, COINS, 330);
        this.note(x + size / 2, y + size / 2, `OPEN! +${res.opened}`, '#8be36b', Math.round(fs * 1.5), 1100);
      }
      if (res.r === 'blue') {
        this.burst(tx, ty, 12, ['#3d9bff', '#c4e6ff', '#ffffff'], 170);
        this.note(px, py, res.give ? `${L.SABOTAGES[res.give].name}!` : `+${res.pts}`, '#7fd4ff', fs);
      }
      if (res.r === 'miss') {
        this.shakeUntil = performance.now() + 260;
        this.note(px, py, 'JAMMED!', '#ff5a4d', fs);
      }
    }

    draw(t, at) {
      const { ctx } = this;
      this.R = this.play.R || this.idle;
      this.drawWall(Math.max(2, Math.round(2 * this.dpr)));
      const R = this.R;
      if (!R) return;
      if (!this.play.S && (!this.rest || this.restR !== R)) {
        this.restR = R;
        this.rest = { ...L.create(R, t), hold: Infinity };
      }
      const S = this.play.S || this.rest;
      const { size, x, y } = this.place();
      const shake = at < this.shakeUntil ? Math.round(Math.sin(at / 18) * 5 * this.dpr) : 0;
      // A soft shadow so the lock stands off the wall.
      ctx.fillStyle = 'rgba(14, 10, 23, 0.55)';
      ctx.beginPath();
      ctx.arc(x + size / 2 + shake, y + size / 2 + 5 * this.dpr, size / 2, 0, Math.PI * 2);
      ctx.fill();
      paintLock(ctx, this.pic, S, R, t, x + shake, y, size, 190);
      // Your hero in the corner, if there's room beside (or under) the lock.
      if (this.look) {
        const spr = heroSprite(this.look);
        const k = Math.max(1, Math.round((this.dpr * 56) / spr.width));
        const hop = at - this.hopAt < 260 ? Math.round(Math.sin(((at - this.hopAt) / 260) * Math.PI) * 10 * this.dpr) : 0;
        ctx.drawImage(spr, Math.round(6 * this.dpr), Math.round(this.H - spr.height * k - 6 * this.dpr - hop), spr.width * k, spr.height * k);
      }
      // When the pick's slowed by a miss: how long until it's free.
      if (t < S.jam) {
        const w = size * 0.3;
        const full = L.JAM_MS * (S.perk === 'wrist' ? 0.5 : 1);
        ctx.fillStyle = INK;
        ctx.fillRect(Math.round(x + size / 2 - w / 2 - 3), Math.round(y + size * 0.62 - 3), Math.round(w + 6), Math.round(size * 0.026 + 6));
        ctx.fillStyle = '#ff5a4d';
        ctx.fillRect(Math.round(x + size / 2 - w / 2), Math.round(y + size * 0.62), Math.round((w * (S.jam - t)) / full), Math.round(size * 0.026));
      }
    }
  }

  // ---- the big screen: everyone's locks ------------------------------------------
  class HeistView extends Stage {
    constructor(canvas, { now }) {
      super(canvas, { now });
      this.players = [];
      this.locks = new Map(); // playerId -> S
      this.pics = new Map(); // playerId -> LockPicture
      this.tiles = new Map(); // playerId -> { x, y, w, h, lock: { x, y, size } }
      this.moves = new Map(); // playerId -> { shakeUntil, hopAt, glow, glowUntil }
      this.thrown = []; // sabotages in the air: { by, to, kind, at, ms }
      this.feed = []; // { text, color, at }
      this.emotes = []; // { id, e, at }
      this.reserveTop = 0;
      this.reserveRight = 0;
      this.crown = new Image();
      this.crown.src = window.Art.crownDataURL();
    }

    setPlayers(list) {
      this.players = list;
      for (const id of [...this.locks.keys()]) if (!list.some((p) => p.id === id)) this.locks.delete(id);
    }

    setVault(R) {
      if (R && this.R && this.R.seed === R.seed && this.live) return;
      this.live = Boolean(R);
      if (R) {
        this.R = R;
        this.locks.clear();
        this.thrown = [];
        this.feed = [];
      }
    }

    // Between vaults (and before the first): the locks wait, still.
    setIdle(tier, level) {
      this.live = false;
      this.R = { seed: 7 + tier, tier, level, mult: 1, sab: true, start: 0, idle: true };
      this.locks.clear();
      this.thrown = [];
    }

    move(id) {
      if (!this.moves.has(id)) this.moves.set(id, { shakeUntil: 0, hopAt: -1e9, glow: '', glowUntil: 0 });
      return this.moves.get(id);
    }

    name(id) {
      return this.players.find((p) => p.id === id)?.name || 'Someone';
    }

    say(text, color) {
      this.feed.push({ text, color, at: performance.now() });
      if (this.feed.length > 4) this.feed.shift();
    }

    setLocks(list) {
      for (const [id, S] of list) this.locks.set(id, S);
    }

    // What changed since the last tick, and what happened.
    update({ u, n }) {
      this.setLocks(u);
      const at = performance.now();
      for (const e of n) {
        const tile = this.tiles.get(e.id || e.by);
        if (!tile) continue;
        const m = this.move(e.id || e.by);
        const { x, y, size } = tile.lock;
        const [cx, cy] = [x + size / 2, y + size / 2];
        const fs = Math.max(8, Math.round(size * 0.075));
        if (e.type === 'pin') {
          m.hopAt = at;
          this.note(cx, y + size * 0.2, `${e.perfect ? 'PERFECT ' : ''}+${e.pts}`, e.perfect ? '#fff6b0' : '#ffd23f', fs);
        } else if (e.type === 'open') {
          m.hopAt = at;
          m.glow = '#8be36b';
          m.glowUntil = at + 700;
          this.burst(cx, cy, Math.min(36, Math.ceil(size / 12)), COINS, 220);
          this.note(cx, cy, `OPEN! +${e.pts}`, '#8be36b', Math.round(fs * 1.3), 1200);
          if (e.first && e.n > 0) this.say(`${this.name(e.id)} is first through lock ${e.n + 1}! +${e.first}`, '#ffd23f');
        } else if (e.type === 'miss') {
          m.shakeUntil = at + 260;
          m.glow = '#ff5a4d';
          m.glowUntil = at + 260;
        } else if (e.type === 'blue') {
          this.burst(cx, cy, 8, ['#3d9bff', '#c4e6ff'], 160);
        } else if (e.type === 'sab') {
          this.thrown.push({ ...e, at, ms: 520 });
          this.say(`${this.name(e.by)} ${L.SABOTAGES[e.kind].verb} ${this.name(e.to)}!`, L.SABOTAGES[e.kind].color);
        }
        if (this.onNews) this.onNews(e);
      }
    }

    emote(id, e) {
      this.emotes.push({ id, e, at: performance.now() });
    }

    // As many tiles as there are heroes, as big as they'll fit.
    layout() {
      const u = this.dpr;
      const top = (this.reserveTop + 12) * u;
      const left = 16 * u;
      const W = this.W - left - Math.max(16, this.reserveRight) * u;
      const H = this.H - top - 34 * u; // clear of the treasure
      const n = this.players.length;
      this.tiles.clear();
      if (!n || W < 40 || H < 40) return;
      let best = null;
      for (let cols = 1; cols <= n; cols++) {
        const rows = Math.ceil(n / cols);
        const w = W / cols;
        const h = H / rows;
        const size = Math.min(w * 0.9, (h - 8 * u) / 1.3, 560 * u);
        if (!best || size > best.size) best = { cols, rows, w, h, size };
      }
      const { cols, rows, w, h, size } = best;
      const cw = Math.min(w, size * 1.32);
      const ch = Math.min(h, size * 1.3 + 22 * u);
      this.players.forEach((p, i) => {
        const row = Math.floor(i / cols);
        const inRow = row === rows - 1 ? n - row * cols : cols;
        const x = left + (W - inRow * cw) / 2 + (i % cols) * cw;
        const y = top + (H - rows * ch) / 2 + row * ch;
        const s = Math.floor(size);
        this.tiles.set(p.id, { x, y, w: cw, h: ch, lock: { x: Math.round(x + (cw - s) / 2), y: Math.round(y + (ch - s * 1.3) / 2), size: s } });
      });
    }

    draw(t, at) {
      const { ctx } = this;
      const u = this.dpr;
      this.drawWall(Math.max(3, Math.round(3 * u)));
      if (!this.R) return;
      this.layout();
      const top = this.players.reduce((b, p) => (p.score > 0 && (!b || p.score > b.score) ? p : b), null);
      for (const p of this.players) {
        const tile = this.tiles.get(p.id);
        if (!tile) continue;
        const { size } = tile.lock;
        const m = this.move(p.id);
        let S = this.locks.get(p.id);
        if (!S) {
          if (!this.rest || this.restR !== this.R) {
            this.restR = this.R;
            this.rest = { ...L.create(this.R, t), hold: Infinity };
          }
          S = this.rest;
        }
        const shake = at < m.shakeUntil ? Math.round(Math.sin(at / 18) * 4 * u) : 0;
        const x = tile.lock.x + shake;
        const y = tile.lock.y;
        ctx.globalAlpha = p.connected ? 1 : 0.4;
        // A ring behind the lock: green when it opens, red on a slip.
        const glow = at < m.glowUntil ? m.glow : null;
        ctx.fillStyle = glow || 'rgba(14, 10, 23, 0.6)';
        ctx.beginPath();
        ctx.arc(x + size / 2, y + size / 2 + (glow ? 0 : size * 0.02), size * (glow ? 0.53 : 0.51), 0, Math.PI * 2);
        ctx.fill();
        if (!this.pics.has(p.id)) this.pics.set(p.id, new LockPicture());
        paintLock(ctx, this.pics.get(p.id), S, this.R, t, x, y, size, 130);

        // The hero at the bottom left of their lock, and their name under it.
        const spr = heroSprite(p);
        const k = Math.max(1, Math.round((size * 0.34) / spr.width));
        const hop = at - m.hopAt < 260 ? Math.sin(((at - m.hopAt) / 260) * Math.PI) * size * 0.06 : 0;
        const hx = Math.round(x - size * 0.06);
        const hy = Math.round(y + size * 1.02 - spr.height * k - hop);
        ctx.drawImage(spr, hx, hy, spr.width * k, spr.height * k);
        if (top && top.id === p.id && this.crown.complete && this.crown.naturalWidth) {
          const cw = this.crown.naturalWidth * k;
          ctx.drawImage(this.crown, Math.round(hx + (spr.width * k - cw) / 2), Math.round(hy - this.crown.naturalHeight * k * 0.75), cw, this.crown.naturalHeight * k);
        }
        const fs = Math.max(8, Math.min(Math.round(22 * u), Math.round(size * 0.085)));
        words(ctx, p.name, x + size / 2, y + size * 1.1, fs, p.connected ? '#f4ead5' : '#a99cc7');
        words(ctx, p.connected ? `${p.score} GOLD · LOCK ${S.n + 1}` : 'AWAY', x + size / 2, y + size * 1.1 + fs * 1.5, Math.max(7, Math.round(fs * 0.72)), '#ffd23f');

        // Sabotages they're carrying (top left) and suffering (top right, with what's left of each).
        const ik = Math.max(1, Math.round((size * 0.15) / 14));
        S.held.forEach((kind, i) => ctx.drawImage(icon(kind), Math.round(x + i * 15 * ik), Math.round(y - 2 * u), 14 * ik, 14 * ik));
        let fxAt = 0;
        for (const kind of L.SABOTAGE_KEYS) {
          if (!L.active(S, kind, t)) continue;
          const fx = S.fx[kind];
          const ix = Math.round(x + size - 14 * ik - fxAt * 15 * ik);
          const iy = Math.round(y - 2 * u);
          ctx.fillStyle = 'rgba(255, 77, 77, 0.35)';
          ctx.fillRect(ix - ik, iy - ik, 16 * ik, 18 * ik);
          ctx.drawImage(icon(kind), ix, iy, 14 * ik, 14 * ik);
          ctx.fillStyle = L.SABOTAGES[kind].color;
          ctx.fillRect(ix, iy + 14 * ik + ik, Math.round((14 * ik * (fx.until - t)) / (fx.until - fx.from)), Math.max(1, ik));
          fxAt += 1;
        }
        ctx.globalAlpha = 1;
      }
      if (!this.live) { // the page's words go over the waiting locks: dim them
        ctx.fillStyle = 'rgba(27, 20, 38, 0.72)';
        ctx.fillRect(0, 0, this.W, this.H);
      }
      this.drawThrown(at);
      this.drawEmotes(at);
      this.drawFeed(at);
    }

    // Sabotages fly in an arc from one lock to another.
    drawThrown(at) {
      const { ctx } = this;
      this.thrown = this.thrown.filter((o) => {
        const a = this.tiles.get(o.by);
        const b = this.tiles.get(o.to);
        if (!a || !b) return false;
        const k = (at - o.at) / o.ms;
        const mid = (q) => [q.lock.x + q.lock.size / 2, q.lock.y + q.lock.size / 2];
        const [ax, ay] = mid(a);
        const [bx, by] = mid(b);
        if (k >= 1) {
          const c = L.SABOTAGES[o.kind].color;
          this.burst(bx, by, 22, [c, '#ffffff', c], 240);
          this.note(bx, by, `${L.SABOTAGES[o.kind].verb}!`, c, Math.max(9, Math.round(b.lock.size * 0.085)), 1300);
          this.move(o.to).shakeUntil = at + 300;
          return false;
        }
        const x = ax + (bx - ax) * k;
        const y = ay + (by - ay) * k - Math.sin(k * Math.PI) * Math.min(160 * this.dpr, Math.hypot(bx - ax, by - ay) * 0.35);
        const s = Math.max(1, Math.round((a.lock.size * 0.24) / 14)) * 14;
        ctx.save();
        ctx.translate(Math.round(x), Math.round(y));
        ctx.rotate(Math.round(k * 12) * (Math.PI / 4));
        ctx.drawImage(icon(o.kind), -s / 2, -s / 2, s, s);
        ctx.restore();
        return true;
      });
    }

    drawEmotes(at) {
      const { ctx } = this;
      this.emotes = this.emotes.filter((e) => at - e.at < 1800);
      for (const e of this.emotes) {
        const tile = this.tiles.get(e.id);
        if (!tile) continue;
        const fs = Math.round(tile.lock.size * 0.2);
        ctx.font = `${fs}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(window.WW.EMOTES[e.e] || '', tile.lock.x + tile.lock.size * 0.14, tile.lock.y + tile.lock.size * 0.55 - Math.min(1, (at - e.at) / 300) * fs * 0.5);
      }
    }

    // The latest news, under the leaderboard (at the bottom left if there isn't one).
    drawFeed(at) {
      const { ctx } = this;
      const u = this.dpr;
      this.feed = this.feed.filter((f) => at - f.at < 5000);
      const room = this.reserveRight > 60 ? this.reserveRight - 24 : 360;
      const longest = this.feed.reduce((n, f) => Math.max(n, f.text.length), 0);
      const fs = Math.max(6, Math.min(11, Math.floor((room - 16) / Math.max(1, longest)))) * u;
      const left = this.reserveRight > 60 ? this.W - (this.reserveRight - 10) * u : 12 * u;
      this.feed.forEach((f, i) => {
        const y = this.H - (this.feed.length - i) * fs * 2.2 - 14 * u;
        ctx.font = `${fs}px ${FONT}`;
        ctx.fillStyle = 'rgba(27, 20, 38, 0.82)';
        ctx.fillRect(Math.round(left), Math.round(y - fs), Math.round(ctx.measureText(f.text).width + 16 * u), Math.round(fs * 2));
        words(ctx, f.text, left + 8 * u, y, fs, f.color, 'left');
      });
    }
  }

  window.Heist = { LockPlay, LockView, HeistView, iconURL };
})();
