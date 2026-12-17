// Word Warriors - multiplayer pixel fantasy typing battle.
// One host screen shows the QR code + battlefield, players join from their phones.
const express = require('express');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const WORDS = require('./words');
const DRAW_WORDS = require('./draw-words');
const DRAW_CHARACTERS = require('./draw-characters');
const DRAW_TITLES = require('./draw-titles');
const DRAW_FOOD = require('./draw-food');
const DRAW_PEOPLE = require('./draw-people');
const DRAW_VERBS = require('./draw-verbs');
const DRAW_ANIMALS = require('./draw-animals');
const { langOf } = require('./draw-languages');
const BRAWL = require('./brawl');
const BRAWL_RULES = require('./public/js/brawl-rules');
const ARTY = require('./artillery');
const ARTY_RULES = require('./public/js/arty-rules');
const HEIST = require('./heist');
const LOCK_RULES = require('./public/js/lock-rules');

const PORT = Number(process.env.PORT) || 3000;
// Render sets RENDER and RENDER_EXTERNAL_URL; there the only address phones can reach is the public one.
const ON_RENDER = Boolean(process.env.RENDER);
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');

// ---- Game tuning -----------------------------------------------------------
// flight: team battle, how long an attack takes to cross the field.
const ROUNDS = [
  { key: 'easy', name: 'EASY', title: 'Slime Swarm', monster: 'slime', duration: 45000,
    spawnEvery: [1500, 2200], fall: [9500, 11500], maxActive: 5, multiplier: 1, flight: 7000 },
  { key: 'medium', name: 'MEDIUM', title: 'Bat Storm', monster: 'bat', duration: 50000,
    spawnEvery: [1350, 1900], fall: [9000, 10500], maxActive: 6, multiplier: 2, flight: 6500 },
  { key: 'hard', name: 'HARD', title: 'Skull Inferno', monster: 'skull', duration: 55000,
    spawnEvery: [1250, 1750], fall: [8500, 10000], maxActive: 7, multiplier: 3, flight: 6000 },
];
// Game length and difficulty (host options). A full game climbs through all three rounds (then the boss
// finale, if it's on); one round plays just the round that matches the difficulty. Difficulty also sets
// the pace of every round: how long words take to fall (or attacks to fly), how often new ones come and
// how many can be on screen at once.
const LENGTHS = ['full', 'one'];
const LEVELS = {
  easy: { round: 0, fall: 1.3, spawn: 1.25, active: -1 },
  normal: { round: 1, fall: 1, spawn: 1, active: 0 },
  hard: { round: 2, fall: 0.8, spawn: 0.8, active: 1 },
};
const LEVEL_KEYS = Object.keys(LEVELS);
const COUNTDOWN_MS = 4000;
const INTERMISSION_MS = 9000;
const SOLO_INTERMISSION_MS = 5000;
const SPAWN_LEAD_MS = 150; // words start slightly in the future so every client sees them enter
const STOP_SPAWN_BEFORE_END_MS = 3000;
const TEAM_HP = 6000; // each team's HP in a team battle, scaled up for bigger teams
const KO_DELAY_MS = 1500; // let the knockout blow land before the results
const POWERS = ['potion', 'slow', 'haste', 'shield', 'fury'];
const POWER_FIRST_MS = [6000, 10000]; // first power-up of a round appears this long after it starts
const POWER_EVERY_MS = [9000, 15000]; // then this long after the last one is taken or fades
const POWER_LIFE_MS = 9000; // a power-up floats this long before it fades
const EFFECT_MS = { slow: 10000, haste: 10000, shield: 6000, fury: 10000 };
const SLOW_FACTOR = 1.6; // Slow Time: attacks coming at your team take this much longer
const HASTE_FACTOR = 0.6; // Haste: your team's attacks fly this much faster
const POTION_HEAL = 0.15; // Health Potion: share of max HP restored
const MAX_PLAYERS = 60;
const MODES = ['ffa', 'teams', 'royale', 'draw', 'brawl', 'artillery', 'castle', 'heist'];
const WORDLESS = ['draw', 'brawl', 'artillery', 'castle', 'heist']; // modes with no falling words to type
const HEIST_BOARD_MS = 400; // lockpick: how often every screen hears everyone's gold
const CLASSES = ['knight', 'wizard', 'archer', 'rogue', 'cleric', 'barbarian', 'ninja', 'necromancer', 'druid', 'pirate', 'bard', 'valkyrie'];
const COLOR_COUNT = 8;
const SKIN_COUNT = 4;
const HAIR_COUNT = 8; // 0 = the class's own hair color
const TRIM_COUNT = 6;
const PET_COUNT = 11; // 0 = no pet

// Auto-type guard: every claim carries the gaps between the player's keystrokes for that word.
const KEY_MIN_MS = 25; // a word typed faster than this per letter on average (~400+ WPM) is a machine
const KEY_EVEN_CV = 0.2; // recent gaps this even (spread / average) are a machine; people sit around 0.4+
const KEY_SAMPLE = 30; // recent gaps kept per player for that check
const KEY_SAMPLE_MIN = 12; // ...and how many it needs before judging
const KEY_CLOCK_SLACK_MS = 500; // typing can't take longer than the word has been on screen, give or take this
const FLAG_AFTER = 3; // blocked words before a player is marked as a suspected auto-typer

// Boss finale (a host option): a fourth round against the Dragon King. Every word typed hurts it.
const BOSS_ROUND = { key: 'boss', name: 'BOSS', title: 'The Dragon King', monster: 'boss', pool: 'hard', duration: 60000,
  spawnEvery: [1150, 1650], fall: [8000, 9500], maxActive: 6, multiplier: 3 };
const BOSS_HP = 5000; // for one hero; it grows with the crowd
const BOSS_FINISH_BONUS = 1000; // for the hero who lands the final blow
const BOSS_CLEAR_BONUS = 500; // for everyone who hurt the boss, when it goes down
const BOSS_DOWN_MS = 3000; // the boss's fall plays out before the results

// Battle royale: every hero fights their own monsters with ROYALE_HP. A word that reaches a hero hurts
// them; at 0 HP they're out. There are no rounds or breaks: the stages below take over one after another
// (`at` ms into the battle), the last one keeps speeding up, and the last hero standing wins. Each hero
// types alone, so the pace is gentler than a shared round's.
const ROYALE_HP = 100;
const ROYALE_STAGES = [
  { at: 0, spawnEvery: [1700, 2400], fall: [10000, 12000], maxActive: 4, damage: 10 },
  { at: 40000, spawnEvery: [1800, 2400], fall: [9500, 11000], maxActive: 5, damage: 15 },
  { at: 100000, spawnEvery: [2000, 2600], fall: [9000, 10500], maxActive: 5, damage: 20 },
];
const ROYALE_RAMP_MS = 30000; // in the last stage, every this long...
const ROYALE_RAMP = 0.88; // ...words come and fall this much faster
const ROYALE_RAMP_MAX = 8;
const ROYALE_MAX_MS = 12 * 60000; // a battle still going after this ends, healthiest hero first
const ROYALE_BOARD_MS = 250; // how often changed HP and scores go out to every screen

// Draw battle: heroes take turns drawing a word on their phone while everyone else guesses it. The drawer
// picks one of three words (easy, medium, hard: harder ones are worth more). Guessers score more the
// sooner they get it, the first three get a bonus on top, and the drawer scores for every hero who gets it.
// No streaks, perks, skills or special words here. The host picks one or more categories to draw from;
// `noun` is what a category's entries are, for the screens ("PICK A CHARACTER"), and `short` labels a
// word's category while it's drawn.
const DRAW_CATEGORIES = [
  { key: 'things', name: 'EVERYDAY THINGS', short: 'THINGS', noun: 'WORD', words: DRAW_WORDS },
  { key: 'verbs', name: 'VERBS', short: 'VERBS', noun: 'VERB', words: DRAW_VERBS },
  { key: 'animals', name: 'ANIMALS', short: 'ANIMALS', noun: 'ANIMAL', words: DRAW_ANIMALS },
  { key: 'food', name: 'FOOD', short: 'FOOD', noun: 'FOOD', words: DRAW_FOOD.food },
  { key: 'pinoyfood', name: 'PINOY FOOD', short: 'PINOY FOOD', noun: 'FOOD', words: DRAW_FOOD.pinoy },
  { key: 'disney', name: 'DISNEY', short: 'DISNEY', noun: 'CHARACTER', words: DRAW_CHARACTERS.disney },
  { key: 'pixar', name: 'PIXAR', short: 'PIXAR', noun: 'CHARACTER', words: DRAW_CHARACTERS.pixar },
  { key: 'dreamworks', name: 'DREAMWORKS', short: 'DREAMWORKS', noun: 'CHARACTER', words: DRAW_CHARACTERS.dreamworks },
  { key: 'anime', name: 'ANIME', short: 'ANIME', noun: 'CHARACTER', words: DRAW_CHARACTERS.anime },
  { key: 'cartoons', name: 'CARTOONS', short: 'CARTOONS', noun: 'CHARACTER', words: DRAW_CHARACTERS.cartoons },
  { key: 'pinoy', name: 'PINOY TV & MOVIES', short: 'PINOY TV/MOVIES', noun: 'TITLE', words: DRAW_TITLES.pinoy },
  { key: 'movies', name: 'FAMOUS MOVIES', short: 'MOVIES', noun: 'TITLE', words: DRAW_TITLES.movies },
  { key: 'songs', name: 'OPM & INTERNATIONAL SONGS', short: 'SONGS', noun: 'SONG', words: DRAW_TITLES.songs },
  { key: 'stars', name: 'ACTORS & ARTISTS', short: 'STARS', noun: 'STAR', words: DRAW_PEOPLE.stars },
  { key: 'isd', name: 'ISD PEOPLE', short: 'ISD PEOPLE', noun: 'PERSON', words: DRAW_PEOPLE.isd },
];
const DRAW_CAT_KEYS = DRAW_CATEGORIES.map((c) => c.key);
const DRAW_CHARACTER_CATS = DRAW_CATEGORIES.filter((c) => c.noun === 'CHARACTER').map((c) => c.key);
const DRAW_ROUNDS = { full: 2, one: 1 }; // how many times every hero draws, by game length
const DRAW_TIME = { easy: 100000, normal: 80000, hard: 60000 }; // drawing time per turn, by difficulty
const DRAW_CHOOSE_MS = 12000; // the drawer picks a word (or gets the medium one)
const DRAW_REVEAL_MS = 4500; // the word, and who got it
const DRAW_STANDINGS_MS = 5000; // then everyone's scores, before the next turn (not after the last: the results follow)
const DRAW_ALL_IN_MS = 1500; // everyone guessed it: a moment to see that before the reveal
const DRAW_GONE_MS = 6000; // a drawer who drops out this long loses the turn
const DRAW_POINTS = { easy: 100, medium: 150, hard: 200 }; // what a word is worth
const DRAW_ORDER_BONUS = [0.3, 0.2, 0.1]; // the first three to guess get this share of the word's points on top
const DRAW_GUESS_GAP_MS = 600; // between one player's guesses
const DRAW_FEED = 30; // guesses kept per turn, so a phone that reconnects sees the conversation so far
const DRAW_INK_MAX = 30000; // points in one drawing
const DRAW_COLORS = 12; // the palette's size (the colors themselves are on the phones)
const DRAW_SIZES = 3; // brush sizes
const DRAW_W = 1000; // the board is DRAW_W x DRAW_H in the units strokes use (4:3)
const DRAW_H = 750;

// Streaks (option): words in a row without a typo multiply their points.
const STREAK_STEPS = [[10, 3], [6, 2], [3, 1.5]];
const TEAM_STREAK_MAX = 2; // team battle damage multiplier tops out here

// Special words (option, free for all and solo): now and then a falling word is gold, ice or a bomb.
const SPECIALS = ['gold', 'ice', 'bomb'];
const SPECIAL_CHANCE = 0.12; // share of new words that are special, one on screen at a time
const GOLD_FACTOR = 3; // gold words are worth this many times their points
const ICE_MS = 6000; // ice slows every word on screen for this long
const ICE_FACTOR = 1.8; // ...by this much
const BOMB_SHARE = 0.5; // a bomb blasts every word on screen and pays this share of their points

// Class perks (option): each class scores more on one kind of word. The bonuses are sized so that every
// perk adds about 10% to an average game: they were measured over simulated games with the real word
// lists, and a perk that fires on less of your points gets a bigger bonus. Only things about the word
// (and your own typing) count, never when you hit it, so a perk is worth the same in solo, in a crowd
// and in a team battle. test(word, player, room) runs before the claim updates the player.
const vowels = (t) => (t.match(/[aeiou]/g) || []).length;
const specialsOn = (room) => room.options.specials && room.mode !== 'teams';
const PERKS = {
  knight: { bonus: 0.45, test: (w) => w.text.length <= 7 }, // 22% of a game's points
  barbarian: { bonus: 0.18, test: (w) => w.text.length >= 8 && w.text.length <= 10 }, // 52%
  wizard: { bonus: 0.4, test: (w) => w.text.length >= 11 }, // 25%
  archer: { bonus: 0.25, test: (w) => /[jkqvwxyz]/.test(w.text) }, // 42%
  rogue: { bonus: 0.25, test: (w) => w.text.includes('s') }, // 39%
  necromancer: { bonus: 0.6, test: (w) => /(.)\1/.test(w.text) }, // 18%
  druid: { bonus: 0.25, test: (w) => vowels(w.text) >= 4 }, // 40%
  valkyrie: { bonus: 0.65, test: (w) => /^[aeiou]/.test(w.text) }, // 16%
  bard: { bonus: 0.35, test: (w, pl) => pl.lastLen === w.text.length }, // 26%
  pirate: { bonus: 0.5, test: (w, pl) => (pl.typed + 1) % 5 === 0 }, // 20%
  ninja: { bonus: 0.12, test: (w, pl) => !pl.typoSince }, // ~80% for most typists
  // Special words fall only in free for all and solo; without them the cleric gets a little on everything.
  cleric: { bonus: (room) => (specialsOn(room) ? 0.6 : 0.1), test: (w, pl, room) => !specialsOn(room) || Boolean(w.special) }, // ~16%
};
const CLERIC_POWER_BOOST = 1.5; // team battle: a cleric's power-ups last (or heal) this much more

// Skills (option): every SKILL_WORDS words you type charge your class's skill; then you can use it once.
// Each is worth about three words' points: boosts add to your next words' base points (not on top of
// your streak), strikes hit words on screen for their base points, so no class pulls ahead by its skill.
const SKILL_WORDS = 8;
const SKILLS = {
  knight: { name: 'RALLY', kind: 'empower', count: 3, mult: 2 },
  barbarian: { name: 'BERSERK', kind: 'empower', count: 2, mult: 2.5 },
  cleric: { name: 'DIVINE FAVOR', kind: 'empower', count: 4, mult: 1.75 },
  druid: { name: 'OVERGROWTH', kind: 'empower', count: 6, mult: 1.5 },
  wizard: { name: 'METEOR', kind: 'strike', pick: 'rich', count: 2, share: 1.2 },
  rogue: { name: 'BACKSTAB', kind: 'strike', pick: 'low', count: 3, share: 1 },
  archer: { name: 'ARROW RAIN', kind: 'strike', pick: 'high', count: 3, share: 1 },
  ninja: { name: 'SHURIKEN STORM', kind: 'strike', pick: 'random', count: 3, share: 1 },
  pirate: { name: 'CANNON BARRAGE', kind: 'strike', pick: 'random', count: 4, share: 0.75 },
  valkyrie: { name: 'THUNDERCLAP', kind: 'strike', pick: 'low', count: 6, share: 0.5 },
  necromancer: { name: 'RAISE DEAD', kind: 'raise', count: 3 },
  bard: { name: 'ENCORE', kind: 'encore', count: 3 },
};
const SKILL_LAUNCHES = 3; // team battle: a strike with nothing to block fires up to this many attacks
const CLUTCH_PROGRESS = 0.85; // a word typed past this far down counts as a clutch save

// Host options. Solo quests always play with the defaults.
// artyFfa: artillery as a free for all (every hero for themselves) instead of two teams. flood: when an
// artillery (or castle) battle floods, artyMap: the battlefield it's on (a key, or 'random').
const OPTION_KEYS = ['streaks', 'specials', 'boss', 'perks', 'skills', 'awards', 'emotes', 'chat', 'artyFfa'];
const DEFAULT_OPTIONS = {
  streaks: true, specials: true, boss: true, perks: true, skills: true, awards: true, emotes: true, chat: true, artyFfa: false, onlyMine: false,
  length: 'full', level: 'normal', drawCats: ['things'], flood: 'normal', artyMap: 'random',
};
const MY_WORDS_MAX = 300; // custom words the host can add
const MY_WORDS_MIN = 6; // "only my words" needs at least this many for a round, or the built-in words fill in
const EMOTE_COUNT = 6;
const EMOTE_GAP_MS = 1200; // per player

