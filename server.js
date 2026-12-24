import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { randomUUID, createHmac, timingSafeEqual } from "crypto";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
// Sub-path the app is served under (e.g. "/ecard" when behind nginx at /ecard). "" for root.
const BASE = process.env.BASE_PATH || "";

const SESSION_SECRET = process.env.SESSION_SECRET || "dev-insecure-secret";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO = "https://www.googleapis.com/oauth2/v3/userinfo";

/* ------------------------------------------------------------------ */
/* Persistent store (JSON file — simple, no native deps)                */
/* ------------------------------------------------------------------ */
const DATA_FILE = join(__dirname, "data.json");
let store = { users: {}, matches: [] };
if (existsSync(DATA_FILE)) {
  try {
    const parsed = JSON.parse(readFileSync(DATA_FILE, "utf8"));
    store.users = parsed.users || {};
    store.matches = parsed.matches || [];
  } catch {}
}
function saveStore() {
  writeFileSync(DATA_FILE, JSON.stringify(store));
}

function upsertUser(profile) {
  const existing = store.users[profile.sub];
  const u = existing || {
    id: profile.sub,
    name: profile.name || "Player",
    email: profile.email || "",
    avatar: profile.picture || "",
    wins: 0,
    losses: 0,
  };
  u.name = profile.name || u.name;
  u.email = profile.email || u.email;
  u.avatar = profile.picture || u.avatar;
  store.users[profile.sub] = u;
  saveStore();
  return u;
}

// Record a finished match. Ranked only if BOTH participants are logged-in humans.
// Matches with no logged-in players aren't recorded at all.
function recordMatch(players) {
  const humans = players.filter((p) => p.userId && !p.isBot);
  if (humans.length === 0) return;
  const ranked = humans.length === 2 && players.length === 2 && !players.some((p) => p.isBot);
  const match = {
    id: randomUUID(),
    time: Date.now(),
    ranked,
    players: players.map((p) => ({
      id: p.userId || null,
      name: p.name,
      isBot: !!p.isBot,
      score: p.chips,
      won: p.won,
    })),
  };
  store.matches.push(match);
  if (store.matches.length > 2000) store.matches = store.matches.slice(-2000);
  if (ranked) {
    for (const p of players) {
      const u = store.users[p.userId];
      if (!u) continue;
      if (p.won) u.wins = (u.wins || 0) + 1;
      else u.losses = (u.losses || 0) + 1;
    }
  }
  saveStore();
}

function historyFor(userId) {
  return store.matches
    .filter((m) => m.players.some((p) => p.id === userId))
    .map((m) => ({
      id: m.id,
      time: m.time,
      ranked: m.ranked,
      won: (m.players.find((p) => p.id === userId) || {}).won,
      score: (m.players.find((p) => p.id === userId) || {}).score,
      opponents: m.players.filter((p) => p.id !== userId).map((p) => p.name),
    }))
    .reverse();
}

function leaderboard() {
  return Object.values(store.users)
    .filter((u) => (u.wins || 0) + (u.losses || 0) > 0)
    .map((u) => {
      const wins = u.wins || 0;
      const losses = u.losses || 0;
      return {
        id: u.id,
        name: u.name,
        avatar: u.avatar,
        wins,
        losses,
        ratio: losses > 0 ? +(wins / losses).toFixed(2) : wins,
        games: wins + losses,
      };
    })
    .sort((a, b) => b.ratio - a.ratio || b.wins - a.wins || a.games - b.games);
}

/* ------------------------------------------------------------------ */
/* Signed session cookie                                               */
/* ------------------------------------------------------------------ */
const COOKIE_NAME = "ecard_session";
function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", SESSION_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}
function verifyToken(token) {
  if (!token) return null;
  const i = token.lastIndexOf(".");
  if (i < 0) return null;
  const data = token.slice(0, i);
  const sig = token.slice(i + 1);
  const expected = createHmac("sha256", SESSION_SECRET).update(data).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try { return JSON.parse(Buffer.from(data, "base64url").toString()); } catch { return null; }
}
function parseCookies(cookieHeader) {
  const out = {};
  for (const part of (cookieHeader || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq >= 0) out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}
function sessionUser(req) {
  const payload = verifyToken(parseCookies(req.headers.cookie)[COOKIE_NAME]);
  if (!payload || !payload.sub) return null;
  return store.users[payload.sub] || null;
}
function socketUser(socket) {
  const payload = verifyToken(parseCookies(socket.handshake.headers.cookie)[COOKIE_NAME]);
  if (!payload || !payload.sub) return null;
  return store.users[payload.sub] || null;
}
function setSessionCookie(res, req, payload) {
  const secure = (req.headers["x-forwarded-proto"] || req.protocol) === "https";
  res.setHeader("Set-Cookie",
    `${COOKIE_NAME}=${signToken(payload)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${secure ? "; Secure" : ""}`);
}
function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: true, credentials: true },
  path: BASE + "/socket.io",
});