// Lobby chat (option): short messages from phones, shown on the big screen and every phone in the lobby.
const CHAT_MAX = 80; // characters per message
const CHAT_LOG = 30; // messages kept per room, so newcomers see the conversation so far
const CHAT_GAP_MS = 1500; // per player
// A basic filter for an office crowd: these words (English and Tagalog) are masked with asterisks. Short
// ones only match as whole words ("bobo", not "boboto"); the rest also catch longer forms ("putangina").
const CHAT_WHOLE = ['puta', 'bobo', 'tanga', 'gago', 'gaga', 'ulol', 'puki', 'tite', 'cunt', 'dick', 'slut', 'whore', 'fag', 'nigga'];
const CHAT_STEMS = ['fuck', 'shit', 'bitch', 'asshole', 'bastard', 'motherf', 'nigger', 'pussy', 'putang', 'tangina',
  'tangna', 'pakyu', 'punyeta', 'tarantado', 'kupal', 'hayop ka', 'leche ka'];
const CHAT_FILTER = new RegExp(`\\b(?:(?:${CHAT_WHOLE.join('|')})\\b|(?:${CHAT_STEMS.join('|')})[a-z]*)`, 'gi');
function cleanChat(text) {
  const t = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
  return t.replace(CHAT_FILTER, (m) => m[0] + '*'.repeat(m.length - 1));
}

// Daily quest: one seeded run a day, the same words for everyone. The day turns over at midnight here.
const DAILY_TZ = process.env.DAILY_TZ || 'Asia/Manila';
const dayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: DAILY_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
  .format(new Date());

// ---- Hall of fame ----------------------------------------------------------
// Best scores survive restarts. Solo and battle are ranked separately because in a
// battle the words are split between everyone on the field. The daily board starts over each day.
const HALL_FILE = path.join(__dirname, 'data', 'highscores.json');
const HALL_SIZE = 100; // entries kept per board
const hall = loadHall();

function loadHall() {
  try {
    const data = JSON.parse(fs.readFileSync(HALL_FILE, 'utf8'));
    const daily = data.daily && data.daily.date ? { date: data.daily.date, list: [].concat(data.daily.list || []) } : { date: '', list: [] };
    return { solo: [].concat(data.solo || []), battle: [].concat(data.battle || []), daily };
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`Could not read ${HALL_FILE}: ${err.message}`);
    return { solo: [], battle: [], daily: { date: '', list: [] } };
  }
}

function boardList(board) {
  if (board !== 'daily') return hall[board];
  const today = dayKey();
  if (hall.daily.date !== today) hall.daily = { date: today, list: [] };
  return hall.daily.list;
}

function saveHall() {
  try {
    fs.mkdirSync(path.dirname(HALL_FILE), { recursive: true });
    fs.writeFileSync(HALL_FILE, JSON.stringify(hall, null, 2));
  } catch (err) {
    console.warn(`Could not save high scores: ${err.message}`);
  }
}

// Returns the entry's 1-based rank, or null if it didn't make the board. Ties go to whoever got there first.
function addToHall(board, entry) {
  const list = boardList(board);
  let i = list.findIndex((e) => entry.score > e.score || (entry.score === e.score && entry.kills > e.kills));
  if (i < 0) i = list.length;
  if (i >= HALL_SIZE) return null;
  list.splice(i, 0, entry);
  if (list.length > HALL_SIZE) list.length = HALL_SIZE;
  return i + 1;
}

// ---- HTTP ------------------------------------------------------------------
const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000 });

// A fingerprint of the code phones and the big screen run. Pages compare it with the server's on every
// (re)connect, so a page left open across an update reloads itself instead of running old code against
// the new server (which, for one, refuses claims without keystroke timings).
const BUILD = (() => {
  const hash = crypto.createHash('sha1');
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else hash.update(fs.readFileSync(p));
    }
  };
  walk(path.join(__dirname, 'public'));
  hash.update(fs.readFileSync(__filename));
  hash.update(fs.readFileSync(path.join(__dirname, 'brawl.js'))); // the duel's snapshots are read by the pages
  hash.update(fs.readFileSync(path.join(__dirname, 'artillery.js'))); // ...and artillery's shots
  hash.update(fs.readFileSync(path.join(__dirname, 'heist.js'))); // ...and lockpick's taps
  return hash.digest('hex').slice(0, 12);
})();
app.get('/build.js', (req, res) => {
  res.type('js').set('Cache-Control', 'no-store').send(`window.WW_BUILD = ${JSON.stringify(BUILD)};`);
});

const fontDir = path.dirname(require.resolve('@fontsource/press-start-2p/package.json'));
app.use('/vendor/press-start-2p', express.static(fontDir));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));
app.get('/play', (req, res) => res.sendFile(path.join(__dirname, 'public', 'play.html')));

app.get('/api/network', (req, res) => {
  res.json({ port: PORT, publicUrl: PUBLIC_URL, addresses: ON_RENDER ? [] : lanAddresses() });
});

app.get('/api/highscores', (req, res) => {
  res.set('Cache-Control', 'no-store').json({
    solo: hall.solo.slice(0, 10), battle: hall.battle.slice(0, 10), daily: boardList('daily').slice(0, 10), day: dayKey(),
  });
});

app.get('/api/qr', async (req, res) => {
  const text = String(req.query.text || '');
  if (!text || text.length > 300) return res.status(400).send('bad text');
  try {
    const svg = await QRCode.toString(text, {
      type: 'svg', margin: 1, errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#ffffff' },
    });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  } catch (err) {
    res.status(500).send('qr failed');
  }
});

// Best guess at the address phones on the same Wi-Fi can reach; virtual adapters sink to the bottom.
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      let score = 0;
      if (a.address.startsWith('192.168.')) score += 3;
      else if (a.address.startsWith('10.')) score += 2;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) score += 1;
      if (/wi-?fi|wlan|wireless|ethernet|en\d/i.test(name)) score += 2;
      if (/vethernet|virtual|vmware|vbox|wsl|docker|hyper-v|loopback|tailscale|zerotier/i.test(name)) score -= 6;
      out.push({ name, address: a.address, score });
    }
  }
  return out.sort((a, b) => b.score - a.score).map(({ name, address }) => ({ name, address }));
}

// ---- Rooms -----------------------------------------------------------------
const rooms = new Map();
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const token = () => crypto.randomBytes(12).toString('hex');
const shortId = () => crypto.randomBytes(4).toString('hex');
const clampInt = (v, max) => Math.min(max - 1, Math.max(0, Math.floor(Number(v) || 0)));
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const hashStr = (s) => [...String(s)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
// Repeatable random numbers for the daily quest (mulberry32).
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const roll = (room, lo, hi) => lo + room.rng() * (hi - lo); // spawn randomness; seeded in a daily quest

// The host's own words: letters only, 3 to 13 long, no repeats.
function cleanWords(text) {
  const words = String(text || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && w.length <= 13);
  return [...new Set(words)].slice(0, MY_WORDS_MAX);
}

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(name) {
  return String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);
}

function cleanLook(data) {
  return {
    cls: CLASSES.includes(data.cls) ? data.cls : CLASSES[0],
    color: clampInt(data.color, COLOR_COUNT),
    skin: clampInt(data.skin, SKIN_COUNT),
    hair: clampInt(data.hair, HAIR_COUNT),
    trim: clampInt(data.trim, TRIM_COUNT),
    pet: clampInt(data.pet, PET_COUNT),
  };
}

// Per-game typing stats, for the end-of-game awards. Draw battle: points for drawing, how often the hero
// guessed first, and their quickest guess (ms).
const newStats = () => ({ words: 0, chars: 0, gapChars: 0, typeMs: 0, typos: 0, bestStreak: 0, clutch: 0, specials: 0, bossDmg: 0, bossKill: false,
  drawPts: 0, firsts: 0, quickest: 0 });
// Per-game state for perks and skills: words typed, the last word's length, a typo since the last word,
// skill charge, an active boost ({ left, extra }) and the base points of the last few words.
const newKit = () => ({ typed: 0, lastLen: 0, typoSince: false, charge: 0, empower: null, recent: [] });

function newPlayer(data) {
  return {
    id: shortId(), token: token(), name: cleanName(data.name) || 'Hero', ...cleanLook(data),
    score: 0, kills: 0, roundScores: ROUNDS.map(() => 0), team: 0, streak: 0, stats: newStats(), ...newKit(),
    socketId: null, connected: true, joinedAt: Date.now(), bot: Boolean(data.bot),
    keyGaps: [], strikes: 0, flagged: false, // auto-type guard
    ...newRoyale(),
  };
}

// Battle royale: HP, whether (and in what place) the hero was knocked out, and their own field of words.
// `late`: joined after the battle started, so they watch this one.
const newRoyale = () => ({ hp: ROYALE_HP, out: false, place: null, late: false, field: null });

// The spawn clock for falling words, plus the words used recently so they don't repeat too soon.
const newStream = (nextSpawnAt = 0) => ({ nextSpawnAt, lastSpawnAt: 0, used: new Set() });

// A battle royale hero's own field. Free for all and solo use the room itself as the one shared field
// (room.words, room.stream, room.iceUntil, room.escaped). hits: damage taken, latest last.
const newField = (owner, now) => ({ owner, words: new Map(), stream: newStream(now + 200), iceUntil: 0, escaped: [], hits: [] });
const fieldOf = (room, player) => (room.mode === 'royale' ? player.field : room);

// Where a field's events go: the whole room for a shared field, just its hero for their own.
function fieldOut(room, f) {
  if (f === room) return io.to(channel(room));
  return f.owner.socketId ? io.to(f.owner.socketId) : { emit() {} };
}

// Battle royale: a hero's skill plays on their own phone and the big screen, not on everyone's.
function skillOut(room, player) {
  if (room.mode !== 'royale') return io.to(channel(room));
  const to = [player.socketId, room.hostSocketId].filter(Boolean);
  return to.length ? io.to(to) : { emit() {} };
}
const crowdFactor = (heroes) => Math.min(2.2, 1 + 0.12 * (heroes - 1));

// Solo rooms run the same rounds with one player and no host screen. A daily quest is a solo room with
// seeded spawns.
function createRoom(solo = false, daily = false) {
  const room = {
    code: makeCode(),
    solo,
    daily: daily ? dayKey() : null,
    rng: Math.random,
    options: { ...DEFAULT_OPTIONS, words: [] },
    rounds: ROUNDS,
    boss: null, // boss round: { hp, max, down }
    royale: null, // battle royale: { start, nextAt, ramp, total, left }
    draw: null, // draw battle: whose turn it is, the word, the drawing so far (see beginDraw)
    brawl: null, // duel: the arena fight (see brawl.js)
    arty: null, // artillery: the battlefield and whose turn it is (see artillery.js)
    heist: null, // lockpick: everyone's locks in the vault being cracked (see heist.js)
    iceUntil: 0, // special words: everything falls slower until then
    summary: null, // finished: { stats, awards }
    chat: [], // lobby chat: { id, by, name, color, text, at }, oldest first
    mode: 'ffa', // or 'teams', 'royale', 'draw', 'brawl' (duel), 'artillery', 'castle', 'heist' (lockpick)
    hostToken: token(),
    hostSocketId: null,
    players: new Map(),
    records: {}, // playerId -> { board, rank, entryId } for hall-of-fame entries from the last game
    teams: null, // team battle: [{ hp, max }, { hp, max }]
    winner: null, // team battle: 0, 1, or -1 for a draw
    ko: false,
    effects: [{}, {}], // team battle: per team, power-up name -> active until (ms)
    nextPowerAt: 0,
    state: 'lobby',
    round: -1,
    phaseEndsAt: 0,
    words: new Map(),
    stream: newStream(),
    recentKills: new Map(),
    nextWordId: 1,
    timer: null,
    ticker: null,
    lastActive: Date.now(),
  };
  room.rounds = roundsFor(room);
  rooms.set(room.code, room);
  return room;
}

// The rounds a game will play, paced for its difficulty. The boss finale ends a full game in free for all
// and solo; a team battle is its own fight. A battle royale's "rounds" are its stages, played without a
// break (duration: until the next stage, 0 for the last).
function roundsFor(room) {
  const o = room.options;
  const lv = LEVELS[o.level] || LEVELS.normal;
  let list = ROUNDS;
  // Draw battle: a round is everyone drawing once.
  if (room.mode === 'draw') {
    return Array.from({ length: DRAW_ROUNDS[o.length] || DRAW_ROUNDS.full }, (_, i) => ({
      key: 'draw', name: `ROUND ${i + 1}`, title: 'Draw Battle', monster: 'slime', duration: 0, multiplier: 1, time: DRAW_TIME[o.level] || DRAW_TIME.normal,
    }));
  }
  // Artillery (and Castle: artillery after building): one battle, turn after turn, until a team is wiped out
  // or the turns run out. A team battle's turns are the whole team at once.
  if (isArty(room)) {
    const team = !artyFfaOn(room);
    const castle = room.mode === 'castle';
    return [{ key: 'artillery', name: castle ? 'CASTLE' : 'ARTILLERY', title: castle ? 'Castle' : 'Artillery', monster: 'bat', multiplier: 1, duration: 0,
      level: o.level, castle, turns: ARTY_RULES.suddenTurn({ length: o.length, flood: o.flood, together: team }),
      time: (ARTY_RULES.LEVELS[o.level] || ARTY_RULES.LEVELS.normal).turnMs + (team ? ARTY_RULES.TOGETHER.ms : 0) }];
  }
  // Lockpick: a vault a round, each harder and worth more than the last.
  if (room.mode === 'heist') {
    return LOCK_RULES.vaultsFor(o.length).map((v) => ({ key: 'heist', name: v.name, title: v.title, monster: 'slime', multiplier: v.multiplier,
      duration: v.duration, tier: v.tier, level: o.level }));
  }
  // Duel: one timed fight in the arena (4 minutes, or 2 for one round).
  if (room.mode === 'brawl') {
    return [{ key: 'brawl', name: 'DUEL', title: 'Duel Arena', monster: 'skull', multiplier: 1, level: o.level,
      duration: BRAWL_RULES.LENGTH_MS[o.length] || BRAWL_RULES.LENGTH_MS.full }];
  }
  if (room.mode === 'royale') {
    list = ROUNDS.map((r, i) => ({ ...r, ...ROYALE_STAGES[i], duration: (ROYALE_STAGES[i + 1]?.at ?? ROYALE_STAGES[i].at) - ROYALE_STAGES[i].at }));
  } else if (o.length === 'one') list = [ROUNDS[lv.round]];
  else if (o.boss && room.mode !== 'teams') list = ROUNDS.concat(BOSS_ROUND);
  return list.map((r) => ({
    ...r,
    pace: lv.fall, // falling words and flying attacks take this much longer
    spawnEvery: r.spawnEvery.map((ms) => Math.round(ms * lv.spawn)),
    maxActive: r.maxActive + lv.active,
    flight: r.flight && Math.round(r.flight * lv.fall),
  }));
}

const channel = (room) => `room:${room.code}`;

function publicPlayer(p) {
  return { id: p.id, name: p.name, cls: p.cls, color: p.color, skin: p.skin, hair: p.hair, trim: p.trim, pet: p.pet, team: p.team,
    score: p.score, kills: p.kills, roundScores: p.roundScores, connected: p.connected, flagged: p.flagged, streak: p.streak,
    hp: p.hp, out: p.out, place: p.place, late: p.late, deaths: p.deaths, slain: p.slain };
}

const royaleOf = (room) => {
  const R = room.royale;
  return R && { start: R.start, nextAt: R.nextAt, ramp: R.ramp, total: R.total, left: R.left, hp: ROYALE_HP, damage: room.rounds.map((r) => r.damage) };
};

// The host's draw battle categories, for the screens: their keys and names, and what to call one entry
// ("CHARACTER" when they're all characters, "WORD" for a mix).
function drawCatsOf(o) {
  const cats = DRAW_CATEGORIES.filter((c) => o.drawCats.includes(c.key));
  const nouns = new Set(cats.map((c) => c.noun));
  return { drawCats: cats.map((c) => c.key), drawCatNames: cats.map((c) => c.name), drawNoun: nouns.size === 1 ? [...nouns][0] : 'WORD' };
}

function publicOptions(room) {
  const o = room.options;
  return { ...Object.fromEntries(OPTION_KEYS.map((k) => [k, o[k]])), onlyMine: o.onlyMine, wordCount: o.words.length,
    length: o.length, level: o.level, flood: o.flood, artyMap: o.artyMap, ...drawCatsOf(o) };
}

// Everything about the room's phase that clients redraw from; the snapshot adds what a newcomer needs.
function stateOf(room) {
  return {
    state: room.state, round: room.round, phaseEndsAt: room.phaseEndsAt,
    rounds: room.rounds.map(({ key, name, title, monster, duration, multiplier, at, damage, time, turns, tier }) => ({ key, name, title, monster, duration, multiplier, at, damage, time, turns, tier })),
    players: [...room.players.values()].map(publicPlayer), records: room.records,
    mode: room.mode, teams: room.teams, winner: room.winner, ko: room.ko, effects: room.effects,
    options: publicOptions(room), boss: room.boss, iceUntil: room.iceUntil, summary: room.summary, daily: room.daily,
    royale: royaleOf(room), draw: drawOf(room), brawl: brawlOf(room), arty: room.arty ? ARTY.stateOf(room.arty) : null,
    heist: room.heist ? HEIST.stateOf(room.heist) : null,
  };
}

// For the big screen, or (battle royale) the words on this player's own field. Draw battle: the drawing so
// far and the guesses, plus what only this player may know (the drawer's word, or the word they guessed).
function snapshot(room, player = null) {
  const f = player && room.mode === 'royale' ? player.field : room;
  const words = f ? [...f.words.values()] : [];
  const snap = { ...stateOf(room), code: room.code, solo: room.solo, words, chat: room.chat, iceUntil: f ? f.iceUntil : 0 };
  const D = room.draw;
  if (D) Object.assign(snap, { strokes: D.strokes, feed: D.feed, secret: player ? drawSecret(room, player) : null });
  if (room.brawl) snap.brawlShots = BRAWL.liveShots(room.brawl);
  if (room.arty) snap.craters = room.arty.craters;
  // Lockpick: your own lock, or (the big screen) everyone's.
  if (room.heist) {
    const mine = player && room.heist.heroes.get(player.id);
    Object.assign(snap, { locks: player ? (mine ? [[player.id, mine.S]] : []) : [...room.heist.heroes].map(([id, h]) => [id, h.S]), lockBoard: HEIST.board(room.heist) });
  }
  return snap;
}

function broadcastPlayers(room) {
  io.to(channel(room)).emit('room:players', [...room.players.values()].map(publicPlayer));
}

function broadcastState(room) {
  io.to(channel(room)).emit('room:state', stateOf(room));
}

// ---- Teams -----------------------------------------------------------------
function teamCounts(room, connectedOnly = false) {
  const counts = [0, 0];
  for (const p of room.players.values()) if (!connectedOnly || p.connected) counts[p.team] += 1;
  return counts;
}

const smallerTeam = (room) => {
  const [a, b] = teamCounts(room);
  return a === b ? Math.floor(Math.random() * 2) : a < b ? 0 : 1;
};

// shuffle deals everyone out again at random; otherwise this only steps in when one side is empty.
function balanceTeams(room, shuffle) {
  const list = [...room.players.values()];
  const [a, b] = teamCounts(room);
  if (!shuffle && ((a && b) || list.length < 2)) return;
  if (shuffle) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
  }
  const first = Math.floor(Math.random() * 2);
  list.forEach((p, i) => { p.team = (i + first) % 2; });
}

// A team at 0 HP loses on the spot.
function knockOut(room, winner) {
  clearTimeout(room.timer);
  clearInterval(room.ticker);
  room.ticker = null;
  room.ko = true;
  room.winner = winner;
  room.timer = setTimeout(() => {
    room.words.clear();
    io.to(channel(room)).emit('word:clear');
    finishGame(room);
  }, KO_DELAY_MS);
}

function closeRoom(room) {
  stopTimers(room);
  io.to(channel(room)).emit('room:closed');
  io.socketsLeave(channel(room));
  rooms.delete(room.code);
}

function stopTimers(room) {
  clearTimeout(room.timer);
  clearInterval(room.ticker);
  room.timer = null;
  room.ticker = null;
}

function setPhase(room, state, ms, next) {
  clearTimeout(room.timer);
  room.state = state;
  room.phaseEndsAt = ms ? Date.now() + ms : 0;
  broadcastState(room);
  if (next) room.timer = setTimeout(next, ms);
}

function resetPlayers(room) {
  for (const p of room.players.values()) {
    p.score = 0;
    p.kills = 0;
    p.roundScores = room.rounds.map(() => 0);
    p.streak = 0;
    p.stats = newStats();
    Object.assign(p, newKit(), newRoyale(), { deaths: undefined, slain: undefined });
    sendCharge(room, p);
  }
}

function startGame(room) {
  stopTimers(room);
  room.records = {};
  room.summary = null;
  room.rounds = roundsFor(room);
  resetPlayers(room);
  room.winner = null;
  room.ko = false;
  room.teams = null;
  room.royale = null;
  room.draw = null;
  room.brawl = null;
  room.arty = null;
  room.heist = null;
  if (isArty(room) && !artyFfaOn(room)) balanceTeams(room, false);
  // Duel: the arena is picked now, so the countdown can show it.
  room.brawlLayout = room.mode === 'brawl' ? Math.floor(Math.random() * BRAWL_RULES.LAYOUTS.length) : null;
  if (room.mode === 'teams') {
    balanceTeams(room, false);
    // A one-round battle starts with that round's share of the damage a full game deals, so it can
    // still end in a knockout.
    const weight = (list) => list.reduce((sum, r) => sum + r.duration * r.multiplier, 0);
    const share = weight(room.rounds) / weight(ROUNDS);
    const max = Math.max(500, Math.round((TEAM_HP * share * crowdFactor(Math.max(1, ...teamCounts(room)))) / 100) * 100);
    room.teams = [{ hp: max, max }, { hp: max, max }];
  }
  room.round = -1;
  room.words.clear();
  nextRound(room);
}

function nextRound(room) {
  room.round += 1;
  setPhase(room, 'countdown', COUNTDOWN_MS, () => beginPlaying(room));
}

function beginPlaying(room) {
  const cfg = room.rounds[room.round];
  room.words.clear();
  room.recentKills.clear();
  room.iceUntil = 0;
  room.escaped = []; // base points of words that got away this round (Raise Dead brings them back)
  room.hits = [[], []]; // team battle: damage each team took this round, latest last
  room.stream = newStream(Date.now() + 200);
  // A draw battle has no falling words (and its rounds have no word pool of their own).
  room.stream.pool = WORDLESS.includes(room.mode) ? [] : poolFor(room, cfg);
  if (room.daily) {
    // Same words, places and timings for everyone today: a fixed word order and a fresh seed each round.
    const seed = hashStr(`${room.daily}:${room.round}`);
    const shuffle = seeded(seed);
    room.stream.order = room.stream.pool.slice();
    for (let i = room.stream.order.length - 1; i > 0; i--) {
      const j = Math.floor(shuffle() * (i + 1));
      [room.stream.order[i], room.stream.order[j]] = [room.stream.order[j], room.stream.order[i]];
    }
    room.rng = seeded(seed ^ 0x9e3779b9);
  }
  room.boss = null;
  if (cfg.key === 'boss') {
    const heroes = Math.max(1, [...room.players.values()].filter((p) => p.connected).length);
    const max = Math.round((BOSS_HP * crowdFactor(heroes) ** 1.5) / 100) * 100;
    room.boss = { hp: max, max, down: false };
  }
  if (room.mode === 'teams') startDuel(room, Date.now());
  if (room.mode === 'royale') beginRoyale(room, Date.now());
  else if (room.mode === 'draw') beginDraw(room, Date.now());
  else if (room.mode === 'brawl') beginBrawl(room, Date.now(), cfg);
  else if (isArty(room)) beginArty(room, Date.now());
  else if (room.mode === 'heist') beginHeist(room, Date.now(), cfg);
  else setPhase(room, 'playing', cfg.duration, () => endRound(room));
  clearInterval(room.ticker);
  // A duel steps every BRAWL_RULES.TICK_MS; checking twice as often keeps its snapshots evenly spaced.
  room.ticker = setInterval(() => tick(room), room.mode === 'brawl' ? BRAWL_RULES.TICK_MS / 2 : isArty(room) ? ARTY_TICK_MS : 100);
}

function endRound(room) {
  clearInterval(room.ticker);
  room.ticker = null;
  if (room.brawl) {
    syncBrawl(room);
    room.brawl = null;
  }
  if (room.heist) endHeist(room);
  room.words.clear();
  io.to(channel(room)).emit('word:clear');
  if (room.round >= room.rounds.length - 1) {
    if (room.teams) {
      const [a, b] = room.teams.map((t) => t.hp);
      room.winner = a === b ? -1 : a > b ? 0 : 1;
    }
    finishGame(room);
  } else {
    setPhase(room, 'intermission', room.solo ? SOLO_INTERMISSION_MS : INTERMISSION_MS, () => nextRound(room));
  }
}

function finishGame(room) {
  room.summary = summarize(room);
  recordScores(room);
  setPhase(room, 'finished', 0, null);
}

// Each hero's typing stats, plus (when the host has them on) the awards: one hero per award.
function summarize(room) {
  const list = [...room.players.values()];
  const stats = {};
  for (const p of list) {
    const s = p.stats;
    stats[p.id] = {
      wpm: s.typeMs > 0 && s.gapChars >= 5 ? Math.round(s.gapChars / 5 / (s.typeMs / 60000)) : 0,
      acc: s.chars ? Math.round((100 * s.chars) / (s.chars + s.typos)) : 0,
      best: s.bestStreak,
      words: s.words,
    };
  }
  const awards = [];
  const give = (key, title, desc, value, show, min = 1, minWords = 1) => {
    let best = null;
    for (const p of list) {
      const v = value(p);
      if (stats[p.id].words < minWords || v < min) continue;
      if (!best || v > best.v || (v === best.v && p.score > best.p.score)) best = { p, v };
    }
    if (best) awards.push({ key, title, desc, id: best.p.id, value: show(best.v) });
  };
  // Draw battle: no typing to measure. `words` is how many drawings the hero guessed.
  if (room.mode === 'draw') {
    for (const p of list) stats[p.id] = { wpm: 0, acc: 0, best: 0, words: p.kills };
    if (room.options.awards) {
      const plural = (v, one) => `${v} ${one}${v === 1 ? '' : 's'}`;
      give('artist', 'MASTER ARTIST', 'Most points for drawing', (p) => p.stats.drawPts, (v) => `${v} pts`, 1, 0);
      give('eye', 'EAGLE EYE', 'Most drawings guessed', (p) => p.kills, (v) => plural(v, 'word'));
      give('first', 'FIRST!', 'Guessed first most often', (p) => p.stats.firsts, (v) => plural(v, 'time'));
      give('quick', 'QUICK EYE', 'Fastest correct guess', (p) => (p.stats.quickest ? 1e6 - p.stats.quickest : 0),
        (v) => `${((1e6 - v) / 1000).toFixed(1)} seconds`);
    }
    return { stats, awards };
  }
  // Artillery: KOs, damage, the biggest hit and the longest one.
  if (isArty(room)) {
    for (const p of list) stats[p.id] = { wpm: 0, acc: 0, best: 0, words: p.kills, kos: p.kills, deaths: p.deaths || 0, dmg: p.stats.dealt || 0, hit: p.stats.bestHit || 0, far: p.stats.far || 0 };
    if (room.options.awards) {
      give('kos', 'KO KING', 'Most heroes knocked out', (p) => p.kills, (v) => `${v} KO${v === 1 ? '' : 's'}`, 1, 0);
      give('hitter', 'HEAVY HITTER', 'Most damage dealt', (p) => p.stats.dealt || 0, (v) => `${v} damage`, 1, 0);
      give('bullseye', 'BULLSEYE', 'Biggest single hit', (p) => p.stats.bestHit || 0, (v) => `${v} damage`, 1, 0);
      give('far', 'LONG SHOT', 'Hit an enemy from the farthest away', (p) => p.stats.far || 0, (v) => `${Math.round(v / 10)} m`, 1, 0);
      give('ghost', 'POLTERGEIST', 'Most damage dealt as a ghost', (p) => p.stats.haunted || 0, (v) => `${v} damage`, 1, 0);
      // Free for all: whoever outlasted everyone.
      const G = room.arty;
      const last = G && G.ffa && typeof G.winner === 'string' ? list.find((p) => p.id === G.winner) : null;
      if (last) awards.unshift({ key: 'survivor', title: 'LAST ONE STANDING', desc: 'Outlasted every other hero', id: last.id, value: `+${ARTY_RULES.FFA_WIN_POINTS}` });
    }
    return { stats, awards };
  }
  // Duel: no typing either. `words` is KOs; the rest is fighting.
  if (room.mode === 'brawl') {
    for (const p of list) stats[p.id] = { wpm: 0, acc: 0, best: p.stats.bestStreak, words: p.kills, kos: p.kills, deaths: p.deaths || 0, slain: p.slain || 0, dmg: p.stats.dealt || 0 };
    if (room.options.awards) {
      const fought = list.filter((p) => p.stats.dealt > 0);
      give('kos', 'KO KING', 'Most heroes knocked out', (p) => p.kills, (v) => `${v} KO${v === 1 ? '' : 's'}`, 1, 0);
      give('hunter', 'MONSTER HUNTER', 'Most monsters slain', (p) => p.slain || 0, (v) => `${v} slain`, 1, 0);
      give('hitter', 'HEAVY HITTER', 'Most damage dealt', (p) => p.stats.dealt || 0, (v) => `${v} damage`, 1, 0);
      give('rampage', 'RAMPAGE', 'Most KOs in a row', (p) => p.stats.bestStreak, (v) => `${v} in a row`, 3, 0);
      // Fewest KOs taken, among heroes who fought (ties: the higher score).
      if (fought.length >= 2) {
        const best = fought.slice().sort((a, b) => (a.deaths || 0) - (b.deaths || 0) || b.score - a.score)[0];
        awards.push({ key: 'tough', title: 'UNTOUCHABLE', desc: 'Knocked out the fewest times', id: best.id, value: `${best.deaths || 0} time${best.deaths === 1 ? '' : 's'}` });
      }
      const slayer = list.find((p) => p.stats.bossKill);
      if (slayer) awards.push({ key: 'dragon', title: 'DRAGON SLAYER', desc: 'Landed the final blow', id: slayer.id, value: 'K.O.!' });
    }
    return { stats, awards };
  }
  // Lockpick: no typing either. `words` is locks opened, `acc` how many taps found a bar.
  if (room.mode === 'heist') {
    for (const p of list) {
      const s = p.stats;
      const taps = (s.lockHits || 0) + (s.lockMisses || 0);
      stats[p.id] = { wpm: 0, acc: taps ? Math.round((100 * s.lockHits) / taps) : 0, best: s.bestStreak, words: p.kills, perfects: s.perfects || 0, sent: s.sent || 0, taps };
    }
    if (room.options.awards) {
      const of = (v, one, many = `${one}s`) => `${v} ${v === 1 ? one : many}`;
      give('locks', 'MASTER THIEF', 'Most locks opened', (p) => p.kills, (v) => of(v, 'lock'), 1, 0);
      give('eye', 'PERFECTIONIST', 'Most perfect picks', (p) => stats[p.id].perfects, (v) => `${v} perfect`, 1, 0);
      give('hands', 'STEADY HANDS', 'Fewest slips', (p) => (stats[p.id].taps >= 15 ? stats[p.id].acc : 0), (v) => `${v}% on the bar`, 1, 0);
      give('combo', 'SMOOTH OPERATOR', 'Longest run without a slip', (p) => p.stats.bestStreak, (v) => `${v} in a row`, 5, 0);
      give('sabotage', 'SABOTEUR', 'Most sabotages thrown', (p) => stats[p.id].sent, (v) => of(v, 'hit'), 1, 0);
      give('first', 'FIRST THROUGH THE DOOR', 'First to open a lock', (p) => p.stats.firsts, (v) => of(v, 'time'), 1, 0);
    }
    return { stats, awards };
  }
  if (room.options.awards && !room.solo) {
    give('speed', 'SPEED DEMON', 'Fastest typing', (p) => stats[p.id].wpm, (v) => `${v} WPM`, 1, 3);
    give('sharp', 'SHARPSHOOTER', 'Fewest typos', (p) => stats[p.id].acc, (v) => `${v}% accuracy`, 1, 5);
    if (room.options.streaks) give('streak', 'STREAK MASTER', 'Longest streak', (p) => p.stats.bestStreak, (v) => `${v} in a row`, 3);
    give('clutch', 'CLUTCH SAVER', 'Saved words at the last second', (p) => p.stats.clutch, (v) => `${v} close call${v === 1 ? '' : 's'}`);
    give('slayer', room.mode === 'teams' ? 'WORDSMITH' : 'MONSTER SLAYER', room.mode === 'teams' ? 'Most words typed' : 'Most monsters slain',
      (p) => p.kills, (v) => `${v} word${v === 1 ? '' : 's'}`);
    if (room.options.specials && room.mode !== 'teams') {
      give('treasure', 'TREASURE HUNTER', 'Most special words', (p) => p.stats.specials, (v) => `${v} special${v === 1 ? '' : 's'}`);
    }
    const slayer = list.find((p) => p.stats.bossKill);
    if (slayer) awards.push({ key: 'dragon', title: 'DRAGON SLAYER', desc: 'Landed the final blow', id: slayer.id, value: 'K.O.!' });
  }
  return { stats, awards };
}

function recordScores(room) {
  // Team damage, battle royale scores (each hero on their own field) and draw battle points aren't
  // comparable with free for all.
  if (room.mode !== 'ffa') return;
  // A daily run counts only on the day it was for.
  if (room.daily && room.daily !== dayKey()) return;
  const board = room.daily ? 'daily' : room.solo ? 'solo' : 'battle';
  const ranked = [...room.players.values()]
    .sort((a, b) => b.score - a.score || b.kills - a.kills || a.name.localeCompare(b.name));
  room.records = {};
  ranked.forEach((p, i) => {
    if (p.bot || p.flagged || p.score <= 0) return;
    const entry = { id: shortId(), name: p.name, cls: p.cls, color: p.color, skin: p.skin, hair: p.hair, trim: p.trim,
      pet: p.pet, score: p.score, kills: p.kills, at: Date.now() };
    if (!room.solo) Object.assign(entry, { place: i + 1, of: ranked.length });
    const rank = addToHall(board, entry);
    if (rank) room.records[p.id] = { board, rank, entryId: entry.id };
  });
  saveHall();
}