// Serve the SPA shell with the base path injected (for asset + Socket.IO URLs).
function serveIndex(_req, res) {
  const html = readFileSync(join(__dirname, "public", "index.html"), "utf8")
    .replace(/__BASE__/g, BASE);
  res.type("html").send(html);
}

// Serve static assets (index:false so our serveIndex route injects the base path).
app.use(BASE || "/", express.static(join(__dirname, "public"), { index: false }));
app.get(BASE + "/", serveIndex);
app.get(BASE + "/health", (_req, res) => res.json({ ok: true, rooms: rooms.size }));

/* Auth + leaderboard + history (registered before the /:code catch-all). */
function absoluteUrl(req, path) {
  const proto = req.headers["x-forwarded-proto"] || req.protocol;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}${path}`;
}

app.get(BASE + "/auth/google", (req, res) => {
  if (!GOOGLE_CLIENT_ID) return res.status(503).send("Google login is not configured.");
  const url = new URL(GOOGLE_AUTHORIZE);
  url.searchParams.set("client_id", GOOGLE_CLIENT_ID);
  url.searchParams.set("redirect_uri", absoluteUrl(req, BASE + "/auth/google/callback"));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("prompt", "select_account");
  res.redirect(url.toString());
});

app.get(BASE + "/auth/google/callback", async (req, res) => {
  const code = req.query.code;
  if (!code) return res.status(400).send("Missing code.");
  try {
    const tokRes = await fetch(GOOGLE_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: absoluteUrl(req, BASE + "/auth/google/callback"),
        grant_type: "authorization_code",
      }),
    });
    const tok = await tokRes.json();
    if (!tok.access_token) throw new Error(tok.error_description || tok.error || "token exchange failed");
    const profRes = await fetch(GOOGLE_USERINFO, { headers: { Authorization: `Bearer ${tok.access_token}` } });
    const profile = await profRes.json();
    if (!profile.sub) throw new Error("no user id in profile");
    const user = upsertUser(profile);
    setSessionCookie(res, req, { sub: user.id });
    res.redirect(BASE + "/");
  } catch (err) {
    res.status(500).send("Login failed: " + (err.message || err));
  }
});

app.get(BASE + "/auth/me", (req, res) => {
  const user = sessionUser(req);
  if (!user) return res.json({ user: null });
  res.json({ user: { id: user.id, name: user.name, avatar: user.avatar, email: user.email } });
});

app.get(BASE + "/auth/logout", (_req, res) => {
  clearSessionCookie(res);
  res.redirect(BASE + "/");
});

app.get(BASE + "/leaderboard", (_req, res) => {
  res.json({ leaderboard: leaderboard() });
});

app.get(BASE + "/history", (req, res) => {
  const user = sessionUser(req);
  if (!user) return res.status(401).json({ error: "Not logged in" });
  res.json({ history: historyFor(user.id) });
});

// Join-by-link: visiting /CODE serves the app so the client can auto-join.
app.get(BASE + "/:code", (req, res) => {
  if (/^[A-Za-z0-9]{5}$/.test(req.params.code)) {
    serveIndex(req, res);
  } else {
    res.status(404).send("Not found");
  }
});

/* ------------------------------------------------------------------ */
/* Game constants                                                      */
/* ------------------------------------------------------------------ */

const START_CHIPS = 0; // points — both start at 0 and only accumulate
const MAX_WAGER = 10;  // maximum wager (points) a player may commit each round
const WAGER_OPTIONS = [1, 2, 3, 5, 10]; // the only wager amounts allowed (bot uses the same)
const MAX_ROUNDS = 12; // 6 rounds as Emperor + 6 as Slave (sides swap every 3 rounds)
const REVEAL_MS = 3600; // time the decisive reveal plays before the next round
const DRAW_REVEAL_MS = 1700; // time the "draw — play again" reveal plays
const DISCONNECT_GRACE_MS = 60000;

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L

const CARD = {
  EMPEROR: "emperor",
  SLAVE: "slave",
  CITIZEN: "citizen",
};

const ROLE = {
  EMPEROR: "emperor",
  SLAVE: "slave",
};

/** Deal a fresh 5-card hand for a role, shuffled so the special card is unpredictable. */
function dealHand(role) {
  const special = role === ROLE.EMPEROR ? CARD.EMPEROR : CARD.SLAVE;
  const hand = [special, CARD.CITIZEN, CARD.CITIZEN, CARD.CITIZEN, CARD.CITIZEN];
  for (let i = hand.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [hand[i], hand[j]] = [hand[j], hand[i]];
  }
  return hand;
}

function removeCard(hand, card) {
  const i = hand.indexOf(card);
  if (i !== -1) hand.splice(i, 1);
}

function genCode() {
  let code = "";
  for (let i = 0; i < 5; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Resolve an emperor-side card vs a slave-side card.
 * Returns { winner: 'emperor'|'slave'|null, special: bool, text }
 */
function resolveRound(empCard, slaveCard) {
  if (empCard === CARD.EMPEROR && slaveCard === CARD.SLAVE) {
    return { winner: ROLE.SLAVE, special: true, text: "奴隷 defeats 皇帝" };
  }
  if (empCard === CARD.EMPEROR) {
    return { winner: ROLE.EMPEROR, special: false, text: "皇帝 defeats 市民" };
  }
  if (slaveCard === CARD.SLAVE) {
    return { winner: ROLE.EMPEROR, special: false, text: "市民 defeats 奴隷" };
  }
  return { winner: null, special: false, text: "市民 vs 市民 — Draw" };
}

/* ------------------------------------------------------------------ */
/* Room storage                                                        */
/* ------------------------------------------------------------------ */

/** @type {Map<string, object>} code -> room */
const rooms = new Map();

function makePlayer(socket, name, user) {
  return {
    id: randomUUID(),
    socketId: socket.id,
    userId: user ? user.id : null,
    name: user ? (user.name || "Player").slice(0, 24) : (name.trim().slice(0, 16) || "Player"),
    avatar: user ? user.avatar : null,
    role: null,
    connected: true,
    ready: false,
    rematch: false,
    hand: [],
    chips: START_CHIPS,
    roundWins: 0,
    bet: null,
    card: null,
    hover: null,
    dragIndex: null,
  };
}

function makeRoom(code, host) {
  return {
    code,
    hostId: host.id,
    status: "lobby", // lobby | playing | finished | aborted
    players: [host],
    round: 1,
    overtime: false,
    lastResult: null,
    winnerRole: null,
    matchId: 0,
    advanceTimer: null,
    graceTimer: null,
    botTimer: null,
    revealTimer: null,
    shuffleTimer: null,
  };
}

function makeBot() {
  return {
    id: randomUUID(),
    socketId: null,
    name: "BOT",
    role: null,
    connected: true,
    ready: true,
    rematch: false,
    isBot: true,
    hand: [],
    chips: START_CHIPS,
    roundWins: 0,
    bet: null,
    card: null,
    hover: null,
    dragIndex: null,
  };
}

function roomHasBot(room) {
  return room.players.some((p) => p.isBot);
}

function findRoomByCode(code) {
  return rooms.get(String(code).toUpperCase().trim());
}

function findPlayer(room, pid) {
  return room.players.find((p) => p.id === pid);
}

function getOpponent(room, pid) {
  return room.players.find((p) => p.id !== pid);
}

/* ------------------------------------------------------------------ */
/* Serialization (per-player view)                                     */
/* ------------------------------------------------------------------ */

function publicPlayer(p, isSelf) {
  const base = {
    id: p.id,
    name: p.name,
    loggedIn: !!p.userId,
    avatar: p.avatar || null,
    role: p.role,
    connected: p.connected,
    ready: p.ready,
    rematch: !!p.rematch,
    chips: p.chips,
    roundWins: p.roundWins,
    handCount: p.hand.length,
    isBot: !!p.isBot,
    cardPlayed: p.card != null,
    wagerSet: p.bet != null,
    bet: p.bet, // wager is public once placed
    hover: p.hover, // index of the card the player is currently hovering
    dragIndex: p.dragIndex, // index of the card the player is currently dragging
  };
  if (isSelf) {
    base.hand = [...p.hand];
    base.card = p.card;
  }
  return base;
}

function stateFor(room, pid) {
  const me = findPlayer(room, pid);
  const opp = getOpponent(room, pid);
  return {
    code: room.code,
    status: room.status,
    round: room.round,
    overtime: room.overtime,
    maxRounds: MAX_ROUNDS,
    winnerRole: room.winnerRole,
    lastResult: room.lastResult,
    matchId: room.matchId,
    you: me ? publicPlayer(me, true) : null,
    opponent: opp ? publicPlayer(opp, false) : null,
    isHost: room.hostId === pid,
    startChips: START_CHIPS,
  };
}

function emitState(room) {
  for (const p of room.players) {
    const socket = io.sockets.sockets.get(p.socketId);
    if (socket) socket.emit("state", stateFor(room, p.id));
  }
}

function emitError(socket, message) {
  socket.emit("error", { message });
}

/* ------------------------------------------------------------------ */
/* Game flow                                                           */
/* ------------------------------------------------------------------ */

function clearTimers(room) {
  if (room.advanceTimer) {
    clearTimeout(room.advanceTimer);
    room.advanceTimer = null;
  }
  if (room.graceTimer) {
    clearTimeout(room.graceTimer);
    room.graceTimer = null;
  }
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
  if (room.revealTimer) {
    clearTimeout(room.revealTimer);
    room.revealTimer = null;
  }
  if (room.shuffleTimer) {
    clearTimeout(room.shuffleTimer);
    room.shuffleTimer = null;
  }
}

function startMatch(room) {
  room.status = "playing";
  room.round = 1;
  room.overtime = false;
  room.winnerRole = null;
  room.lastResult = null;
  room.matchId = (room.matchId || 0) + 1;

  // Coin flip: randomly decide who starts as Emperor.
  const [p0, p1] = room.players;
  p0.role = Math.random() < 0.5 ? ROLE.EMPEROR : ROLE.SLAVE;
  p1.role = p0.role === ROLE.EMPEROR ? ROLE.SLAVE : ROLE.EMPEROR;

  for (const p of room.players) {
    p.hand = dealHand(p.role);
    p.chips = START_CHIPS;
    p.roundWins = 0;
    p.bet = null;
    p.card = null;
    p.ready = false;
    p.rematch = false;
  }
  kickOffRound(room);
}

function kickOffRound(room) {
  if (room.status !== "playing") return;
  for (const p of room.players) {
    p.hand = dealHand(p.role); // fresh 5-card hand every round
    p.bet = null;
    p.card = null;
    p.hover = null;
    p.dragIndex = null;
  }
  emitState(room);
  scheduleBotShuffle(room); // bot waits for the player and fidgets with its hand
}

function pickBotWager() {
  return WAGER_OPTIONS[Math.floor(Math.random() * WAGER_OPTIONS.length)];
}

function swapBotCards(bot) {
  if (bot.hand.length < 2) return;
  const i = Math.floor(Math.random() * bot.hand.length);
  let j = Math.floor(Math.random() * bot.hand.length);
  if (j === i) j = (j + 1) % bot.hand.length;
  [bot.hand[i], bot.hand[j]] = [bot.hand[j], bot.hand[i]];
}

// While the bot waits for the player, it periodically reorders its hand (visible fidget).
function scheduleBotShuffle(room) {
  const bot = room.players.find((p) => p.isBot);
  if (!bot || room.status !== "playing" || bot.bet != null || bot.card != null) return;
  if (room.shuffleTimer) clearTimeout(room.shuffleTimer);
  room.shuffleTimer = setTimeout(() => {
    if (room.status !== "playing" || bot.bet != null || bot.card != null) return;
    swapBotCards(bot);
    emitState(room);
    scheduleBotShuffle(room);
  }, 1400 + Math.random() * 1800);
}

// After the player wagers, the bot wagers (same presets) then plays a card.
function scheduleBotMove(room) {
  const bot = room.players.find((p) => p.isBot);
  if (!bot || room.status !== "playing") return;
  if (room.botTimer) clearTimeout(room.botTimer);
  room.botTimer = setTimeout(() => {
    if (room.status !== "playing") return;
    if (bot.bet == null) {
      bot.bet = pickBotWager();
      emitState(room);
    }
    scheduleBotCard(room, 600);
  }, 700 + Math.random() * 800);
}

function scheduleBotCard(room, delay = 700) {
  const bot = room.players.find((p) => p.isBot);
  if (!bot || room.status !== "playing" || bot.card != null) return;
  if (bot.bet == null || bot.hand.length === 0) return;
  if (room.botTimer) clearTimeout(room.botTimer);
  room.botTimer = setTimeout(() => {
    if (room.status !== "playing" || bot.card != null) return;
    bot.card = bot.hand[Math.floor(Math.random() * bot.hand.length)];
    removeCard(bot.hand, bot.card);
    emitState(room);
    maybeResolve(room);
  }, delay + Math.random() * 600);
}

function bothReady(room) {
  return room.players.every((p) => p.bet != null && p.card != null);
}

function maybeResolve(room) {
  if (room.status !== "playing" || room.revealTimer) return;
  if (!bothReady(room)) return;
  // Small pause so both players see the cards being placed face-down first.
  room.revealTimer = setTimeout(() => {
    room.revealTimer = null;
    resolveAndReveal(room);
  }, 900);
}

function advance(room) {
  room.advanceTimer = null;

  if (room.status !== "playing") return;

  room.round += 1;

  // Swap sides every 3 rounds (at rounds 4, 7, 10) so each player plays 3-on, 3-off.
  if (room.round % 3 === 1) {
    for (const p of room.players) {
      p.role = p.role === ROLE.EMPEROR ? ROLE.SLAVE : ROLE.EMPEROR;
    }
  }

  if (!room.overtime && room.round > MAX_ROUNDS) {
    // Full match played: compare chips.
    const [a, b] = room.players;
    if (a.chips !== b.chips) {
      finishMatch(room, a.chips > b.chips ? a.role : b.role);
      return;
    }
    // Tied chips -> sudden death overtime.
    room.overtime = true;
  }
  kickOffRound(room);
}

function resolveAndReveal(room) {
  const emp = room.players.find((p) => p.role === ROLE.EMPEROR);
  const slv = room.players.find((p) => p.role === ROLE.SLAVE);

  const empCard = emp.card;
  const slaveCard = slv.card;
  const empBet = Math.max(0, Math.floor(emp.bet || 0));
  const slaveBet = Math.max(0, Math.floor(slv.bet || 0));
  const pot = empBet + slaveBet;

  const res = resolveRound(empCard, slaveCard);

  // Draw (citizen vs citizen): the round keeps going — discard and play again.
  if (res.winner === null) {
    room.lastResult = {
      round: room.round,
      empCard,
      slaveCard,
      empBet,
      slaveBet,
      pot,
      winner: null,
      special: false,
      text: res.text,
      chipMessage: "play another card",
    };
    emitState(room);
    room.advanceTimer = setTimeout(() => {
      room.advanceTimer = null;
      if (room.status !== "playing") return;
      emp.card = null;
      slv.card = null;
      room.lastResult = null;
      emitState(room);
      scheduleBotCard(room); // bot plays another card (same wager)
    }, DRAW_REVEAL_MS);
    return;
  }

  let chipMessage = "";
  let winAmount = 0;
  if (res.winner === ROLE.EMPEROR) {
    winAmount = empBet;         // Emperor wins 1× their wager
    emp.chips += winAmount;
    emp.roundWins += 1;
    chipMessage = `${emp.name} +${winAmount} (1×)`;
  } else if (res.winner === ROLE.SLAVE) {
    winAmount = slaveBet * 5;   // Slave catches: 5× their wager
    slv.chips += winAmount;
    slv.roundWins += 1;
    chipMessage = `${slv.name} catches the Emperor — +${winAmount} (5×)`;
  }

  room.lastResult = {
    round: room.round,
    empCard,
    slaveCard,
    empBet,
    slaveBet,
    pot,
    winAmount,
    winner: res.winner,
    special: res.special,
    text: res.text,
    chipMessage,
  };

  // Reveal, then decide what happens next (all endings pause on the reveal first).
  emitState(room);

  let next;
  if (room.overtime && emp.chips !== slv.chips) {
    const winnerRole = emp.chips > slv.chips ? ROLE.EMPEROR : ROLE.SLAVE;
    next = () => finishMatch(room, winnerRole);
  } else {
    next = () => advance(room);
  }

  room.advanceTimer = setTimeout(next, REVEAL_MS);
}

function finishMatch(room, winnerRole) {
  room.status = "finished";
  room.winnerRole = winnerRole;
  clearTimers(room);
  // Record the match for history/leaderboard (ranked only if both are logged-in humans).
  recordMatch(room.players.map((p) => ({ ...p, won: p.role === winnerRole })));
  emitState(room);
}

function abandonRoom(room, reason) {
  room.status = "aborted";
  room.winnerRole = null;
  clearTimers(room);
  for (const p of room.players) {
    const socket = io.sockets.sockets.get(p.socketId);
    if (socket) {
      socket.roomRef = null; // free the socket to create/join a new room
      socket.emit("roomClosed", { reason });
    }
  }
  rooms.delete(room.code);
}

function destroyRoomIfEmpty(room) {
  const allGone = room.players.every((p) => !io.sockets.sockets.has(p.socketId));
  if (allGone) {
    clearTimers(room);
    rooms.delete(room.code);
  }
}

/* ------------------------------------------------------------------ */
/* Socket handlers                                                     */
/* ------------------------------------------------------------------ */

io.on("connection", (socket) => {
  // Helper to locate the room + player this socket belongs to.
  const locate = () => {
    for (const room of rooms.values()) {
      const p = room.players.find((pl) => pl.socketId === socket.id);
      if (p) return { room, player: p };
    }
    return null;
  };

  socket.on("createRoom", ({ name, bot } = {}) => {
    if (socket.roomRef) return;
    let code = genCode();
    while (rooms.has(code)) code = genCode();

    const player = makePlayer(socket, name, socketUser(socket));
    const room = makeRoom(code, player);

    if (bot) {
      room.players.push(makeBot());
    }

    rooms.set(code, room);
    socket.roomRef = { code, playerId: player.id };

    if (bot) {
      startMatch(room); // jump straight into a match vs the bot
    } else {
      emitState(room);
    }
  });

  socket.on("joinRoom", ({ code, name } = {}) => {
    const room = findRoomByCode(code);
    if (!room) return emitError(socket, "Room not found.");
    if (room.players.length >= 2) return emitError(socket, "Room is full.");
    if (roomHasBot(room)) return emitError(socket, "This is a single-player bot room.");
    const player = makePlayer(socket, name, socketUser(socket));
    room.players.push(player);
    socket.roomRef = { code: room.code, playerId: player.id };
    emitState(room);
  });

  socket.on("rejoin", ({ code, playerId } = {}) => {
    const room = findRoomByCode(code);
    if (!room) return emitError(socket, "Room no longer exists.");
    const player = findPlayer(room, playerId);
    if (!player) return emitError(socket, "Could not rejoin this room.");
    player.socketId = socket.id;
    player.connected = true;
    socket.roomRef = { code: room.code, playerId: player.id };
    if (room.graceTimer) {
      clearTimeout(room.graceTimer);
      room.graceTimer = null;
    }
    emitState(room);
  });

  socket.on("toggleReady", () => {
    const loc = locate();
    if (!loc || loc.room.status !== "lobby") return;
    const { room, player } = loc;
    player.ready = !player.ready;
    emitState(room);

    if (room.players.length === 2 && room.players.every((p) => p.ready && p.connected)) {
      // brief beat, then deal
      setTimeout(() => {
        if (room.status === "lobby" && room.players.every((p) => p.ready && p.connected)) {
          startMatch(room);
        }
      }, 700);
    }
  });

  socket.on("setBet", ({ amount } = {}) => {
    const loc = locate();
    if (!loc || loc.room.status !== "playing") return;
    const { room, player } = loc;
    if (player.card != null) return; // wager is locked once a card is played
    let a = Math.floor(Number(amount));
    if (!Number.isFinite(a)) return;
    a = Math.max(1, Math.min(a, MAX_WAGER));
    player.bet = a;
    emitState(room);
    if (roomHasBot(room)) scheduleBotMove(room); // bot now wagers + plays
  });

  socket.on("playCard", ({ card } = {}) => {
    const loc = locate();
    if (!loc || loc.room.status !== "playing") return;
    const { room, player } = loc;
    if (player.card != null) return; // already played this round
    if (player.bet == null) return emitError(socket, "Choose your wager first.");
    if (!player.hand.includes(card)) return emitError(socket, "Invalid card.");
    player.card = card;
    removeCard(player.hand, card);
    emitState(room);
    maybeResolve(room);
  });

  socket.on("reorderHand", ({ hand } = {}) => {
    const loc = locate();
    if (!loc || loc.room.status !== "playing") return;
    const { room, player } = loc;
    if (player.card != null) return; // hand is locked once a card is played
    if (!Array.isArray(hand) || hand.length !== player.hand.length) return;
    const key = (a) => [...a].sort().join(",");
    if (key(hand) !== key(player.hand)) return; // same cards, different order
    player.hand = hand;
    player.hover = null;    // index no longer valid after the reorder
    player.dragIndex = null;
    emitState(room);
  });

  socket.on("hoverCard", ({ index } = {}) => {
    const loc = locate();
    if (!loc || loc.room.status !== "playing") return;
    const { room, player } = loc;
    const idx = index == null ? null : Math.floor(Number(index));
    player.hover = (idx != null && idx >= 0 && idx < player.hand.length) ? idx : null;
    // Notify only the opponent (avoids re-rendering the sender's own hand).
    const opp = getOpponent(room, player.id);
    if (opp && opp.socketId) {
      const oppSocket = io.sockets.sockets.get(opp.socketId);
      if (oppSocket) oppSocket.emit("opponentHover", { index: player.hover });
    }
  });

  socket.on("dragCard", ({ index } = {}) => {
    const loc = locate();
    if (!loc || loc.room.status !== "playing") return;
    const { room, player } = loc;
    const idx = index == null ? null : Math.floor(Number(index));
    player.dragIndex = (idx != null && idx >= 0 && idx < player.hand.length) ? idx : null;
    const opp = getOpponent(room, player.id);
    if (opp && opp.socketId) {
      const oppSocket = io.sockets.sockets.get(opp.socketId);
      if (oppSocket) oppSocket.emit("opponentDrag", { index: player.dragIndex });
    }
  });

  // Forward the dragging player's pointer position + insertion index to the opponent.
  socket.on("dragMove", ({ fx, fy, to } = {}) => {
    const loc = locate();
    if (!loc || loc.room.status !== "playing") return;
    const opp = getOpponent(loc.room, loc.player.id);
    if (opp && opp.socketId) {
      const oppSocket = io.sockets.sockets.get(opp.socketId);
      if (oppSocket) oppSocket.emit("opponentDragMove", { fx, fy, to });
    }
  });

  socket.on("rematch", () => {
    const loc = locate();
    if (!loc) return;
    const { room, player } = loc;
    if (room.status !== "finished" && room.status !== "aborted") return;
    player.rematch = true;
    if (roomHasBot(room)) {
      // The bot always agrees to a rematch.
      const bot = room.players.find((p) => p.isBot);
      if (bot) bot.rematch = true;
    }
    emitState(room);
    // Only start once every (human) player has clicked rematch.
    if (room.players.every((p) => p.rematch && p.connected)) {
      setTimeout(() => {
        if ((room.status === "finished" || room.status === "aborted") &&
            room.players.every((p) => p.rematch && p.connected)) {
          startMatch(room);
        }
      }, 500);
    }
  });

  socket.on("leaveRoom", () => {
    const loc = locate();
    if (!loc) return;
    const { room } = loc;
    abandonRoom(room, "opponent_left");
  });

  socket.on("disconnect", () => {
    const loc = locate();
    if (!loc) return;
    const { room, player } = loc;
    player.connected = false;

    // Bot rooms have a single human: free the room as soon as they leave.
    if (roomHasBot(room)) {
      clearTimers(room);
      rooms.delete(room.code);
      return;
    }

    if (room.status === "lobby") {
      // Remove lobby player so another can join; delete room if empty.
      room.players = room.players.filter((p) => p.id !== player.id);
      if (room.players.length === 0) {
        clearTimers(room);
        rooms.delete(room.code);
      } else {
        room.hostId = room.players[0].id;
        emitState(room);
      }
      return;
    }

    if (room.status === "finished" || room.status === "aborted") {
      // Game already over: just free the room once everyone is gone.
      destroyRoomIfEmpty(room);
      return;
    }

    // In-game: allow a grace period for reconnection.
    emitState(room);
    if (room.graceTimer) return; // already waiting on a grace period
    room.graceTimer = setTimeout(() => {
      const opp = getOpponent(room, player.id);
      if (opp && !player.connected) {
        finishMatch(room, opp.role);
      }
      // If both players have left, free the room.
      destroyRoomIfEmpty(room);
    }, DISCONNECT_GRACE_MS);
  });
});

httpServer.listen(PORT, () => {
  console.log(`\n  ♠ E-Card (Kaiji) server running`);
  console.log(`  → http://localhost:${PORT}\n`);
});