function backToLobby(room) {
  stopTimers(room);
  room.records = {};
  room.summary = null;
  room.boss = null;
  room.teams = null;
  room.royale = null;
  room.draw = null;
  room.brawl = null;
  room.arty = null;
  room.heist = null;
  room.winner = null;
  room.ko = false;
  room.effects = [{}, {}];
  room.round = -1;
  room.words.clear();
  room.rounds = roundsFor(room);
  resetPlayers(room);
  io.to(channel(room)).emit('word:clear');
  setPhase(room, 'lobby', 0, null);
}

function tick(room) {
  const now = Date.now();
  for (const [id, k] of room.recentKills) if (now - k.at > 5000) room.recentKills.delete(id);
  if (room.mode === 'teams') {
    duelTick(room, now);
    return;
  }
  if (room.mode === 'royale') {
    royaleTick(room, now);
    return;
  }
  if (room.mode === 'draw') {
    drawTick(room, now);
    return;
  }
  if (room.mode === 'brawl') {
    brawlTick(room, now);
    return;
  }
  if (isArty(room)) {
    artyTick(room, now);
    return;
  }
  if (room.mode === 'heist') {
    heistTick(room, now);
    return;
  }
  const cfg = room.rounds[room.round];

  for (const w of room.words.values()) {
    if (now >= w.spawn + w.dur) {
      room.words.delete(w.id);
      room.escaped.push(w.points);
      io.to(channel(room)).emit('word:escape', { id: w.id });
    }
  }
  if (room.iceUntil && now >= room.iceUntil) {
    room.iceUntil = 0;
    retimeFalling(room, (w) => w.iced, 1 / ICE_FACTOR, now, false);
  }

  if (now >= room.phaseEndsAt - STOP_SPAWN_BEFORE_END_MS) return;

  // More heroes on the field means words disappear faster, so spawn faster too.
  const heroes = Math.max(1, [...room.players.values()].filter((p) => p.connected).length);
  const crowd = crowdFactor(heroes);
  const maxActive = Math.min(12, cfg.maxActive + Math.floor((heroes - 1) / 3));
  const stream = room.stream;
  const fieldEmpty = room.words.size === 0 && now - stream.lastSpawnAt > 500;

  if (now >= stream.nextSpawnAt || fieldEmpty) {
    if (room.words.size < maxActive) {
      spawnWord(room, cfg, now);
      stream.nextSpawnAt = now + roll(room, cfg.spawnEvery[0], cfg.spawnEvery[1]) / crowd;
    } else {
      stream.nextSpawnAt = now + 300;
    }
  }
}

// A round's words: the built-in list for its difficulty plus the host's own words that fit it (twice, so
// they come up often). "Only my words" drops the built-ins when there are enough of the host's.
const FITS = { easy: (n) => n <= 5, medium: (n) => n >= 6 && n <= 8, hard: (n) => n >= 8 };
function poolFor(room, cfg) {
  const key = cfg.pool || cfg.key;
  const mine = room.options.words.filter((w) => FITS[key](w.length));
  if (room.options.onlyMine && mine.length >= MY_WORDS_MIN) return mine;
  return mine.length ? WORDS[key].concat(mine, mine) : WORDS[key];
}

function pickWord(room, cfg, f = room) {
  const pool = f.stream.pool || poolFor(room, cfg);
  const { used, order } = f.stream;
  const active = [...f.words.values()].map((w) => w.text);
  // Never let one active word be a prefix of another - typing would auto-hit the shorter one.
  const ok = (t) => !used.has(t) && !active.some((a) => a.startsWith(t) || t.startsWith(a));
  // A daily quest takes the next word in its fixed order; otherwise any word that fits.
  const take = (list) => {
    if (order) return list.find(ok);
    const choices = list.filter(ok);
    return choices[Math.floor(Math.random() * choices.length)];
  };
  let text = take(order || pool);
  if (!text) {
    used.clear();
    text = take(order || pool);
  }
  if (!text) return null;
  used.add(text);
  return text;
}

function pickX(room, now, f = room) {
  // Keep new words away from words that are still near the top of the field.
  const near = [...f.words.values()]
    .filter((w) => (now - w.spawn) / w.dur < 0.4)
    .map((w) => w.x);
  let best = 0.5;
  let bestScore = -1;
  for (let i = 0; i < 10; i++) {
    const x = roll(room, 0.12, 0.88);
    const score = near.length ? Math.min(...near.map((n) => Math.abs(n - x))) : room.rng();
    if (score > bestScore) {
      best = x;
      bestScore = score;
    }
  }
  return Math.round(best * 1000) / 1000;
}

// f: the field it falls on (the room's shared one, or a battle royale hero's own).
function spawnWord(room, cfg, now, f = room) {
  const text = pickWord(room, cfg, f);
  if (!text) return;
  const iced = f.iceUntil > now;
  const word = {
    id: room.nextWordId++,
    text,
    x: pickX(room, now, f),
    spawn: now + SPAWN_LEAD_MS,
    at: now + SPAWN_LEAD_MS, // when it appeared; `spawn` moves when ice retimes it
    dur: Math.round((roll(room, cfg.fall[0], cfg.fall[1]) + Math.max(0, text.length - 5) * 220) * (cfg.pace || 1) * (iced ? ICE_FACTOR : 1)),
    points: text.length * 10 * cfg.multiplier,
  };
  if (iced) word.iced = true;
  const specialRoll = room.rng();
  const kindRoll = room.rng();
  if (room.options.specials && specialRoll < SPECIAL_CHANCE && ![...f.words.values()].some((w) => w.special)) {
    word.special = SPECIALS[Math.floor(kindRoll * SPECIALS.length)];
  }
  f.words.set(word.id, word);
  f.stream.lastSpawnAt = now;
  fieldOut(room, f).emit('word:spawn', word);
}

// Stretch or squeeze the falling words that match, keeping them where they are on screen.
function retimeFalling(room, match, factor, now, iced, f = room) {
  const changed = [];
  for (const w of f.words.values()) {
    if (!match(w)) continue;
    const p = clamp01((now - w.spawn) / w.dur);
    w.dur = Math.round(w.dur * factor);
    w.spawn = Math.round(now - p * w.dur);
    w.iced = iced;
    changed.push({ id: w.id, spawn: w.spawn, dur: w.dur });
  }
  if (changed.length) fieldOut(room, f).emit('word:retime', changed);
}

// Ice: every word on the field (and every new one) falls slower for a while.
function freeze(room, now, f = room) {
  if (f.iceUntil <= now) retimeFalling(room, (w) => !w.iced, ICE_FACTOR, now, true, f);
  f.iceUntil = now + ICE_MS;
  fieldOut(room, f).emit('fx:ice', { until: f.iceUntil });
}

// Bomb: blasts every other word on the field; the hero who typed it gets a share of their points.
function blast(room, player, now, f = room) {
  let total = 0;
  for (const w of [...f.words.values()]) {
    if (now < w.spawn) continue; // not on screen yet
    const points = Math.round(w.points * BOMB_SHARE);
    f.words.delete(w.id);
    room.recentKills.set(w.id, { by: player.id, at: now });
    total += points;
    player.score += points;
    player.kills += 1;
    player.roundScores[room.round] += points;
    fieldOut(room, f).emit('word:kill', {
      id: w.id, by: player.id, points, score: player.score, kills: player.kills,
      roundScore: player.roundScores[room.round], bomb: true,
    });
  }
  return total;
}

// What a typed word is worth on top of its own points: `factor` (the hero's streak, which this word
// extends, their class perk and a gold word's bonus) multiplies them; `extra` (a skill boost) adds a share
// of the base points on top, so a boost isn't multiplied by a streak. Also moves the hero's perk and skill
// bookkeeping on by one word.
function boost(room, player, w) {
  const o = room.options;
  let factor = 1;
  let mult = 1;
  if (o.streaks) {
    player.streak += 1;
    const step = STREAK_STEPS.find(([n]) => player.streak >= n);
    mult = step ? step[1] : 1;
    if (room.mode === 'teams') mult = Math.min(TEAM_STREAK_MAX, mult);
    factor *= mult;
  }
  const perkDef = o.perks && PERKS[player.cls];
  const perk = Boolean(perkDef && perkDef.test(w, player, room));
  if (perk) factor *= 1 + (typeof perkDef.bonus === 'function' ? perkDef.bonus(room) : perkDef.bonus);
  if (w.special === 'gold') factor *= GOLD_FACTOR;
  let extra = 0;
  if (player.empower) {
    extra = player.empower.extra;
    player.empower.left -= 1;
    if (player.empower.left <= 0) player.empower = null;
  }
  player.typed += 1;
  player.lastLen = w.text.length;
  player.typoSince = false;
  const base = w.points ?? w.dmg ?? 0;
  if (base) player.recent = player.recent.concat(base).slice(-3);
  if (o.skills && player.charge < SKILL_WORDS) player.charge += 1;
  sendCharge(room, player);
  return { factor, mult, perk, extra, streak: o.streaks ? player.streak : 0 };
}

// ---- Skills ----------------------------------------------------------------
// Only the hero's own phone needs to know how charged their skill is.
function sendCharge(room, player) {
  if (!player.socketId) return;
  io.to(player.socketId).emit('skill:charge', {
    on: room.options.skills && !WORDLESS.includes(room.mode), charge: player.charge, max: SKILL_WORDS, boost: player.empower ? player.empower.left : 0,
  });
}

function addScore(room, player, points) {
  player.score += points;
  player.roundScores[room.round] += points;
}

// Order words (or attacks in the air) for a strike: closest to the ground, newest, most valuable or random.
function pickTargets(list, pick, progress, value) {
  if (pick === 'low') return list.sort((a, b) => progress(b) - progress(a));
  if (pick === 'high') return list.sort((a, b) => progress(a) - progress(b));
  if (pick === 'rich') return list.sort((a, b) => value(b) - value(a));
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// What a strike will hit, worked out before anything happens so every screen can play the effect from
// the hero to each target. Free for all and solo: words on screen; hits that would find nothing (a
// nearly empty field) are `missed` and carry over as a boost on the hero's next words, so a strike is
// worth the same however busy the field is. Team battle: attacks flying at the hero's team, then, if
// there are fewer, the team's own attack words to fire (up to SKILL_LAUNCHES).
function planStrike(room, player, pick, count, now) {
  if (room.mode === 'teams') {
    const incoming = [...room.words.values()].filter((w) => w.kind === 'missile' && w.team !== player.team);
    const words = pickTargets(incoming, pick, (x) => (now - x.launch) / x.dur, (x) => x.dmg).slice(0, count);
    const launches = Math.min(SKILL_LAUNCHES, Math.max(0, count - words.length));
    const slots = [...room.words.values()].filter((w) => w.kind === 'attack' && w.team === player.team)
      .sort((a, b) => a.id - b.id).slice(0, launches);
    return { words, slots, missed: 0 };
  }
  const list = [...fieldOf(room, player).words.values()].filter((w) => now >= w.spawn);
  const words = pickTargets(list, pick, (x) => (now - x.spawn) / x.dur, (x) => x.points).slice(0, count);
  return { words, slots: [], missed: count - words.length };
}

// Lands a planned strike for (a share of) each target's points. Returns the points scored.
function applyStrike(room, player, plan, share, now) {
  let total = 0;
  if (plan.missed > 0) {
    const had = player.empower;
    player.empower = { left: (had ? had.left : 0) + plan.missed, extra: Math.max(share, had ? had.extra : 0) };
  }
  const f = fieldOf(room, player);
  for (const w of plan.words) {
    const points = Math.round((w.kind ? w.dmg : w.points * (w.special === 'gold' ? GOLD_FACTOR : 1)) * share);
    f.words.delete(w.id);
    room.recentKills.set(w.id, { by: player.id, at: now });
    addScore(room, player, points);
    player.kills += 1;
    total += points;
    const common = { id: w.id, by: player.id, score: player.score, kills: player.kills, roundScore: player.roundScores[room.round], skill: true };
    if (w.kind) io.to(channel(room)).emit('duel:block', { ...common, gained: points });
    else fieldOut(room, f).emit('word:kill', { ...common, points });
  }
  const cfg = room.rounds[room.round];
  for (const slot of plan.slots) {
    room.words.delete(slot.id);
    const m = {
      id: room.nextWordId++, kind: 'missile', team: slot.team, by: player.id, text: slot.text, at: now,
      launch: now, dur: flightMs(room, slot.team, now), dmg: Math.round(slot.points * share),
    };
    room.words.set(m.id, m);
    io.to(channel(room)).emit('duel:launch', { slot: slot.id, missile: m, skill: true });
    addSlot(room, slot.team, cfg);
  }
  return total;
}

function useSkill(room, player, now) {
  const s = SKILLS[player.cls] || SKILLS.knight;
  const teams = room.mode === 'teams';
  const royale = room.mode === 'royale';
  let plan = { words: [], slots: [], missed: 0 };
  let back = [];
  let heal = 0;
  if (s.kind === 'strike') plan = planStrike(room, player, s.pick, s.count, now);
  if (s.kind === 'raise') {
    // Words that got away this round come back as points; in a team battle, the last hits your team took
    // are healed, and in a battle royale your own last hits. If there aren't enough, the rest strike like
    // a Rogue's Backstab.
    const pool = teams ? room.hits[player.team] : royale ? player.field.hits : room.escaped;
    back = pool.splice(Math.max(0, pool.length - s.count));
    if (back.length < s.count) plan = planStrike(room, player, 'low', s.count - back.length, now);
  }
  // Everyone hears about it first, so the effect plays from this hero to these targets as the hits land.
  skillOut(room, player).emit('skill:cast', {
    id: player.id, skill: player.cls, name: s.name, kind: s.kind,
    targets: plan.words.map((w) => w.id), launches: plan.slots.map((w) => w.id), souls: back.length,
    boost: s.kind === 'empower' ? s.count : plan.missed,
  });
  let total = 0;
  if (s.kind === 'empower') {
    player.empower = { left: s.count, extra: s.mult - 1 };
  } else if (s.kind === 'strike') {
    total = applyStrike(room, player, plan, s.share, now);
  } else if (s.kind === 'raise') {
    total = back.reduce((a, b) => a + b, 0);
    if (teams) {
      const t = room.teams[player.team];
      t.hp = Math.min(t.max, t.hp + total);
    } else if (royale) {
      const before = player.hp;
      player.hp = Math.min(ROYALE_HP, player.hp + total);
      heal = player.hp - before;
      total = 0;
    } else {
      addScore(room, player, total);
    }
    total += applyStrike(room, player, plan, 1, now);
  } else if (s.kind === 'encore') {
    // Your last few words score again; in a team battle they hit the other team directly.
    total = player.recent.reduce((a, b) => a + b, 0);
    addScore(room, player, total);
    if (teams) {
      const t = room.teams[1 - player.team];
      t.hp = Math.max(0, t.hp - total);
    }
  }
  if (!teams) hurtBoss(room, player, total);
  skillOut(room, player).emit('skill:use', {
    id: player.id, cls: player.cls, name: s.name, kind: s.kind, total,
    score: player.score, roundScore: player.roundScores[room.round], kills: player.kills,
    hp: room.teams ? room.teams.map((t) => t.hp) : null,
    heal, myHp: royale ? player.hp : null,
  });
  if (royale) markRoyale(room, player);
  if (teams && s.kind === 'encore' && room.teams[1 - player.team].hp === 0) knockOut(room, player.team);
}

function trackStats(player, w, keys, p) {
  const s = player.stats;
  s.words += 1;
  s.chars += w.text.length;
  s.gapChars += w.text.length - 1;
  s.typeMs += keys.reduce((a, b) => a + Number(b), 0);
  s.bestStreak = Math.max(s.bestStreak, player.streak);
  if (p !== null && p > CLUTCH_PROGRESS) s.clutch += 1;
  if (w.special) s.specials += 1;
}

// Boss round: every point scored is damage. When it falls, everyone who hurt it gets a bonus and the
// round ends after the fall plays out.
function hurtBoss(room, player, dmg) {
  const b = room.boss;
  if (!b || b.down || dmg <= 0) return;
  b.hp = Math.max(0, b.hp - dmg);
  player.stats.bossDmg += dmg;
  if (b.hp > 0) {
    io.to(channel(room)).emit('boss:hit', { hp: b.hp, by: player.id, dmg });
    return;
  }
  b.down = true;
  player.stats.bossKill = true;
  player.score += BOSS_FINISH_BONUS;
  player.roundScores[room.round] += BOSS_FINISH_BONUS;
  for (const p of room.players.values()) {
    if (p.stats.bossDmg <= 0) continue;
    p.score += BOSS_CLEAR_BONUS;
    p.roundScores[room.round] += BOSS_CLEAR_BONUS;
  }
  clearInterval(room.ticker);
  room.ticker = null;
  room.words.clear();
  io.to(channel(room)).emit('boss:down', { by: player.id, finish: BOSS_FINISH_BONUS, clear: BOSS_CLEAR_BONUS });
  broadcastPlayers(room);
  setPhase(room, 'playing', BOSS_DOWN_MS, () => endRound(room));
}

// ---- Battle royale -----------------------------------------------------------
// Every hero gets their own field, fed from the same stage. Words go only to their hero's phone; the
// big screen and every phone get everyone's HP and score as a running standings feed (royale:board).

function beginRoyale(room, now) {
  const heroes = [...room.players.values()].filter((p) => !p.late);
  const cfg = room.rounds[0];
  for (const p of heroes) {
    p.field = newField(p, now);
    p.field.stream.pool = poolFor(room, cfg);
  }
  room.royale = { start: now, nextAt: now + room.rounds[1].at, ramp: 0, total: heroes.length, left: heroes.length };
  room.royaleCfg = cfg;
  room.royaleDirty = new Set();
  room.royaleFlushAt = 0;
  setPhase(room, 'playing', ROYALE_MAX_MS, () => endRoyale(room));
}

// The next stage; in the last one, faster again.
function royaleStep(room, now) {
  const R = room.royale;
  const last = room.rounds.length - 1;
  if (room.round < last) {
    room.round += 1;
    const cfg = room.rounds[room.round];
    for (const p of room.players.values()) {
      if (!p.field) continue;
      p.field.stream.pool = poolFor(room, cfg);
      p.field.stream.used.clear();
    }
    R.nextAt = room.round < last ? R.start + room.rounds[room.round + 1].at : now + ROYALE_RAMP_MS;
  } else {
    R.ramp = Math.min(ROYALE_RAMP_MAX, R.ramp + 1);
    R.nextAt = now + ROYALE_RAMP_MS;
  }
  const cfg = room.rounds[room.round];
  const k = ROYALE_RAMP ** R.ramp;
  room.royaleCfg = { ...cfg, pace: cfg.pace * k, spawnEvery: cfg.spawnEvery.map((ms) => Math.round(ms * k)), maxActive: cfg.maxActive + Math.floor(R.ramp / 2) };
  broadcastState(room);
  io.to(channel(room)).emit('royale:stage', { round: room.round, ramp: R.ramp });
}

const markRoyale = (room, player) => room.royaleDirty && room.royaleDirty.add(player.id);

// Changed HP and scores, a few times a second, to every screen.
function flushRoyale(room, now, force = false) {
  const dirty = room.royaleDirty;
  if (!dirty || !dirty.size || (!force && now < room.royaleFlushAt)) return;
  room.royaleFlushAt = now + ROYALE_BOARD_MS;
  const list = [...dirty].map((id) => room.players.get(id)).filter(Boolean)
    .map((p) => ({ id: p.id, hp: p.hp, score: p.score, kills: p.kills, out: p.out, place: p.place, streak: p.streak }));
  dirty.clear();
  if (list.length) io.to(channel(room)).emit('royale:board', list);
}

function royaleTick(room, now) {
  const R = room.royale;
  if (!R) return;
  if (now >= R.nextAt) royaleStep(room, now);
  const cfg = room.royaleCfg;
  const down = [];
  for (const p of room.players.values()) {
    const f = p.field;
    if (!f || p.out) continue;
    // Words that reach the hero hurt them.
    for (const w of [...f.words.values()]) {
      if (now < w.spawn + w.dur) continue;
      f.words.delete(w.id);
      p.hp = Math.max(0, p.hp - cfg.damage);
      f.hits.push(cfg.damage);
      fieldOut(room, f).emit('word:escape', { id: w.id, dmg: cfg.damage, hp: p.hp });
      markRoyale(room, p);
      if (p.hp === 0) break;
    }
    if (p.hp === 0) {
      down.push(p);
      continue;
    }
    if (f.iceUntil && now >= f.iceUntil) {
      f.iceUntil = 0;
      retimeFalling(room, (w) => w.iced, 1 / ICE_FACTOR, now, false, f);
    }
    // Fast typists who clear their field get the next word right away.
    const fieldEmpty = f.words.size === 0 && now - f.stream.lastSpawnAt > 500;
    if (now >= f.stream.nextSpawnAt || fieldEmpty) {
      if (f.words.size < cfg.maxActive) {
        spawnWord(room, cfg, now, f);
        f.stream.nextSpawnAt = now + roll(room, cfg.spawnEvery[0], cfg.spawnEvery[1]);
      } else {
        f.stream.nextSpawnAt = now + 300;
      }
    }
  }
  if (down.length) knockOutHeroes(room, down, now);
  if (room.royale) flushRoyale(room, now);
}

// Heroes at 0 HP are out. Places count up from the bottom; heroes who fall in the same moment are
// placed by score.
function knockOutHeroes(room, list, now) {
  const R = room.royale;
  let place = [...room.players.values()].filter((p) => !p.out && !p.late).length;
  list.sort((a, b) => a.score - b.score);
  for (const p of list) {
    p.out = true;
    p.place = place--;
    p.field.words.clear();
    fieldOut(room, p.field).emit('word:clear');
    markRoyale(room, p);
  }
  R.left = [...room.players.values()].filter((p) => !p.out && !p.late).length;
  flushRoyale(room, now, true);
  for (const p of list) io.to(channel(room)).emit('royale:out', { id: p.id, place: p.place, left: R.left, total: R.total });
  checkRoyaleEnd(room);
}

// One hero left (or none, if everyone fell at once or it was a lone hero) ends the battle.
function checkRoyaleEnd(room) {
  const R = room.royale;
  if (!R || room.state !== 'playing') return;
  R.left = [...room.players.values()].filter((p) => !p.out && !p.late).length;
  if (R.left === 0 || (R.total >= 2 && R.left <= 1)) endRoyale(room);
}

// The heroes still standing take the top places, healthiest first.
function endRoyale(room) {
  if (!room.royale || room.state !== 'playing') return;
  clearInterval(room.ticker);
  room.ticker = null;
  const standing = [...room.players.values()].filter((p) => !p.out && !p.late)
    .sort((a, b) => b.hp - a.hp || b.score - a.score);
  standing.forEach((p, i) => { p.place = i + 1; });
  for (const p of room.players.values()) if (p.field) p.field.words.clear();
  room.royale.left = standing.length;
  io.to(channel(room)).emit('word:clear');
  finishGame(room);
}

// ---- Draw battle -------------------------------------------------------------
// Turns go round the room in a fixed order (newcomers join the end). Each turn the drawer picks a word
// ('choose'), draws it on their phone while everyone else guesses ('draw'), then everyone sees the word and
// who got it ('reveal'). The drawing goes out stroke by stroke as it's drawn (draw:line). Wrong guesses go
// to everyone; right and close ones only to the guesser, so they don't give the word away.

const round5 = (v) => Math.round(v / 5) * 5;
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
// A name without a leading "the", "a", "an" or "ang" ("The Matrix", "Ang Probinsyano").
const dropArticle = (s) => String(s || '').toLowerCase().trim().replace(/^(the|a|an|ang)\s+/, '');

// A guess one slip away from the word: a letter missing, extra or wrong, or two letters swapped.
function nearMiss(g, w) {
  if (g === w || Math.abs(g.length - w.length) > 1 || w.length < 4) return false;
  if (g.length === w.length) {
    const diff = [...g].map((c, i) => (c === w[i] ? -1 : i)).filter((i) => i >= 0);
    return diff.length === 1 || (diff.length === 2 && diff[1] === diff[0] + 1 && g[diff[0]] === w[diff[1]] && g[diff[1]] === w[diff[0]]);
  }
  const [long, short] = g.length > w.length ? [g, w] : [w, g];
  for (let i = 0; i < long.length; i++) if (long.slice(0, i) + long.slice(i + 1) === short) return true;
  return false;
}

// Where a difficulty's words come from: the host's categories, plus their own words that fit it as one
// more ("only my words": just theirs, when they have a few).
function drawSources(room, level) {
  const o = room.options;
  const mine = o.words.filter((w) => FITS[level](w.length));
  const own = { key: 'mine', short: 'HOST WORDS', list: mine };
  if (o.onlyMine && mine.length >= 3) return [own];
  const picked = DRAW_CATEGORIES.filter((c) => o.drawCats.includes(c.key)).map((c) => ({ key: c.key, short: c.short, list: c.words[level] }));
  return (picked.length ? picked : [{ key: 'things', short: 'THINGS', list: DRAW_WORDS[level] }]).concat(mine.length ? [own] : []);
}

// One word from each difficulty, none used earlier in the game (in any category: food and everyday
// things share some). Each comes from a category picked at random (so a small category gets as many turns
// as a big one), a different one for each of the three when there are enough. `also`: other names that
// count as right (a character's first name, say); kept on the server. `lang`: ENGLISH, TAGALOG, TAGLISH or
// null for names (see draw-languages.js).
function drawChoices(room) {
  const D = room.draw;
  const taken = new Set();
  return ['easy', 'medium', 'hard'].map((level) => {
    const sources = drawSources(room, level).filter((s) => s.list.length);
    const fresh = sources.filter((s) => !taken.has(s.key));
    const src = (fresh.length ? fresh : sources)[Math.floor(Math.random() * (fresh.length || sources.length))];
    taken.add(src.key);
    const id = (w) => w.split('|')[0];
    let pool = src.list.filter((w) => !D.used.has(id(w)));
    if (!pool.length) {
      for (const w of src.list) D.used.delete(id(w));
      pool = src.list;
    }
    const entry = pool[Math.floor(Math.random() * pool.length)];
    D.used.add(id(entry));
    const [text, ...also] = entry.split('|');
    return { text, level, points: DRAW_POINTS[level], also, cat: src.short, lang: langOf(src.key, text) };
  });
}

// Turns in the whole game: this one, the rest of this round, and every hero again in each round to come.
const drawTurns = (room) => {
  const D = room.draw;
  return D.turn + D.queue.length + Math.max(0, room.rounds.length - 1 - room.round) * D.order.filter((id) => room.players.has(id)).length;
};

// What every screen may know about the turn. The word only shows once the turn is over; until then, the
// hint: blanks, with a few letters filled in as time runs down.
function drawOf(room) {
  const D = room.draw;
  if (!D) return null;
  return {
    phase: D.phase, drawer: D.drawer, turn: D.turn, turns: drawTurns(room), endsAt: D.endsAt, span: D.span,
    level: D.phase === 'choose' ? null : D.level, points: D.phase === 'choose' ? 0 : DRAW_POINTS[D.level] || 0,
    cat: D.phase === 'choose' ? null : D.cat, lang: D.phase === 'choose' ? null : D.lang,
    hint: D.phase === 'draw' ? D.hint.join('') : null, word: D.phase === 'reveal' ? D.word : null,
    guessed: [...D.guessed].map(([id, g]) => ({ id, points: g.points, order: g.order })),
    guessers: D.guessers, drawerPts: D.drawerPts, why: D.why, standings: D.phase === 'reveal' && D.standings,
  };
}

// What only this player may know: the drawer's three choices or their word, or the word they guessed.
function drawSecret(room, player) {
  const D = room.draw;
  if (!D || room.state !== 'playing') return null;
  if (D.phase === 'choose' && player.id === D.drawer) return { choices: D.choices.map(({ text, level, points, cat }) => ({ text, level, points, cat })) };
  if (D.phase === 'draw' && (player.id === D.drawer || D.guessed.has(player.id))) return { word: D.word };
  return null;
}

function sendSecret(room, player) {
  if (player && player.socketId) io.to(player.socketId).emit('draw:secret', drawSecret(room, player));
}

// Everyone here draws in a random order, the same order every round.
function beginDraw(room, now) {
  const order = [...room.players.values()].filter((p) => p.connected).map((p) => p.id);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  room.draw = {
    order, queue: order.slice(), turn: 0, drawer: null, phase: 'choose', endsAt: 0, span: 0, choices: [], word: null, level: null, cat: null,
    hint: [], reveals: [], guessed: new Map(), guessers: 0, drawerPts: 0, strokes: [], ink: 0, feed: [], used: new Set(),
    start: 0, allInAt: 0, goneSince: 0, why: null, accept: [], parts: [], boardAt: 0, standings: false,
  };
  clearTimeout(room.timer);
  room.state = 'playing';
  nextDrawTurn(room, now);
}

// The next hero in this round who's here; after the last, the next round, then the results.
function nextDrawTurn(room, now) {
  const D = room.draw;
  for (;;) {
    while (D.queue.length) {
      const p = room.players.get(D.queue.shift());
      if (p && p.connected) return startDrawTurn(room, p, now);
    }
    if (room.round >= room.rounds.length - 1) return endDraw(room);
    room.round += 1;
    D.queue = D.order.filter((id) => room.players.has(id));
    io.to(channel(room)).emit('draw:round', { round: room.round });
  }
}

function startDrawTurn(room, p, now) {
  const D = room.draw;
  Object.assign(D, {
    turn: D.turn + 1, drawer: p.id, phase: 'choose', endsAt: now + DRAW_CHOOSE_MS, span: DRAW_CHOOSE_MS, word: null, level: null, cat: null,
    hint: [], reveals: [], guessed: new Map(), guessers: 0, drawerPts: 0, strokes: [], ink: 0, feed: [], allInAt: 0, goneSince: 0, why: null,
    accept: [], parts: [], boardAt: 0, standings: false,
  });
  D.choices = drawChoices(room);
  room.phaseEndsAt = D.endsAt;
  broadcastState(room);
  sendSecret(room, p);
}

// The drawer's word (the medium one if they let the clock run out). Longer words get more letters
// filled in as the time runs down. The blanks hide letters only: spaces, dashes and digits show.
// accept: the word and its other names, squashed, any of which is right (a leading "the", "a" or "ang"
// is optional: "matrix" for The Matrix); parts: the words in a longer name ("simpson"), which tell a
// guesser they're close.
function pickDrawWord(room, i, now) {
  const D = room.draw;
  const c = D.choices[i] || D.choices[1];
  const total = room.rounds[room.round].time;
  const letters = squash(c.text).length;
  const n = letters <= 3 ? 0 : letters <= 5 ? 1 : letters <= 8 ? 2 : 3;
  const names = [c.text, ...(c.also || [])];
  const accept = [...new Set(names.concat(names.map(dropArticle)).map(squash).filter(Boolean))];
  Object.assign(D, {
    phase: 'draw', word: c.text, level: c.level, cat: c.cat, lang: c.lang, start: now, span: total, endsAt: now + total,
    accept, parts: c.text.split(/[^a-z]+/).filter((w) => w.length >= 4 && !accept.includes(w)),
    hint: [...c.text].map((ch) => (/[a-z]/.test(ch) ? '_' : ch)),
    reveals: Array.from({ length: n }, (_, k) => now + Math.round(total * (n === 1 ? 0.6 : 0.4 + (0.4 * k) / (n - 1)))),
    guessers: [...room.players.values()].filter((pl) => pl.connected && pl.id !== D.drawer).length,
  });
  room.phaseEndsAt = D.endsAt;
  broadcastState(room);
  sendSecret(room, room.players.get(D.drawer));
}

function revealLetter(room) {
  const D = room.draw;
  const hidden = D.hint.map((ch, i) => (ch === '_' ? i : -1)).filter((i) => i >= 0);
  if (hidden.length <= 1) return;
  const i = hidden[Math.floor(Math.random() * hidden.length)];
  D.hint[i] = D.word[i];
  io.to(channel(room)).emit('draw:hint', { hint: D.hint.join('') });
}

// why: 'time', 'all' (everyone got it), 'left' (the drawer dropped out) or 'skip' (the host).
// The word first, then (unless the results come next) everyone's scores.
function endDrawTurn(room, why, now) {
  const D = room.draw;
  const last = room.round >= room.rounds.length - 1 && !D.queue.some((id) => room.players.get(id)?.connected);
  const span = DRAW_REVEAL_MS + (last ? 0 : DRAW_STANDINGS_MS);
  Object.assign(D, { phase: 'reveal', why, endsAt: now + span, span, allInAt: 0, reveals: [], standings: false,
    boardAt: last ? 0 : now + DRAW_REVEAL_MS });
  room.phaseEndsAt = D.endsAt;
  broadcastState(room);
}

function endDraw(room) {
  clearInterval(room.ticker);
  room.ticker = null;
  room.draw = null;
  finishGame(room);
}

// The host's SKIP: past a drawer who isn't picking, to the reveal, or on to the next turn.
function skipDraw(room, now) {
  const D = room.draw;
  if (D.phase === 'draw') endDrawTurn(room, 'skip', now);
  else nextDrawTurn(room, now);
}

function drawTick(room, now) {
  const D = room.draw;
  if (!D || room.state !== 'playing') return;
  if (D.phase !== 'reveal') {
    const drawer = room.players.get(D.drawer);
    D.goneSince = drawer && drawer.connected ? 0 : D.goneSince || now;
    if (D.goneSince && now - D.goneSince >= DRAW_GONE_MS) {
      if (D.phase === 'choose') nextDrawTurn(room, now);
      else endDrawTurn(room, 'left', now);
      return;
    }
  }
  if (D.phase === 'choose' && now >= D.endsAt) pickDrawWord(room, 1, now);
  else if (D.phase === 'draw') {
    while (D.reveals.length && now >= D.reveals[0]) {
      D.reveals.shift();
      revealLetter(room);
    }
    if (D.allInAt && now >= D.allInAt) endDrawTurn(room, 'all', now);
    else if (now >= D.endsAt) endDrawTurn(room, 'time', now);
  } else if (D.phase === 'reveal' && now >= D.endsAt) nextDrawTurn(room, now);
  else if (D.phase === 'reveal' && D.boardAt && !D.standings && now >= D.boardAt) {
    D.standings = true;
    broadcastState(room);
  }
}

// A right guess: more points the sooner it comes, plus a bonus for the first three. The drawer's share
// grows with every hero who gets it, up to the word's full points when everyone does.
function guessedIt(room, player, now) {
  const D = room.draw;
  const base = DRAW_POINTS[D.level];
  const order = D.guessed.size;
  const left = clamp01((D.endsAt - now) / D.span);
  const points = round5(base * (0.5 + 0.5 * left) + base * (DRAW_ORDER_BONUS[order] || 0));
  D.guessed.set(player.id, { points, order });
  player.score += points;
  player.kills += 1;
  player.roundScores[room.round] += points;
  const ms = now - D.start;
  if (order === 0) player.stats.firsts += 1;
  if (!player.stats.quickest || ms < player.stats.quickest) player.stats.quickest = ms;
  const drawer = room.players.get(D.drawer);
  let share = 0;
  if (drawer) {
    share = Math.max(0, round5(base * Math.min(1, D.guessed.size / Math.max(1, D.guessers))) - D.drawerPts);
    D.drawerPts += share;
    drawer.score += share;
    drawer.roundScores[room.round] += share;
    drawer.stats.drawPts += share;
  }
  io.to(channel(room)).emit('draw:guessed', {
    id: player.id, points, order, score: player.score, kills: player.kills, roundScore: player.roundScores[room.round],
    drawer: D.drawer, share, drawerScore: drawer ? drawer.score : 0, drawerRoundScore: drawer ? drawer.roundScores[room.round] : 0,
  });
  // Everyone here has it: on to the reveal in a moment.
  const waiting = [...room.players.values()].some((pl) => pl.connected && pl.id !== D.drawer && !D.guessed.has(pl.id));
  if (!waiting) D.allInAt = now + DRAW_ALL_IN_MS;
  return { ok: true, correct: true, word: D.word, points };
}

// ---- Artillery ----------------------------------------------------------------
// Turn by turn: the server runs each turn's clock and the walking; artillery.js does the rest. A shot is
// worked out in full when it's fired and sent to every screen ('arty:shot') to play out; the next turn
// starts once it has (the room's state says whose turn it is). Team HP shows in the team bars.
const ARTY_TICK_MS = 50;
const ARTY_FIRST_MS = 1500; // from the fight starting to the first turn
const ARTY_PASS_MS = 1200; // a turn that ran out of time (or whose hero left), before the next
const ARTY_AWAY_MS = 3000; // a hero whose phone dropped out loses the turn after this long
const ARTY_POS_MS = 60; // how often the active hero's aim and position go out

// Artillery and Castle (artillery with a building phase first) are one battle; free for all is artillery's.
function isArty(room) {
  return room.mode === 'artillery' || room.mode === 'castle';
}
function artyFfaOn(room) {
  return room.mode === 'artillery' && Boolean(room.options.artyFfa);
}

function beginArty(room, now) {
  const o = room.options;
  const castle = room.mode === 'castle';
  room.arty = ARTY.createArty({ players: [...room.players.values()], length: o.length, level: o.level, specials: o.skills, ffa: artyFfaOn(room),
    together: true, castle, flood: o.flood, map: o.artyMap });
  // A castle battle starts with building.
  room.arty.endsAt = now + (castle ? ARTY_RULES.CASTLE.ms : ARTY_FIRST_MS);
  room.artyWalk = new Map();
  room.artyLast = now;
  syncArty(room);
  setPhase(room, 'playing', 0, null);
}

function artyTick(room, now) {
  const G = room.arty;
  if (!G || room.state !== 'playing') return;
  const dt = Math.min(0.2, (now - room.artyLast) / 1000);
  room.artyLast = now;
  // Castle: building, until the clock runs out or everyone's done.
  if (G.phase === 'build') {
    if (now >= G.endsAt || ARTY.built(G, (id) => artyHere(room, id, now))) {
      G.phase = 'start';
      G.endsAt = now + ARTY_FIRST_MS;
      io.to(channel(room)).emit('arty:built', {});
      broadcastState(room);
    }
    return;
  }
  // Jumped off the bottom, and now they're gone: out.
  if (ARTY.fallNow(G, now)) {
    broadcastState(room);
    if (G.phase === 'aim') artyCheck(room, now);
  }
  if (G.phase === 'start' && now >= G.endsAt) return artyNext(room, now);
  if (G.phase === 'aim') {
    for (const [id, dir] of room.artyWalk) {
      const H = G.heroes.get(id);
      if (!dir || !H || now < H.busy) continue;
      const r = ARTY.walk(G, id, dir, dt, now);
      // Through a portal, or off a trampoline: they stop walking there (holding the button again walks on).
      if (r && r.warp) {
        io.to(channel(room)).emit('arty:warp', r.warp);
        room.artyWalk.delete(id);
      }
      if (r && r.bounce) {
        io.to(channel(room)).emit('arty:jump', r.bounce);
        room.artyWalk.delete(id);
      }
      if (r === 'fell' || (r && r.fell)) {
        // Walked off the edge (or out of a portal into the drop): a KO.
        io.to(channel(room)).emit('arty:fell', { id });
        room.artyWalk.delete(id);
        broadcastState(room);
        artyCheck(room, now);
        if (G.phase !== 'aim') return;
        continue;
      }
      artyPos(room, now, id);
    }
    if (now >= G.endsAt) return artyPass(room, now);
    artyCheck(room, now);
  } else if ((G.phase === 'fly' || G.phase === 'pass') && now >= G.endsAt) artyNext(room, now);
}

// Is this hero's player here: their phone connected (or only just dropped out, this turn)?
function artyHere(room, id, now) {
  const p = room.players.get(id);
  return Boolean(p && (p.connected || now - (room.arty.turnAt || 0) < ARTY_AWAY_MS));
}

// Everyone whose turn it is (still standing, and here) has locked in their shot: they all fire. Nobody of
// them left (they fell, or their phones dropped out): the turn passes.
function artyCheck(room, now) {
  const G = room.arty;
  if (G.phase !== 'aim') return;
  const here = (id) => artyHere(room, id, now);
  const live = G.group.map((id) => G.heroes.get(id)).filter((H) => H && H.alive);
  if (!live.some((H) => H.plan || here(H.id))) return artyPass(room, now, live.length > 0);
  if (ARTY.ready(G, here)) artyFire(room, now);
}

// The locked-in shots fly, all together. false if nobody had locked one in.
function artyFire(room, now) {
  const shot = ARTY.volley(room.arty, now);
  if (!shot) return false;
  room.artyWalk = new Map();
  io.to(channel(room)).emit('arty:shot', shot);
  broadcastState(room);
  return true;
}

// The turn's over without a shot: out of time, or the hero left (or fell). Ghost bombs waiting fall anyway.
function artyPass(room, now, timeUp = true) {
  const G = room.arty;
  // Out of time: whoever had locked in their shot still fires.
  if (artyFire(room, now)) return;
  if (timeUp && G.active) io.to(channel(room)).emit('arty:pass', { id: G.active, team: G.together ? G.team : null });
  room.artyWalk = new Map();
  const ghosts = ARTY.ghostVolley(G, now);
  if (ghosts) io.to(channel(room)).emit('arty:shot', ghosts);
  else {
    G.phase = 'pass';
    G.endsAt = now + ARTY_PASS_MS;
  }
  broadcastState(room);
}

function artyNext(room, now) {
  const G = room.arty;
  ARTY.fallNow(G, Infinity); // anyone still falling off the bottom is out before the next turn
  // Sudden death: the water rises (and anyone in it is hurt, or drowns).
  const flood = ARTY.flood(G);
  if (flood) io.to(channel(room)).emit('arty:flood', flood);
  syncArty(room);
  const verdict = ARTY.verdict(G);
  if (verdict !== null) return artyOver(room, verdict);
  const H = ARTY.startTurn(G, now);
  if (!H) return artyOver(room, -1);
  G.turnAt = now;
  room.artyWalk = new Map();
  broadcastState(room);
}

function artyOver(room, winner) {
  const G = room.arty;
  clearInterval(room.ticker);
  room.ticker = null;
  ARTY.finish(G, winner);
  // Free for all: the results rank everyone by score (the last one standing got a bonus).
  room.winner = G.ffa ? null : winner;
  room.ko = !G.ffa && winner >= 0 && !ARTY.aliveIn(G, 1 - winner).length;
  syncArty(room);
  finishGame(room);
}

// A hero's aim, walk and power, to every screen, now and then (as they move, or now: `now` 0).
function artyPos(room, now, id) {
  const G = room.arty;
  const H = G && G.heroes.get(id ?? G.active);
  if (!H) return;
  room.artyPosAt = room.artyPosAt || new Map();
  if (now && now - (room.artyPosAt.get(H.id) || 0) < ARTY_POS_MS) return;
  room.artyPosAt.set(H.id, now);
  io.to(channel(room)).emit('arty:pos', { id: H.id, x: Math.round(H.x), y: H.y, face: H.face, angle: H.angle, stamina: Math.round(H.stamina), power: H.power });
}

// Scores, KOs and the awards' numbers onto the heroes; each team's HP into the team bars.
function syncArty(room) {
  const G = room.arty;
  if (!G) return;
  const teams = [{ hp: 0, max: 0 }, { hp: 0, max: 0 }];
  for (const H of G.heroes.values()) {
    teams[H.team].hp += Math.max(0, H.hp);
    teams[H.team].max += H.max;
    const p = room.players.get(H.id);
    if (!p) continue;
    p.score = H.score;
    p.kills = H.kos;
    p.deaths = H.deaths;
    p.roundScores[0] = H.score;
    Object.assign(p.stats, { dealt: H.dealt, bestHit: H.best, far: H.far, haunted: H.haunted });
  }
  room.teams = G.ffa ? null : teams;
}

// ---- Duel (brawl) --------------------------------------------------------------
// A real-time arena fight: see brawl.js. Phones steer their heroes; the server runs the fight every
// BRAWL_RULES.TICK_MS and sends every screen a snapshot every few steps, with what happened since
// (KOs, skills, power-ups taken) inside it. Heroes' scores reach the leaderboard through the snapshots;
// the player list catches up now and then, and at the end.
function brawlOf(room) {
  const B = room.brawl;
  if (!B) return room.state === 'countdown' && room.brawlLayout !== null && room.mode === 'brawl' ? { layout: room.brawlLayout, start: null } : null;
  return { layout: B.layout, start: B.start, endsAt: B.endsAt, bossAt: Number.isFinite(B.bossAt) ? B.bossAt : null };
}

function beginBrawl(room, now, cfg) {
  const o = room.options;
  room.brawl = BRAWL.createBrawl({
    now, duration: cfg.duration, level: o.level, perks: o.perks, skills: o.skills, boss: o.boss && o.length !== 'one', layout: room.brawlLayout,
  });
  room.brawlSnapAt = 0;
  room.brawlSyncAt = 0;
  for (const p of room.players.values()) {
    BRAWL.addHero(room.brawl, p, now);
    if (!p.connected) BRAWL.setAway(room.brawl, p.id, true, now);
  }
  setPhase(room, 'playing', cfg.duration, () => endRound(room));
}

function brawlTick(room, now) {
  const B = room.brawl;
  if (!B || room.state !== 'playing') return;
  for (const p of room.players.values()) BRAWL.setAway(B, p.id, !p.connected, now);
  if (!BRAWL.advance(B, now) || B.t < room.brawlSnapAt) return;
  // A snapshot every SNAP_EVERY steps of the fight's own clock, however the steps happened to bunch up.
  const every = BRAWL_RULES.TICK_MS * BRAWL_RULES.SNAP_EVERY;
  room.brawlSnapAt = room.brawlSnapAt + every > B.t ? room.brawlSnapAt + every : B.t + every;
  const snap = BRAWL.snapshot(B);
  snap.n = BRAWL.takeNews(B);
  io.to(channel(room)).emit('brawl:snap', snap);
  if (now >= room.brawlSyncAt) {
    room.brawlSyncAt = now + 2000;
    syncBrawl(room);
  }
}

// The fight's numbers onto the heroes: score, KOs (kills), KOs taken, monsters slain, and the awards' stats.
function syncBrawl(room) {
  const B = room.brawl;
  if (!B) return;
  for (const p of room.players.values()) {
    const H = B.heroes.get(p.id);
    if (!H) continue;
    p.score = H.score;
    p.kills = H.kos;
    p.deaths = H.deaths;
    p.slain = H.slain;
    p.roundScores[0] = H.score;
    Object.assign(p.stats, { dealt: H.dealt, bestStreak: H.bestStreak, bossKill: H.bossKill, bossDmg: H.bossDmg });
  }
}

// ---- Lockpick --------------------------------------------------------------
// Everyone picks locks at once, each on their own phone: see heist.js. A phone plays its own lock without
// waiting for us and tells us every tap; the big screen hears about them every tick, and every screen gets
// everyone's gold a little less often.
function beginHeist(room, now, cfg) {
  const o = room.options;
  room.heist = HEIST.createHeist({
    now, duration: cfg.duration, seed: crypto.randomInt(2 ** 31), tier: cfg.tier, mult: cfg.multiplier, level: o.level, sab: o.skills, perks: o.perks,
  });
  room.heistBoardAt = 0;
  for (const p of room.players.values()) {
    p.heistFrom = { kills: p.kills, stats: { ...p.stats } }; // what they came into this vault with
    HEIST.addHero(room.heist, p, now);
  }
  setPhase(room, 'playing', cfg.duration, () => endRound(room));
}

function heistTick(room, now) {
  const H = room.heist;
  if (!H || room.state !== 'playing') return;
  for (const p of room.players.values()) HEIST.setHere(H, p.id, p.connected);
  flushHeist(room);
  if (now < room.heistBoardAt) return;
  const board = HEIST.takeBoard(H);
  if (!board) return;
  room.heistBoardAt = now + HEIST_BOARD_MS;
  syncHeist(room);
  io.to(channel(room)).emit('heist:board', board);
}

function flushHeist(room) {
  const up = room.hostSocketId && HEIST.takeUpdates(room.heist);
  if (up) io.to(room.hostSocketId).emit('heist:up', up);
}

// The vault's numbers onto the heroes: gold, locks opened (kills), and the awards' stats.
function syncHeist(room) {
  for (const p of room.players.values()) {
    const h = room.heist.heroes.get(p.id);
    if (!h || !p.heistFrom) continue;
    const { S } = h;
    const was = p.heistFrom.stats;
    p.score = HEIST.scoreOf(h);
    p.roundScores[room.round] = S.gold;
    p.kills = p.heistFrom.kills + S.opened;
    Object.assign(p.stats, {
      lockHits: (was.lockHits || 0) + S.hits, lockMisses: (was.lockMisses || 0) + S.misses, perfects: (was.perfects || 0) + S.perfects,
      sent: (was.sent || 0) + S.sent, bestStreak: Math.max(was.bestStreak || 0, S.best),
    });
  }
}

function endHeist(room) {
  flushHeist(room);
  syncHeist(room);
  room.heist = null;
}

// ---- Team battle (duel) ----------------------------------------------------
// Two armies face off. Each team has a few attack words; typing one launches it across the field at the
// other team, carrying its word. The other team can type an incoming word to block it before it lands.
// Now and then a power-up word floats in the middle; whichever team types it first gets the power.
// Everything typeable lives in room.words with a kind: 'attack' (a team's slot), 'missile' (in flight)
// or 'power'.

function slotCount(room, team) {
  return Math.min(6, Math.max(3, teamCounts(room)[team] + 1));
}

function addSlot(room, team, cfg) {
  const text = pickWord(room, cfg);
  if (!text) return;
  const slot = { id: room.nextWordId++, kind: 'attack', team, text, points: text.length * 10 * cfg.multiplier, at: Date.now() };
  room.words.set(slot.id, slot);
  io.to(channel(room)).emit('word:spawn', slot);
}

function startDuel(room, now) {
  const cfg = room.rounds[room.round];
  room.effects = [{}, {}];
  room.nextPowerAt = now + rand(POWER_FIRST_MS[0], POWER_FIRST_MS[1]);
  for (const team of [0, 1]) for (let i = 0; i < slotCount(room, team); i++) addSlot(room, team, cfg);
}

const effectOn = (room, team, name, now) => (room.effects[team][name] || 0) > now;

// Flight time for a new attack from `team`: Haste on the attacker speeds it up, Slow Time on the target slows it.
function flightMs(room, team, now) {
  let ms = room.rounds[room.round].flight;
  if (effectOn(room, team, 'haste', now)) ms *= HASTE_FACTOR;
  if (effectOn(room, 1 - team, 'slow', now)) ms *= SLOW_FACTOR;
  return Math.round(ms);
}

// Stretch or squeeze attacks already in the air, keeping them where they are on screen.
function retime(room, match, factor, now) {
  const changed = [];
  for (const w of room.words.values()) {
    if (w.kind !== 'missile' || !match(w)) continue;
    const p = Math.min(1, Math.max(0, (now - w.launch) / w.dur));
    w.dur = Math.round(w.dur * factor);
    w.launch = Math.round(now - p * w.dur);
    changed.push({ id: w.id, launch: w.launch, dur: w.dur });
  }
  if (changed.length) io.to(channel(room)).emit('duel:retime', changed);
}

function spawnPower(room, cfg, now) {
  const text = pickWord(room, cfg);
  if (!text) return;
  const power = POWERS[Math.floor(Math.random() * POWERS.length)];
  const w = { id: room.nextWordId++, kind: 'power', power, text, spawn: now, dur: POWER_LIFE_MS };
  room.words.set(w.id, w);
  io.to(channel(room)).emit('word:spawn', w);
}

// strength > 1: a cleric's perk makes the potion heal more and the effect last longer.
function applyPower(room, team, power, now, strength = 1) {
  if (power === 'potion') {
    const t = room.teams[team];
    t.hp = Math.min(t.max, t.hp + Math.round((t.max * POTION_HEAL * strength) / 10) * 10);
    return;
  }
  room.effects[team][power] = now + Math.round(EFFECT_MS[power] * strength);
  if (power === 'slow') retime(room, (w) => w.team !== team, SLOW_FACTOR, now);
  if (power === 'haste') retime(room, (w) => w.team === team, HASTE_FACTOR, now);
}

function land(room, m, now) {
  room.words.delete(m.id);
  const target = 1 - m.team;
  const shielded = effectOn(room, target, 'shield', now);
  const dmg = shielded ? 0 : m.dmg;
  const t = room.teams[target];
  t.hp = Math.max(0, t.hp - dmg);
  if (dmg) room.hits[target].push(dmg);
  const p = room.players.get(m.by);
  if (p) {
    p.score += dmg;
    p.roundScores[room.round] += dmg;
  }
  io.to(channel(room)).emit('duel:hit', {
    id: m.id, team: target, dmg, shielded, by: m.by, score: p ? p.score : 0,
    roundScore: p ? p.roundScores[room.round] : 0, hp: room.teams.map((x) => x.hp),
  });
  if (t.hp === 0) knockOut(room, m.team);
}

function duelTick(room, now) {
  for (const w of [...room.words.values()]) {
    if (room.ko) return;
    if (w.kind === 'missile' && now >= w.launch + w.dur) land(room, w, now);
    if (w.kind === 'power' && now >= w.spawn + w.dur) {
      room.words.delete(w.id);
      room.nextPowerAt = now + rand(POWER_EVERY_MS[0], POWER_EVERY_MS[1]);
      io.to(channel(room)).emit('word:escape', { id: w.id });
    }
  }
  const hasPower = [...room.words.values()].some((w) => w.kind === 'power');
  if (!hasPower && now >= room.nextPowerAt && now < room.phaseEndsAt - POWER_LIFE_MS / 2) {
    spawnPower(room, room.rounds[room.round], now);
  }
}

// Returns the reply for a team battle claim; `p` (how far an attack had flown) feeds the stats.
function duelClaim(room, player, w, now) {
  const cfg = room.rounds[room.round];
  if (w.kind === 'attack') {
    if (w.team !== player.team) return { ok: false, reason: 'other-team' };
    const g = boost(room, player, w);
    room.words.delete(w.id);
    const fury = effectOn(room, w.team, 'fury', now) ? 2 : 1;
    const m = {
      id: room.nextWordId++, kind: 'missile', team: w.team, by: player.id, text: w.text, at: now,
      launch: now, dur: flightMs(room, w.team, now), dmg: Math.round(w.points * fury * g.factor) + Math.round(w.points * g.extra),
    };
    room.words.set(m.id, m);
    player.kills += 1;
    io.to(channel(room)).emit('duel:launch', { slot: w.id, missile: m, streak: g.streak, mult: g.mult, perk: g.perk, boosted: g.extra > 0 });
    addSlot(room, w.team, cfg);
    return { ok: true, p: null };
  }
  if (w.kind === 'missile') {
    if (w.team === player.team) return { ok: false, reason: 'own-attack' };
    const p = clamp01((now - w.launch) / w.dur);
    const g = boost(room, player, w);
    const gained = Math.round(w.dmg * g.factor) + Math.round(w.dmg * g.extra);
    room.words.delete(w.id);
    player.score += gained; // blocked damage counts toward your score
    player.kills += 1;
    player.roundScores[room.round] += gained;
    io.to(channel(room)).emit('duel:block', {
      id: w.id, by: player.id, score: player.score, kills: player.kills, roundScore: player.roundScores[room.round],
      gained, streak: g.streak, mult: g.mult, perk: g.perk, boosted: g.extra > 0,
    });
    return { ok: true, p };
  }
  // Power-up: first team to type it gets it.
  const g = boost(room, player, w);
  room.words.delete(w.id);
  applyPower(room, player.team, w.power, now, g.perk ? CLERIC_POWER_BOOST : 1);
  player.kills += 1;
  room.nextPowerAt = now + rand(POWER_EVERY_MS[0], POWER_EVERY_MS[1]);
  io.to(channel(room)).emit('duel:power', {
    id: w.id, by: player.id, team: player.team, power: w.power, effects: room.effects, hp: room.teams.map((x) => x.hp),
    streak: g.streak, perk: g.perk,
  });
  return { ok: true, p: null };
}

// ---- Auto-type guard -------------------------------------------------------
// Auto-typer programs press real keys, so the phone can't tell them apart from a person. What gives them
// away is timing: they type faster than anyone can, or with gaps that are far too even. Returns why a
// claim looks machine-typed, or null if it looks human.
function autoTyped(player, word, keys, now) {
  const n = word.text.length;
  if (!Array.isArray(keys) || keys.length !== n - 1) return 'no-keys';
  const gaps = keys.map(Number);
  if (gaps.some((g) => !Number.isFinite(g) || g < 0 || g > 60000)) return 'no-keys';
  player.keyGaps = player.keyGaps.concat(gaps).slice(-KEY_SAMPLE);
  const total = gaps.reduce((a, b) => a + b, 0);
  if (total < KEY_MIN_MS * (n - 1)) return 'too-fast';
  // Attack slots and attacks in the air carry `at`; falling words and power-ups `spawn`.
  const shownAt = word.at ?? word.spawn;
  if (total > now - shownAt + KEY_CLOCK_SLACK_MS) return 'clock';
  const recent = player.keyGaps;
  if (recent.length >= KEY_SAMPLE_MIN) {
    const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const spread = Math.sqrt(recent.reduce((a, b) => a + (b - mean) ** 2, 0) / recent.length);
    if (spread / mean < KEY_EVEN_CV) return 'too-even';
  }
  return null;
}

// A blocked word stays on the field for everyone else. Enough of them and the host sees a warning and the
// player's scores stay out of the hall of fame.
function blockClaim(room, player, why) {
  player.strikes += 1;
  if (player.strikes >= FLAG_AFTER && !player.flagged) {
    player.flagged = true;
    console.log(`Room ${room.code}: ${player.name} flagged as a suspected auto-typer (${why})`);
    broadcastPlayers(room);
  }
  return { ok: false, reason: 'auto', why };
}

// ---- Sockets ---------------------------------------------------------------
io.on('connection', (socket) => {
  const reply = (cb, data) => typeof cb === 'function' && cb(data);
  const ctx = () => {
    const room = rooms.get(socket.data.code);
    if (!room) return {};
    room.lastActive = Date.now();
    const player = socket.data.playerId ? room.players.get(socket.data.playerId) : null;
    const isHost = socket.data.role === 'host' && room.hostSocketId === socket.id;
    return { room, player, isHost };
  };

  socket.emit('build', BUILD);
  socket.on('time', (cb) => reply(cb, Date.now()));

  // Host ---------------------------------------------------------------
  socket.on('host:create', (_data, cb) => {
    const room = createRoom();
    room.hostSocketId = socket.id;
    socket.data = { role: 'host', code: room.code };
    socket.join(channel(room));
    reply(cb, { ok: true, hostToken: room.hostToken, snapshot: snapshot(room) });
  });

  socket.on('host:resume', (data, cb) => {
    const room = rooms.get(String(data?.code || '').toUpperCase());
    if (!room || room.hostToken !== data?.hostToken) return reply(cb, { ok: false });
    room.hostSocketId = socket.id;
    socket.data = { role: 'host', code: room.code };
    socket.join(channel(room));
    reply(cb, { ok: true, hostToken: room.hostToken, snapshot: snapshot(room) });
  });

  socket.on('host:start', () => {
    const { room, isHost } = ctx();
    if (!isHost || !['lobby', 'finished'].includes(room.state) || room.players.size === 0) return;
    if (['teams', 'draw', 'artillery', 'castle'].includes(room.mode) && room.players.size < 2) return;
    startGame(room);
  });

  socket.on('host:mode', (data) => {
    const { room, isHost } = ctx();
    if (!isHost || room.state !== 'lobby') return;
    room.mode = MODES.includes(data?.mode) ? data.mode : 'ffa';
    room.rounds = roundsFor(room);
    broadcastState(room);
  });

  // Game options: on/off switches plus the host's own word list (sent as the text they typed).
  socket.on('host:options', (data) => {
    const { room, isHost } = ctx();
    if (!isHost || !['lobby', 'finished'].includes(room.state)) return;
    for (const k of OPTION_KEYS) if (typeof data?.[k] === 'boolean') room.options[k] = data[k];
    if (typeof data?.onlyMine === 'boolean') room.options.onlyMine = data.onlyMine;
    if (LENGTHS.includes(data?.length)) room.options.length = data.length;
    if (LEVEL_KEYS.includes(data?.level)) room.options.level = data.level;
    if (Object.keys(ARTY_RULES.FLOODS).includes(data?.flood)) room.options.flood = data.flood;
    if (data?.artyMap === 'random' || ARTY_RULES.STYLES.some((st) => st.key === data?.artyMap)) room.options.artyMap = data.artyMap;
    if (Array.isArray(data?.drawCats)) {
      const cats = DRAW_CAT_KEYS.filter((k) => data.drawCats.includes(k));
      if (cats.length) room.options.drawCats = cats;
    } else if (data?.drawSet === 'characters' || data?.drawSet === 'classic') {
      // A host whose saved choice is from the old two-way switch (everyday things or all the characters).
      room.options.drawCats = data.drawSet === 'characters' ? DRAW_CHARACTER_CATS : ['things'];
    }
    if (typeof data?.words === 'string') room.options.words = cleanWords(data.words);
    room.rounds = roundsFor(room);
    broadcastState(room);
  });

  socket.on('host:shuffle', () => {
    const { room, isHost } = ctx();
    if (!isHost || room.state !== 'lobby') return;
    balanceTeams(room, true);
    broadcastPlayers(room);
  });

  socket.on('host:move', (data) => {
    const { room, isHost } = ctx();
    const p = isHost && room.state === 'lobby' && room.players.get(data?.id);
    if (!p) return;
    p.team = 1 - p.team;
    broadcastPlayers(room);
  });

  socket.on('host:skip', () => {
    const { room, isHost } = ctx();
    if (!isHost || room.ko) return;
    if (room.state === 'countdown') beginPlaying(room);
    else if (room.state === 'intermission') nextRound(room);
    else if (room.state === 'playing' && room.royale) royaleStep(room, Date.now()); // on to the next stage, or faster
    else if (room.state === 'playing' && room.draw) skipDraw(room, Date.now());
    else if (room.state === 'playing' && room.arty) {
      // Artillery: over now (the team with more HP wins).
      artyOver(room, ARTY.verdict(room.arty, true));
    } else if (room.state === 'playing') endRound(room);
  });

  socket.on('host:lobby', () => {
    const { room, isHost } = ctx();
    if (isHost) backToLobby(room);
  });

  socket.on('host:kick', (data) => {
    const { room, isHost } = ctx();
    if (!isHost) return;
    const p = room.players.get(data?.id);
    if (!p) return;
    room.players.delete(p.id);
    if (p.socketId) {
      io.to(p.socketId).emit('player:kicked');
      const s = io.sockets.sockets.get(p.socketId);
      if (s) {
        s.leave(channel(room));
        s.data = {};
      }
    }
    broadcastPlayers(room);
    checkRoyaleEnd(room);
    if (room.brawl) BRAWL.removeHero(room.brawl, p.id);
    if (room.heist) HEIST.removeHero(room.heist, p.id);
    if (room.arty) {
      const wasUp = room.arty.active === p.id && room.arty.phase === 'aim';
      ARTY.removeHero(room.arty, p.id);
      if (wasUp) artyPass(room, Date.now());
      else broadcastState(room);
    }
    // Draw battle: out of the turn order; if it was their turn, that turn is over.
    const D = room.draw;
    if (D && room.state === 'playing') {
      D.order = D.order.filter((id) => id !== p.id);
      D.queue = D.queue.filter((id) => id !== p.id);
      if (D.drawer === p.id && D.phase === 'draw') endDrawTurn(room, 'left', Date.now());
      else if (D.drawer === p.id && D.phase === 'choose') nextDrawTurn(room, Date.now());
      else broadcastState(room); // the turn count changed
    }
  });

  // Players ------------------------------------------------------------
  const attachPlayer = (room, p) => {
    if (p.socketId && p.socketId !== socket.id) {
      const old = io.sockets.sockets.get(p.socketId);
      if (old) {
        old.leave(channel(room));
        old.data = {};
      }
    }
    p.socketId = socket.id;
    p.connected = true;
    socket.data = { role: 'player', code: room.code, playerId: p.id };
    socket.join(channel(room));
  };

  // Leaving a solo quest throws its room away; leaving a battle just marks the hero offline.
  const leaveRoom = () => {
    const { room, player } = ctx();
    if (!room || socket.data.role !== 'player') return;
    if (room.solo) {
      stopTimers(room);
      rooms.delete(room.code);
    } else if (player && player.socketId === socket.id) {
      player.connected = false;
      broadcastPlayers(room);
    }
    socket.leave(channel(room));
    socket.data = {};
  };

  socket.on('player:join', (data, cb) => {
    const room = rooms.get(String(data?.code || '').toUpperCase().trim());
    if (!room || room.solo) return reply(cb, { ok: false, error: 'Room not found. Check the code on the big screen.' });
    if (room.players.size >= MAX_PLAYERS) return reply(cb, { ok: false, error: 'This battle is full!' });

    let name = cleanName(data.name) || 'Hero';
    const taken = new Set([...room.players.values()].map((p) => p.name.toLowerCase()));
    if (taken.has(name.toLowerCase())) {
      let n = 2;
      while (taken.has(`${name.slice(0, 10)}${n}`.toLowerCase())) n++;
      name = `${name.slice(0, 10)}${n}`;
    }
    const p = newPlayer({ ...data, name });
    p.roundScores = room.rounds.map(() => 0); // may include the boss round
    p.team = smallerTeam(room);
    // A battle royale already under way: watch this one, play the next.
    if (room.mode === 'royale' && room.state === 'playing') Object.assign(p, { late: true, out: true, hp: 0 });
    room.players.set(p.id, p);
    attachPlayer(room, p);
    if (room.brawl && room.state === 'playing') BRAWL.addHero(room.brawl, p, Date.now());
    if (room.heist && room.state === 'playing') {
      p.heistFrom = { kills: 0, stats: { ...p.stats } };
      HEIST.addHero(room.heist, p, Date.now());
    }
    if (room.arty && room.state === 'playing') {
      ARTY.addHero(room.arty, p, p.team);
      syncArty(room);
      broadcastState(room);
    }
    // A draw battle under way: guess from now on, and draw at the end of this round.
    if (room.draw && room.state === 'playing') {
      room.draw.order.push(p.id);
      room.draw.queue.push(p.id);
      broadcastState(room);
    } else {
      broadcastPlayers(room);
    }
    reply(cb, { ok: true, token: p.token, you: p.id, snapshot: snapshot(room, p) });
    sendCharge(room, p);
  });

  socket.on('player:team', () => {
    const { room, player } = ctx();
    if (!player || room.solo || room.state !== 'lobby') return;
    player.team = 1 - player.team;
    broadcastPlayers(room);
  });

  socket.on('solo:start', (data, cb) => {
    leaveRoom();
    const room = createRoom(true, Boolean(data?.daily));
    const p = newPlayer(data || {});
    room.players.set(p.id, p);
    attachPlayer(room, p);
    startGame(room);
    reply(cb, { ok: true, token: p.token, you: p.id, snapshot: snapshot(room) });
  });

  socket.on('solo:again', () => {
    const { room, player } = ctx();
    if (player && room.solo && room.state === 'finished') startGame(room);
  });

  socket.on('solo:quit', (_data, cb) => {
    leaveRoom();
    reply(cb, { ok: true });
  });

  socket.on('player:resume', (data, cb) => {
    const room = rooms.get(String(data?.code || '').toUpperCase());
    const p = room && [...room.players.values()].find((pl) => pl.token === data?.token);
    if (!p) return reply(cb, { ok: false });
    attachPlayer(room, p);
    broadcastPlayers(room);
    reply(cb, { ok: true, token: p.token, you: p.id, snapshot: snapshot(room, p) });
    sendCharge(room, p);
  });

  socket.on('player:update', (data) => {
    const { room, player } = ctx();
    if (!player) return;
    Object.assign(player, cleanLook(data));
    const name = cleanName(data?.name);
    if (name) player.name = name;
    broadcastPlayers(room);
  });

  socket.on('player:claim', (data, cb) => {
    const { room, player } = ctx();
    if (!player || room.state !== 'playing' || room.ko || WORDLESS.includes(room.mode)) return reply(cb, { ok: false, reason: 'not-playing' });
    // Battle royale: only your own words, and only while you're still in.
    const f = fieldOf(room, player);
    if (!f || player.out) return reply(cb, { ok: false, reason: 'not-playing' });
    const id = Number(data?.id);
    const word = f.words.get(id);
    if (!word) {
      const k = room.recentKills.get(id);
      const by = k && room.players.get(k.by);
      return reply(cb, { ok: false, reason: 'taken', by: by ? by.name : null });
    }
    if (String(data?.text || '').toLowerCase().trim() !== word.text) return reply(cb, { ok: false, reason: 'mismatch' });
    const now = Date.now();
    const why = autoTyped(player, word, data?.keys, now);
    if (why) return reply(cb, blockClaim(room, player, why));
    if (room.mode === 'teams') {
      const res = duelClaim(room, player, word, now);
      if (res.ok) {
        room.recentKills.set(id, { by: player.id, at: now });
        trackStats(player, word, data.keys, res.p);
      }
      return reply(cb, res);
    }

    const p = clamp01((now - word.spawn) / word.dur);
    const g = boost(room, player, word);
    const points = Math.round(word.points * g.factor) + Math.round(word.points * g.extra);
    f.words.delete(id);
    room.recentKills.set(id, { by: player.id, at: now });
    player.score += points;
    player.kills += 1;
    player.roundScores[room.round] += points;
    trackStats(player, word, data.keys, p);
    fieldOut(room, f).emit('word:kill', {
      id, by: player.id, points, score: player.score, kills: player.kills, roundScore: player.roundScores[room.round],
      streak: g.streak, mult: g.mult, perk: g.perk, boosted: g.extra > 0, special: word.special || null,
    });
    let dealt = points;
    if (word.special === 'ice') freeze(room, now, f);
    if (word.special === 'bomb') dealt += blast(room, player, now, f);
    hurtBoss(room, player, dealt);
    if (f !== room) markRoyale(room, player);
    reply(cb, { ok: true, points });
  });

  // A wrong key: counts against accuracy and ends the hero's streak.
  socket.on('player:typo', () => {
    const { room, player } = ctx();
    if (!player || room.state !== 'playing') return;
    player.stats.typos += 1;
    player.typoSince = true; // the ninja's perk is for words typed clean
    if (!player.streak) return;
    const lost = player.streak;
    player.streak = 0;
    if (room.options.streaks) io.to(channel(room)).emit('player:streak', { id: player.id, streak: 0, lost });
  });

  socket.on('player:skill', (_data, cb) => {
    const { room, player } = ctx();
    const live = player && room.options.skills && !WORDLESS.includes(room.mode) && room.state === 'playing' && !room.ko && !(room.boss && room.boss.down)
      && fieldOf(room, player) && !player.out;
    if (!live) return reply(cb, { ok: false, reason: 'not-now' });
    if (player.charge < SKILL_WORDS) return reply(cb, { ok: false, reason: 'charging' });
    player.charge = 0;
    useSkill(room, player, Date.now());
    sendCharge(room, player);
    reply(cb, { ok: true });
  });

  // Artillery ---------------------------------------------------------------
  // Heroes whose turn it is (a team battle's: the whole team at once): walk (held: dir -1, 0 or 1), aim,
  // charge (for the screens to show), use an item, jump, and lock in their shot (FIRE, below).
  const artyCtx = () => {
    const { room, player } = ctx();
    const G = room && room.arty;
    if (!player || !G || room.state !== 'playing' || G.phase !== 'aim' || !G.group.includes(player.id)) return {};
    return { room, player, G };
  };
  socket.on('arty:walk', (data) => {
    const { room, player } = artyCtx();
    if (!room) return;
    const dir = Number(data?.dir);
    room.artyWalk.set(player.id, dir > 0 ? 1 : dir < 0 ? -1 : 0);
  });
  socket.on('arty:aim', (data) => {
    const { room, player, G } = artyCtx();
    if (room && ARTY.aim(G, player.id, data?.angle, Number(data?.face))) artyPos(room, Date.now(), player.id);
  });
  socket.on('arty:charge', (data) => {
    const { room, player, G } = artyCtx();
    const H = room && G.heroes.get(player.id);
    if (!H || H.plan) return;
    H.power = Math.max(0, Math.min(100, Number(data?.power) || 0));
    artyPos(room, Date.now(), player.id);
  });
  socket.on('arty:item', (data, cb) => {
    const { room, player, G } = artyCtx();
    if (!room || !ARTY.useItem(G, player.id, String(data?.item))) return reply(cb, { ok: false });
    io.to(channel(room)).emit('arty:item', { id: player.id, item: data.item });
    broadcastState(room);
    reply(cb, { ok: true });
  });
  // Jump (or a bat's flap in mid-air): worked out in full now and played out on every screen. A jump off
  // the bottom is a KO once they've fallen (artyTick).
  socket.on('arty:jump', (data, cb) => {
    const { room, player, G } = artyCtx();
    if (!room) return reply(cb, { ok: false });
    const now = Date.now();
    if (Number(data?.face) === 1 || Number(data?.face) === -1) ARTY.aim(G, player.id, undefined, Number(data.face));
    const j = ARTY.jump(G, player.id, now);
    if (!j) return reply(cb, { ok: false });
    io.to(channel(room)).emit('arty:jump', j);
    reply(cb, { ok: true, t: j.t });
  });
  // Castle: building. Drop a block on a column of your side, take your last one back, say you're done.
  const buildCtx = () => {
    const { room, player } = ctx();
    const G = room && room.arty;
    if (!player || !G || room.state !== 'playing' || G.phase !== 'build') return {};
    return { room, player, G };
  };
  socket.on('arty:build', (data, cb) => {
    const { room, player, G } = buildCtx();
    const b = room && ARTY.build(G, player.id, data?.bx);
    if (!b) return reply(cb, { ok: false });
    io.to(channel(room)).emit('arty:brick', { id: player.id, b: b.slice(0, 3) });
    broadcastState(room);
    reply(cb, { ok: true, left: ARTY_RULES.CASTLE.per - G.heroes.get(player.id).bricks });
  });
  socket.on('arty:unbuild', (_data, cb) => {
    const { room, player, G } = buildCtx();
    const b = room && ARTY.unbuild(G, player.id);
    if (!b) return reply(cb, { ok: false });
    broadcastState(room);
    reply(cb, { ok: true, left: ARTY_RULES.CASTLE.per - G.heroes.get(player.id).bricks });
  });
  socket.on('arty:done', (data, cb) => {
    const { room, player, G } = buildCtx();
    if (!room || !ARTY.doneBuilding(G, player.id, data?.done !== false)) return reply(cb, { ok: false });
    broadcastState(room);
    reply(cb, { ok: true });
  });
  // Ghosts (heroes who are out): float over the field, and drop a bomb when it's ready.
  const ghostCtx = () => {
    const { room, player } = ctx();
    const G = room && room.arty;
    if (!player || !G || room.state !== 'playing') return {};
    return { room, player, G };
  };
  socket.on('arty:haunt', (data) => {
    const { room, player, G } = ghostCtx();
    if (!room) return;
    const t = Date.now();
    if (t - (player.hauntAt || 0) < 40) return;
    player.hauntAt = t;
    const at = ARTY.haunt(G, player.id, data?.x, data?.y);
    if (at) socket.to(channel(room)).emit('arty:haunt', { id: player.id, x: at[0], y: at[1] });
  });
  socket.on('arty:drop', (_data, cb) => {
    const { room, player, G } = ghostCtx();
    if (!room || !ARTY.arm(G, player.id)) return reply(cb, { ok: false });
    io.to(channel(room)).emit('arty:drop', { id: player.id });
    broadcastState(room);
    reply(cb, { ok: true });
  });
  // FIRE: the hero locks in their shot. Once everyone whose turn it is has, they all fire together.
  socket.on('arty:fire', (data, cb) => {
    const { room, player, G } = artyCtx();
    if (!room) return reply(cb, { ok: false });
    const now = Date.now();
    if (now < G.heroes.get(player.id).busy) return reply(cb, { ok: false, reason: 'busy' });
    if (!ARTY.lock(G, player.id, data, now)) return reply(cb, { ok: false });
    room.artyWalk.delete(player.id);
    reply(cb, { ok: true });
    artyPos(room, 0, player.id);
    broadcastState(room);
    artyCheck(room, now);
  });

  // Duel ------------------------------------------------------------------
  // The phone's sticks: { mx, my, ax, ay, fire }. Sent when they change and every so often.
  socket.on('brawl:in', (data) => {
    const { room, player } = ctx();
    if (!player || !room.brawl || room.state !== 'playing') return;
    BRAWL.setInput(room.brawl, player.id, data);
  });

  socket.on('brawl:skill', (_data, cb) => {
    const { room, player } = ctx();
    if (!player || !room.brawl || room.state !== 'playing') return reply(cb, { ok: false, reason: 'not-now' });
    const ok = BRAWL.useSkill(room.brawl, player.id, Date.now());
    reply(cb, { ok, reason: ok ? null : 'charging' });
  });

  // Lockpick ---------------------------------------------------------------
  // Something a hero did to their lock: { n, k: 'pick' | 'rush' | 'calm' | 'sab', t: when }. The reply is
  // their lock as the server has it, which the phone takes over if it's heard nothing newer.
  socket.on('heist:act', (data, cb) => {
    const { room, player } = ctx();
    if (!player || !room.heist || room.state !== 'playing') return reply(cb, { ok: false });
    const out = HEIST.act(room.heist, player.id, data, Date.now());
    if (!out) return reply(cb, { ok: false });
    if (out.res.first) player.stats.firsts = (player.stats.firsts || 0) + 1;
    reply(cb, { ok: true, n: data.n, S: out.S, res: out.res, to: out.hit ? out.hit.to : null });
    const victim = out.hit && room.players.get(out.hit.to);
    if (victim && victim.socketId) io.to(victim.socketId).emit('heist:hex', out.hit);
  });

  // Draw battle ----------------------------------------------------------
  // The drawer, and only while it's their turn. ctx() for a player of this room in the right phase.
  const drawCtx = (phase, asDrawer) => {
    const { room, player } = ctx();
    const D = room && room.draw;
    if (!player || !D || room.state !== 'playing' || D.phase !== phase) return {};
    if (asDrawer !== (D.drawer === player.id)) return {};
    return { room, player, D };
  };

  socket.on('draw:pick', (data) => {
    const { room, D } = drawCtx('choose', true);
    if (D) pickDrawWord(room, clampInt(data?.i, D.choices.length), Date.now());
  });

  // A piece of a stroke: { s: stroke id, c: color, w: brush size, p: [x, y, x, y, ...] } in board units.
  // A stroke comes in pieces while it's drawn; a new id starts a new stroke.
  socket.on('draw:line', (data) => {
    const { room, D } = drawCtx('draw', true);
    if (!D || !Array.isArray(data?.p)) return;
    const raw = data.p.slice(0, 400);
    const p = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      p.push(Math.round(Math.min(DRAW_W, Math.max(0, Number(raw[i]) || 0))), Math.round(Math.min(DRAW_H, Math.max(0, Number(raw[i + 1]) || 0))));
    }
    if (!p.length || D.ink + p.length / 2 > DRAW_INK_MAX) return;
    D.ink += p.length / 2;
    const s = Math.floor(Number(data.s) || 0);
    const c = clampInt(data.c, DRAW_COLORS);
    const w = clampInt(data.w, DRAW_SIZES);
    const last = D.strokes[D.strokes.length - 1];
    if (last && last.s === s) last.p.push(...p);
    else D.strokes.push({ s, c, w, p });
    socket.to(channel(room)).emit('draw:line', { s, c, w, p });
  });

  socket.on('draw:undo', () => {
    const { room, D } = drawCtx('draw', true);
    if (!D || !D.strokes.length) return;
    D.ink -= D.strokes.pop().p.length / 2;
    socket.to(channel(room)).emit('draw:undo');
  });

  socket.on('draw:clear', () => {
    const { room, D } = drawCtx('draw', true);
    if (!D) return;
    D.strokes = [];
    D.ink = 0;
    socket.to(channel(room)).emit('draw:clear');
  });

  // A guess. Replies { ok, correct, word, points } when it's right, { ok, close } when it's one slip away
  // (or the word with something around it), or { ok: false, reason }. A hero who already got it can keep
  // chatting (`done` on their messages), but anything that gives the word away is blocked ('answer').
  socket.on('draw:guess', (data, cb) => {
    const { room, player } = ctx();
    const D = room && room.draw;
    if (!player || !D || room.state !== 'playing' || D.phase !== 'draw') return reply(cb, { ok: false, reason: 'not-now' });
    if (player.id === D.drawer) return reply(cb, { ok: false, reason: 'drawer' });
    const text = cleanChat(data?.text).slice(0, 40);
    const g = squash(text);
    if (!g) return reply(cb, { ok: false, reason: 'empty' });
    const now = Date.now();
    if (now - (player.lastGuess || 0) < DRAW_GUESS_GAP_MS) return reply(cb, { ok: false, reason: 'slow' });
    player.lastGuess = now;
    // Any of its names is right; one with something around it, or a slip away, gives it away.
    const givesAway = D.accept.some((w) => (w.length >= 3 && g.includes(w)) || nearMiss(g, w));
    const done = D.guessed.has(player.id);
    if (done && givesAway) return reply(cb, { ok: false, reason: 'answer' });
    // A leading "the" / "a" / "ang" doesn't matter either way: "the beast" is right for Beast.
    if (!done && (D.accept.includes(g) || D.accept.includes(squash(dropArticle(text))))) return reply(cb, guessedIt(room, player, now));
    if (!done && (givesAway || D.parts.includes(g))) return reply(cb, { ok: true, close: true });
    const msg = { id: shortId(), by: player.id, name: player.name, color: player.color, text, done };
    D.feed = D.feed.concat(msg).slice(-DRAW_FEED);
    io.to(channel(room)).emit('draw:say', msg);
    reply(cb, { ok: true });
  });

  // Chat: in the lobby, and during an artillery battle (it's turn by turn: there's time to talk). Replies
  // { ok } or { ok: false, reason } so the phone can say why a message didn't go.
  socket.on('chat:send', (data, cb) => {
    const { room, player } = ctx();
    if (!player || room.solo) return reply(cb, { ok: false, reason: 'not-here' });
    if (!room.options.chat) return reply(cb, { ok: false, reason: 'off' });
    const battle = isArty(room) && ['countdown', 'playing'].includes(room.state);
    if (room.state !== 'lobby' && !battle) return reply(cb, { ok: false, reason: 'not-lobby' });
    const text = cleanChat(data?.text);
    if (!text) return reply(cb, { ok: false, reason: 'empty' });
    const t = Date.now();
    if (t - (player.lastChat || 0) < CHAT_GAP_MS || text === player.lastChatText) return reply(cb, { ok: false, reason: 'slow' });
    player.lastChat = t;
    player.lastChatText = text;
    const msg = { id: shortId(), by: player.id, name: player.name, color: player.color, text, at: t };
    room.chat = room.chat.concat(msg).slice(-CHAT_LOG);
    io.to(channel(room)).emit('chat:msg', msg);
    reply(cb, { ok: true });
  });

  socket.on('host:chatClear', () => {
    const { room, isHost } = ctx();
    if (!isHost) return;
    room.chat = [];
    io.to(channel(room)).emit('chat:clear');
  });

  socket.on('player:emote', (data) => {
    const { room, player } = ctx();
    if (!player || room.solo || !room.options.emotes) return;
    const t = Date.now();
    if (t - (player.lastEmote || 0) < EMOTE_GAP_MS) return;
    player.lastEmote = t;
    io.to(channel(room)).emit('player:emote', { id: player.id, e: clampInt(data?.e, EMOTE_COUNT) });
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data?.code);
    if (!room) return;
    if (socket.data.role === 'host' && room.hostSocketId === socket.id) room.hostSocketId = null;
    const p = socket.data.playerId && room.players.get(socket.data.playerId);
    if (p && p.socketId === socket.id) {
      p.connected = false;
      broadcastPlayers(room);
    }
  });
});

// Drop rooms nobody has touched in a while. Abandoned solo quests go sooner.
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const anyoneHere = room.hostSocketId || [...room.players.values()].some((p) => p.connected);
    const idleLimit = room.solo ? 5 * 60000 : 20 * 60000;
    if ((!anyoneHere && now - room.lastActive > idleLimit) || now - room.lastActive > 6 * 3600000) closeRoom(room);
  }
}, 60000);

server.listen(PORT, '0.0.0.0', () => {
  const addrs = ON_RENDER ? [] : lanAddresses();
  console.log('\n  ⚔  WORD WARRIORS is running!\n');
  console.log(`  Host screen (open on the big screen):  ${ON_RENDER ? PUBLIC_URL : `http://localhost:${PORT}`}`);
  if (PUBLIC_URL) console.log(`  Players join via:                     ${PUBLIC_URL}/play`);
  for (const a of addrs) console.log(`  Phones on the same Wi-Fi:             http://${a.address}:${PORT}/play   (${a.name})`);
  console.log('');
});
