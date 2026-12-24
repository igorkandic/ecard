/* ============================================================
   E-Card (Kaiji) — frontend
   ============================================================ */

const BASE = window.ECARD_BASE || "";
const socket = io({ path: BASE + "/socket.io" });

/* ---------- Card / role metadata ---------- */
const CARD_META = {
  emperor: { kanji: "帝", word: "EMPEROR" },
  slave:   { kanji: "奴", word: "SLAVE" },
  citizen: { kanji: "民", word: "CITIZEN" },
};

// Optional card artwork: drop images into /public/cards (see cards/README.txt).
// If a file is missing, the app automatically falls back to the kanji design.
const CARD_IMG = {
  emperor: BASE + "/cards/emperor.jpg",
  slave:   BASE + "/cards/slave.jpg",
  citizen: BASE + "/cards/citizen.jpg",
};
const CARD_BACK_IMG = BASE + "/cards/back.jpg";

const ROLE_META = {
  emperor: { label: "EMPEROR SIDE", badge: "皇帝" },
  slave:   { label: "SLAVE SIDE", badge: "奴隷" },
};
const BET_PRESETS = [1, 2, 3, 5, 10];

const LS_PLAYER = "ecard_playerId";
const LS_ROOM = "ecard_room";

let state = null;        // latest server state
let revealKey = null;    // key of last-rendered reveal, for one-shot animation
let lastMatchId = null;  // used to trigger the coin-flip intro on each new match

// "zawa zawa" — the tense crowd murmur played when a round is revealed
const zawaAudio = new Audio(BASE + "/sounds/zawa.wav");
zawaAudio.preload = "auto";
function playZawa() {
  try {
    zawaAudio.currentTime = 0;
    const p = zawaAudio.play();
    if (p && p.catch) p.catch(() => {});
  } catch {}
}

/* ---------- DOM helpers ---------- */
const $ = (id) => document.getElementById(id);
const screens = {
  menu: $("screen-menu"),
  lobby: $("screen-lobby"),
  game: $("screen-game"),
  leaderboard: $("screen-leaderboard"),
  history: $("screen-history"),
};
let activeScreen = "menu";
function showScreen(name) {
  Object.values(screens).forEach((s) => s.classList.remove("active"));
  screens[name].classList.add("active");
  activeScreen = name;
  if (name === "menu") hideGameOverlays();
  // Keep the auth corner off the game screen (it overlaps the topbar).
  $("auth-corner").classList.toggle("hidden", name === "game");
}

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add("hidden"), 2400);
}

/* ---------- Auth, leaderboard, match history ---------- */
let currentUser = null;
let boardReturnTo = "menu";
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
async function loadAuth() {
  try {
    const res = await fetch(BASE + "/auth/me");
    currentUser = (await res.json()).user;
  } catch { currentUser = null; }
  renderAuthBar();
}
function renderAuthBar() {
  const loggedIn = !!currentUser;
  $("btn-google-login").classList.toggle("hidden", loggedIn);
  $("user-chip").classList.toggle("hidden", !loggedIn);
  $("user-dropdown").classList.add("hidden");
  if (loggedIn) {
    $("user-name").textContent = currentUser.name;
    $("user-avatar").src = currentUser.avatar || "";
  }
}
$("btn-google-login").addEventListener("click", () => { location.href = BASE + "/auth/google"; });
$("btn-logout").addEventListener("click", () => { location.href = BASE + "/auth/logout"; });

// Profile chip -> dropdown (My History / Logout)
$("user-chip-btn").addEventListener("click", () => {
  $("user-dropdown").classList.toggle("hidden");
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#user-chip")) $("user-dropdown").classList.add("hidden");
});

// Leaderboard page (opened from the lobby)
$("btn-leaderboard").addEventListener("click", openLeaderboard);
$("btn-leaderboard-back").addEventListener("click", () => showScreen(boardReturnTo));

// History page (opened from the profile dropdown)
$("btn-history").addEventListener("click", () => {
  $("user-dropdown").classList.add("hidden");
  openHistory();
});
$("btn-history-back").addEventListener("click", () => showScreen(boardReturnTo));

async function openLeaderboard() {
  boardReturnTo = activeScreen;
  showScreen("leaderboard");
  $("leaderboard-list").innerHTML = '<div class="board-empty">Loading…</div>';
  try {
    const data = await (await fetch(BASE + "/leaderboard")).json();
    const list = data.leaderboard || [];
    if (!list.length) { $("leaderboard-list").innerHTML = '<div class="board-empty">No ranked games yet.</div>'; return; }
    $("leaderboard-list").innerHTML = list.map((u, i) => `
      <div class="board-row">
        <span class="board-rank">${i + 1}</span>
        ${u.avatar ? `<img class="board-avatar" src="${escapeHtml(u.avatar)}" alt="">` : '<span class="board-avatar"></span>'}
        <span class="board-name">${escapeHtml(u.name)}</span>
        <span class="board-sub">${u.wins}W · ${u.losses}L</span>
        <span class="board-metric">${u.ratio}</span>
      </div>`).join("");
  } catch { $("leaderboard-list").innerHTML = '<div class="board-empty">Failed to load.</div>'; }
}

async function openHistory() {
  boardReturnTo = activeScreen;
  showScreen("history");
  $("history-list").innerHTML = '<div class="board-empty">Loading…</div>';
  try {
    const data = await (await fetch(BASE + "/history")).json();
    const list = data.history || [];
    if (!list.length) { $("history-list").innerHTML = '<div class="board-empty">No matches yet.</div>'; return; }
    $("history-list").innerHTML = list.map((m) => `
      <div class="board-row">
        <span class="history-result ${m.won ? "win" : "loss"}">${m.won ? "WIN" : "LOSS"}</span>
        <span class="board-name">vs ${escapeHtml(m.opponents.join(", ") || "?")}</span>
        <span class="board-sub">${m.score} pts</span>
        ${m.ranked ? '<span class="ranked-badge">RANKED</span>' : ''}
      </div>`).join("");
  } catch { $("history-list").innerHTML = '<div class="board-empty">Failed to load.</div>'; }
}

function nameFromLS() {
  try { return localStorage.getItem("ecard_name") || ""; } catch { return ""; }
}

function saveName(name) {
  try { localStorage.setItem("ecard_name", name); } catch {}
}

/* ============================================================
   Card element builders
   ============================================================ */
function cardHTML(card, opts = {}) {
  const m = CARD_META[card] || CARD_META.citizen;
  const cls = ["card", card];
  if (opts.selected) cls.push("selected");
  if (opts.used) cls.push("used");
  return `<div class="${cls.join(" ")}" data-card="${card}">
    <img class="card-img" src="${CARD_IMG[card]}" alt="" loading="lazy" draggable="false"
      onerror="this.style.display='none';this.parentElement.classList.add('no-image')">
    <div class="card-face">
      <span class="c-pip">${m.kanji}</span>
      <span class="c-kanji">${m.kanji}</span>
      <span class="c-word">${m.word}</span>
      <span class="c-pip br">${m.kanji}</span>
    </div>
  </div>`;
}

function miniFaceHTML(card, special) {
  const m = CARD_META[card] || CARD_META.citizen;
  return `<div class="mini-card face ${card}${special ? " special" : ""}">
    <img class="mini-img" src="${CARD_IMG[card]}" alt="" draggable="false"
      onerror="this.style.display='none';this.parentElement.classList.add('no-image')">
    <div class="mini-face-text"><span>${m.kanji}</span><span class="mf-word">${m.word}</span></div>
  </div>`;
}

function backImgTag() {
  return `<img class="back-img" src="${CARD_BACK_IMG}" alt="" draggable="false" onerror="this.style.display='none'">`;
}

/* ============================================================
   Menu screen
   ============================================================ */
$("name-input").value = nameFromLS();
$("name-input").addEventListener("input", () => saveName($("name-input").value));

function joinWithCode(code) {
  const name = $("name-input").value.trim() || "Player";
  saveName(name);
  $("menu-error").textContent = "";
  socket.emit("joinRoom", { code, name });
}

$("btn-create").addEventListener("click", () => {
  const name = $("name-input").value.trim() || "Player";
  saveName(name);
  $("menu-error").textContent = "";
  socket.emit("createRoom", { name });
});

$("btn-bot").addEventListener("click", () => {
  const name = $("name-input").value.trim() || "Player";
  saveName(name);
  $("menu-error").textContent = "";
  socket.emit("createRoom", { name, bot: true });
});

$("btn-join").addEventListener("click", () => {
  const code = $("code-input").value.trim().toUpperCase();
  if (code.length !== 5) {
    $("menu-error").textContent = "Enter the 5-character room code.";
    return;
  }
  joinWithCode(code);
});

$("code-input").addEventListener("input", (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
});

/* ============================================================
   Lobby screen
   ============================================================ */
$("btn-share").addEventListener("click", async () => {
  const code = state?.code || "";
  const url = `${location.origin}${BASE}/${code}`;
  const shareText = "Do you want to play E-Card (Kaiji) with me?";

  // Native share sheet (mobile browsers / Web Share API)
  if (navigator.share) {
    try {
      await navigator.share({ title: "E-Card (Kaiji)", text: shareText, url });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return; // user dismissed the sheet
      // otherwise fall through to the clipboard fallback
    }
  }

  // Fallback: copy the invite link
  try {
    await navigator.clipboard.writeText(`${shareText} ${url}`);
    toast("Invite link copied");
  } catch {
    toast(url);
  }
});

// One-click copy of the room code.
$("lobby-code").addEventListener("click", async () => {
  const code = state?.code || "";
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    toast("Room code copied");
  } catch {
    toast(code);
  }
});

$("btn-ready").addEventListener("click", () => socket.emit("toggleReady"));

/* ============================================================
   Game screen
   ============================================================ */

// --- Drag-to-play (pointer based: tap or drag a card onto the table) ---
let drag = null;
let lastHandKey = null; // last-rendered hand order, so a local reorder doesn't re-render (blink)
let lastPointerX = 0, lastPointerY = 0; // for re-broadcasting hover after a reorder
let lastDragMoveTs = 0; // throttle drag position broadcasts
let oppDragEl = null; // floating card-back shown while the opponent drags
let oppDragFrom = null; // opponent's dragged card index (for the make-room shift)
let selfLeft = false;
let wagerModalOpen = false;
let pendingWager = null;

// Always track the pointer so we can re-broadcast hover after cards move under it.
document.addEventListener("pointermove", (e) => {
  lastPointerX = e.clientX;
  lastPointerY = e.clientY;
}, { passive: true });

// Spring-physics card follow (critically damped — fluid, no overshoot).
let cardX = 0, cardY = 0, cardVelX = 0, cardVelY = 0, cardTargetX = 0, cardTargetY = 0, cardRaf = null;

function canPlayCard(s) {
  return s && s.status === "playing" && s.you.wagerSet && !s.you.cardPlayed;
}

// Clamp a drag point to the player's own panel + the drop table (no opponent area,
// no leave button, no off-screen). Used for both the local card and the broadcast.
function clampDragPoint(x, y) {
  const rz = $("reveal-zone").getBoundingClientRect();
  const you = $("you-panel").getBoundingClientRect();
  const pad = 10;
  const minX = Math.min(rz.left, you.left) + pad;
  const maxX = Math.max(rz.right, you.right) - pad;
  const minY = rz.top + pad;
  const maxY = you.bottom - pad;
  return {
    x: Math.min(maxX, Math.max(minX, x)),
    y: Math.min(maxY, Math.max(minY, y)),
  };
}

// Normalize the (clamped) pointer to a progress between the sender's hand and table.
// The receiver maps that same progress between their opponent-hand and table. This is
// resolution/aspect-ratio independent AND layout-aware (no teleport, no scale skew).
function dragNorm(e) {
  const p = clampDragPoint(e.clientX, e.clientY);
  const rz = $("reveal-zone").getBoundingClientRect();
  const hand = $("your-hand").getBoundingClientRect();
  const cx = rz.left + rz.width / 2;
  const cy = rz.top + rz.height / 2;
  const hy = hand.top + hand.height / 2;
  const hw = hand.width || 1;
  const range = Math.max(1, Math.abs(hy - cy));
  return {
    fx: (p.x - cx) / hw,      // horizontal offset from table center, in hand widths
    fy: (hy - p.y) / range,   // 0 = at hand, 1 = at table
  };
}
function unDragNorm(fx, fy) {
  const rz = $("reveal-zone").getBoundingClientRect();
  const hand = $("opponent-hand").getBoundingClientRect();
  const cx = rz.left + rz.width / 2;
  const cy = rz.top + rz.height / 2;
  const hy = hand.top + hand.height / 2;
  const hw = hand.width || 1;
  return {
    x: cx - fx * hw,          // mirror horizontally around the table center
    y: hy + fy * (cy - hy),   // lerp from opponent-hand (0) to table (1)
  };
}

$("your-hand").addEventListener("pointerdown", (e) => {
  const slot = e.target.closest(".card-slot");
  const el = e.target.closest(".card");
  if (!el || !slot || !canPlayCard(state)) return;
  e.preventDefault();
  const cardType = el.dataset.card;
  const fromIndex = Number(slot.dataset.index);

  // Float the ACTUAL card (no clone). Keep the slot's size so the hand stays put.
  // offsetWidth/Height give the unrotated layout size (getBoundingClientRect would
  // include the fan tilt and widen the placeholder).
  slot.style.width = el.offsetWidth + "px";
  slot.style.height = el.offsetHeight + "px";
  document.body.appendChild(el);
  el.classList.add("drag-float");

  drag = { card: el, cardType, slot, fromIndex, toIndex: fromIndex, moved: false, startX: e.clientX, startY: e.clientY };
  // Snapshot the unshifted slot layout so the reflow math is stable while cards move.
  const baseSlots = handSlots();
  drag.baseRects = baseSlots.map((s) => s.getBoundingClientRect());
  if (drag.baseRects.length >= 2) {
    const c0 = drag.baseRects[0].left + drag.baseRects[0].width / 2;
    const c1 = drag.baseRects[1].left + drag.baseRects[1].width / 2;
    drag.step = Math.abs(c1 - c0) || 100;
  } else {
    drag.step = 100;
  }
  socket.emit("hoverCard", { index: null }); // clear any stale hover highlight
  socket.emit("dragCard", { index: fromIndex });
  socket.emit("dragMove", { ...dragNorm(e), to: fromIndex }); // normalized pos + insertion index
  lastDragMoveTs = Date.now();
  cardX = e.clientX;
  cardY = e.clientY;
  cardVelX = 0;
  cardVelY = 0;
  cardTargetX = e.clientX;
  cardTargetY = e.clientY;
  positionCard(e.clientX, e.clientY);
});

function positionCard(x, y) {
  const p = clampDragPoint(x, y);
  cardTargetX = p.x;
  cardTargetY = p.y;
  if (!drag || cardRaf) return;
  cardRaf = requestAnimationFrame(animateCard);
}

function animateCard() {
  cardRaf = null;
  if (!drag) return;
  const dt = 1 / 60;
  const stiffness = 320;
  const damping = 2 * Math.sqrt(stiffness); // critically damped spring
  cardVelX += ((cardTargetX - cardX) * stiffness - cardVelX * damping) * dt;
  cardVelY += ((cardTargetY - cardY) * stiffness - cardVelY * damping) * dt;
  cardX += cardVelX * dt;
  cardY += cardVelY * dt;
  drag.card.style.transform = `translate(${cardX}px, ${cardY}px) translate(-50%, -50%) scale(1.06) rotate(-3deg)`;
  const settled = Math.abs(cardTargetX - cardX) < 0.4 && Math.abs(cardTargetY - cardY) < 0.4 &&
                  Math.abs(cardVelX) < 0.4 && Math.abs(cardVelY) < 0.4;
  if (!settled) cardRaf = requestAnimationFrame(animateCard);
}

function isOverDrop(x, y) {
  const el = document.elementFromPoint(x, y);
  return !!(el && el.closest("#reveal-zone"));
}
function setDropActive(on) {
  $("reveal-zone").classList.toggle("drop-active", on);
}

function handSlots() {
  return [...$("your-hand").querySelectorAll(".card-slot")];
}

function computeInsertionIndex(x, from) {
  if (!drag || !drag.baseRects) return from;
  let to = 0;
  for (let i = 0; i < drag.baseRects.length; i++) {
    if (i === from) continue;
    const r = drag.baseRects[i];
    if (r.left + r.width / 2 <= x) to++;
  }
  return to;
}

function applyReorderShift(from, to, step) {
  handSlots().forEach((slot, i) => {
    let shift = 0;
    if (to < from && to <= i && i < from) shift = step;
    else if (to > from && from < i && i <= to) shift = -step;
    const fan = slot.dataset.fan || "";
    slot.style.transform = shift ? `translateX(${shift}px) ${fan}` : fan;
  });
}

function clearReorderShift() {
  handSlots().forEach((slot) => { slot.style.transform = slot.dataset.fan || ""; });
}

document.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.startX;
  const dy = e.clientY - drag.startY;
  if (Math.abs(dx) + Math.abs(dy) > 8) drag.moved = true;
  positionCard(e.clientX, e.clientY);
  // Broadcast the pointer so the opponent sees the drag live (~30fps).
  const now = Date.now();
  if (now - lastDragMoveTs > 33) {
    lastDragMoveTs = now;
    socket.emit("dragMove", { ...dragNorm(e), to: drag.toIndex });
  }
  const overDrop = isOverDrop(e.clientX, e.clientY);
  setDropActive(overDrop);
  if (overDrop) {
    clearReorderShift();
    drag.toIndex = drag.fromIndex;
  } else {
    const to = computeInsertionIndex(e.clientX, drag.fromIndex);
    drag.toIndex = to;
    applyReorderShift(drag.fromIndex, to, drag.step);
  }
});

function endDrag(e) {
  if (!drag) return;
  const { card, cardType, slot, moved, fromIndex, toIndex } = drag;
  drag = null;
  socket.emit("dragCard", { index: null });
  setDropActive(false);

  const inDrop = isOverDrop(e.clientX, e.clientY);

  if (inDrop) {
    // Fly to the table, then play it.
    clearReorderShift();
    const rz = $("reveal-zone").getBoundingClientRect();
    const cx = rz.left + rz.width / 2;
    const cy = rz.top + rz.height / 2;
    card.style.transition = "transform 0.28s cubic-bezier(0.3,0.7,0.3,1), opacity 0.28s ease";
    card.style.transform = `translate(${cx}px, ${cy}px) translate(-50%,-50%) scale(0.7)`;
    card.style.opacity = "0";
    socket.emit("playCard", { card: cardType });
    setTimeout(() => card.remove(), 300);
  } else if (!moved) {
    // Tap without dragging -> just return the card (no accidental play).
    clearReorderShift();
    restoreCard(card, slot);
  } else {
    // Reorder to the computed insertion index.
    if (Number.isInteger(fromIndex) && Number.isInteger(toIndex) && toIndex !== fromIndex) {
      reorderLocal(card, slot, fromIndex, toIndex);
      return;
    }
    // Otherwise return to hand.
    clearReorderShift();
    restoreCard(card, slot);
  }
}
document.addEventListener("pointerup", endDrag);
document.addEventListener("pointercancel", endDrag);

// Put the floated card back into its slot and reset its styles.
function restoreCard(card, slot) {
  card.classList.remove("drag-float");
  card.style.transition = "none";
  card.style.transform = "";
  slot.appendChild(card);
  slot.style.width = "";
  slot.style.height = "";
  requestAnimationFrame(() => { card.style.transition = ""; });
}

function fanTransform(i, n) {
  const off = i - (n - 1) / 2;
  const rot = off * 5;
  const lift = Math.abs(off) * 6;
  // Rotation innermost (applied first) so the card's center is unaffected by the tilt —
  // keeps FLIP measurements clean (translateX/translateY stay in screen space).
  return `translateY(${lift}px) rotate(${rot}deg)`;
}
function zIndexFor(i, n) {
  const off = i - (n - 1) / 2;
  return 10 - Math.abs(off);
}

function reorderLocal(card, slot, from, to) {
  if (!state || !state.you.hand) return;
  const hand = [...state.you.hand];
  const [c] = hand.splice(from, 1);
  hand.splice(to, 0, c);
  state.you.hand = hand;                 // optimistic local update
  lastHandKey = hand.join(",");          // skip the server round-trip re-render
  animateReorder(slot, from, to);
  restoreCard(card, slot);               // the same element lands in its new slot
  socket.emit("reorderHand", { hand });  // sync for the opponent
  rebroadcastHover();                    // re-send the hover for the card now under the pointer
}

// After a reorder the cards have moved under a stationary pointer, so `mouseover`
// may not re-fire. Re-broadcast the hover based on the pointer's current position.
function rebroadcastHover() {
  setTimeout(() => {
    if (!state || state.status !== "playing") return;
    const el = document.elementFromPoint(lastPointerX, lastPointerY);
    const slot = el && el.closest("#your-hand .card-slot");
    const idx = slot ? Number(slot.dataset.index) : null;
    socket.emit("hoverCard", { index: Number.isInteger(idx) ? idx : null });
  }, 120);
}

// Reorder settle: reorder the slot DOM and apply the final fan instantly. The drag
// shift is removed at the same time the flex positions change, so the non-source cards
// stay visually in place; the source slot moves to the target and the floated card is
// dropped back into it.
function animateReorder(slot, from, to) {
  const hand = $("your-hand");
  const slots = handSlots();
  const n = slots.length;
  if (from === to) return;

  // Reorder the slots (move the source slot to its new position).
  const target = slots[to];
  if (slot && target) {
    if (to > from) hand.insertBefore(slot, target.nextSibling);
    else hand.insertBefore(slot, target);
  }

  // Apply the final (new-order) fan + index, transitions locked so it's atomic.
  const after = handSlots();
  after.forEach((s, i) => {
    s.dataset.index = String(i);
    s.dataset.fan = fanTransform(i, n);
    s.style.zIndex = String(zIndexFor(i, n));
    s.style.transition = "none";
    s.style.transform = s.dataset.fan;
  });
}

// Hover sync: broadcast which card the player is hovering (visible to the opponent).
$("your-hand").addEventListener("mouseover", (e) => {
  if (drag || !state || state.status !== "playing") return;
  const slot = e.target.closest(".card-slot");
  if (!slot) return;
  const idx = Number(slot.dataset.index);
  if (Number.isInteger(idx)) socket.emit("hoverCard", { index: idx });
});
$("your-hand").addEventListener("mouseleave", () => {
  if (drag) return;
  if (state) socket.emit("hoverCard", { index: null });
});

// --- Wager modal ---
$("wager-options").addEventListener("click", (e) => {
  const el = e.target.closest(".wager-opt");
  if (!el) return;
  pendingWager = Number(el.dataset.amount);
  renderWagerModal(state);
});

$("btn-wager-confirm").addEventListener("click", () => {
  if (!state || state.status !== "playing") return;
  if (pendingWager == null) pendingWager = 5;
  pendingWager = Math.max(1, Math.min(pendingWager, 10));
  socket.emit("setBet", { amount: pendingWager });
  // The modal stays open ("waiting for opponent") until both players have wagered.
});

// Hide any in-game overlays so they can't linger when we return to the menu.
function hideGameOverlays() {
  $("result-overlay").classList.add("hidden");
  $("matchover-overlay").classList.add("hidden");
  $("coin-overlay").classList.add("hidden");
  $("wager-overlay").classList.add("hidden");
  wagerModalOpen = false;
  if (oppDragEl) hideOppDragEl();
}

function leaveToMenu() {
  selfLeft = true;
  lastMatchId = null;
  hideGameOverlays();
  socket.emit("leaveRoom");
  clearSession();
  showScreen("menu");
}

$("btn-leave").addEventListener("click", () => {
  $("leave-overlay").classList.remove("hidden");
});
$("btn-leave-cancel").addEventListener("click", () => {
  $("leave-overlay").classList.add("hidden");
});
$("btn-leave-confirm").addEventListener("click", () => {
  $("leave-overlay").classList.add("hidden");
  leaveToMenu();
});
$("btn-lobby-leave").addEventListener("click", () => leaveToMenu());

$("btn-rematch").addEventListener("click", () => socket.emit("rematch"));
$("btn-exit").addEventListener("click", () => leaveToMenu());

/* ============================================================
   Rendering
   ============================================================ */
function saveSession(code, playerId) {
  try {
    localStorage.setItem(LS_ROOM, code);
    localStorage.setItem(LS_PLAYER, playerId);
  } catch {}
}
function clearSession() {
  try {
    localStorage.removeItem(LS_ROOM);
    localStorage.removeItem(LS_PLAYER);
  } catch {}
}

function render(s) {
  state = s;

  if (!s || !s.you) {
    lastMatchId = null;
    hideGameOverlays();
    showScreen("menu");
    return;
  }
  saveSession(s.code, s.you.id);

  // New match started -> show the coin flip + your side.
  if (s.status === "playing" && s.matchId && s.matchId !== lastMatchId) {
    lastMatchId = s.matchId;
    showCoinIntro(s.you.role);
  }

  if (s.status === "lobby") {
    renderLobby(s);
  } else {
    renderGame(s);
  }
}

function showCoinIntro(role) {
  const overlay = $("coin-overlay");
  const coin = $("coin");
  const result = $("coin-result");
  overlay.classList.remove("hidden");
  result.textContent = "";

  coin.classList.remove("animate");
  void coin.offsetWidth;
  coin.classList.add("animate");

  setTimeout(() => {
    result.innerHTML = role === "emperor"
      ? 'You are <span class="gold">皇帝 · EMPEROR</span>'
      : 'You are <span class="slave">奴隷 · SLAVE</span>';
  }, 750);
  setTimeout(() => {
    overlay.classList.add("hidden");
  }, 2300);
}

function renderLobby(s) {
  showScreen("lobby");
  $("lobby-code").textContent = s.code;

  const players = [s.you, s.opponent];
  for (let i = 0; i < 2; i++) {
    const slot = $(`slot-${i}`);
    const nameEl = $(`slot${i}-name`);
    const roleEl = $(`slot${i}-role`);
    const statusEl = $(`slot${i}-status`);
    const p = players[i];
    if (p) {
      slot.classList.add("filled");
      nameEl.textContent = p.name + (p.id === s.you.id ? " (you)" : "");
      roleEl.textContent = p.role ? ROLE_META[p.role].label : "—";
      roleEl.className = "slot-badge " + (p.role || "");
      if (p.ready) {
        statusEl.textContent = "READY";
        statusEl.className = "slot-status ready";
      } else {
        statusEl.textContent = "not ready";
        statusEl.className = "slot-status";
      }
    } else {
      slot.classList.remove("filled");
      nameEl.textContent = "Waiting…";
      roleEl.textContent = "—";
      roleEl.className = "slot-badge";
      statusEl.textContent = "—";
      statusEl.className = "slot-status";
    }
  }

  const btn = $("btn-ready");
  btn.textContent = s.you.ready ? "CANCEL READY" : "READY";
  btn.disabled = false;

  let hint;
  if (!s.opponent) hint = "Waiting for a second player… share the invite link above.";
  else if (!s.opponent.connected) hint = "Opponent disconnected…";
  else if (s.you.ready && s.opponent.ready) hint = "Flipping the coin…";
  else if (s.you.ready) hint = "Waiting for opponent to ready up…";
  else hint = "Ready up when you're set.";
  $("lobby-hint").textContent = hint;
}

function renderGame(s) {
  showScreen("game");

  /* Top bar: big round number + leave */
  $("round-num").textContent = s.overtime ? "OT" : s.round;
  $("round-total").textContent = s.overtime ? "" : `/ ${s.maxRounds}`;
  $("overtime-pill").classList.toggle("hidden", !s.overtime);

  /* Opponent box */
  const opp = s.opponent;
  if (opp) {
    $("opp-role-badge").textContent = opp.role ? ROLE_META[opp.role].label : "—";
    $("opp-role-badge").className = "role-badge " + (opp.role || "");
    $("opp-name").textContent = opp.isBot ? `🤖 ${opp.name}` : opp.name;
    $("opp-chips").textContent = opp.chips;

    const chip = $("opp-status-chip");
    if (!opp.connected) { chip.textContent = "DISCONNECTED"; chip.className = "status-chip gone"; }
    else if (!opp.wagerSet) { chip.textContent = "choosing wager…"; chip.className = "status-chip"; }
    else if (!opp.cardPlayed) { chip.textContent = "choosing a card…"; chip.className = "status-chip"; }
    else { chip.textContent = "card placed"; chip.className = "status-chip locked"; }

    $("opp-bet-line").textContent = opp.wagerSet ? `WAGER ×${opp.bet}` : "—";
    renderOpponentHand(s);
  }

  /* Reveal zone */
  renderReveal(s);

  /* Your box */
  $("you-role-badge").textContent = ROLE_META[s.you.role].label;
  $("you-role-badge").className = "role-badge " + s.you.role;
  $("you-name").textContent = s.you.name + " (you)";
  $("you-chips").textContent = s.you.chips;

  const youChip = $("you-status-chip");
  if (s.you.cardPlayed) { youChip.textContent = "card placed"; youChip.className = "status-chip locked"; }
  else if (s.you.wagerSet) { youChip.textContent = "your turn"; youChip.className = "status-chip"; }
  else { youChip.textContent = "choose wager"; youChip.className = "status-chip"; }

  renderHand(s);
  renderWagerLine(s);
  renderWagerModal(s);
  renderWagerFlashes(s);
}

function renderOpponentHand(s) {
  const hand = $("opponent-hand");
  hand.innerHTML = "";
  const n = s.opponent?.handCount ?? 0;
  const center = (n - 1) / 2;
  const hovered = s.opponent?.hover ?? null;
  const dragged = s.opponent?.dragIndex ?? null;
  if (dragged == null) {
    oppDragFrom = null;
    hideOppDragEl();
  }
  for (let i = 0; i < n; i++) {
    const off = i - center;
    const rot = -off * 5;             // mirrored fan tilt (same angle as ours, flipped)
    const lift = -Math.abs(off) * 6;  // mirrored arc (same lift as ours, flipped)
    const z = 10 - Math.abs(off);
    // Mirror the index: the opponent's left is our right (across the table).
    const mirrored = n - 1 - i;
    const hov = hovered === mirrored ? " hovered" : "";
    const drag = dragged === mirrored ? " dragged-out" : "";
    hand.insertAdjacentHTML("beforeend",
      `<div class="card-slot${hov}${drag}" style="z-index:${z}"><div class="card-back" style="transform:translateY(${lift}px) rotate(${180 + rot}deg)">${backImgTag()}</div></div>`);
  }
}

// "×N" wager pop — only fires once both players have wagered (i.e. the modal is gone).
let prevBothWagered = false;
function flashWager(el, amount) {
  el.textContent = `×${amount}`;
  el.dataset.bet = amount; // drives color/size by bet magnitude
  el.classList.remove("show");
  void el.offsetWidth;
  el.classList.add("show");
}
function renderWagerFlashes(s) {
  const youSet = !!s.you.wagerSet;
  const oppSet = !!(s.opponent && s.opponent.wagerSet);
  const bothWagered = youSet && oppSet;
  if (bothWagered && !prevBothWagered) {
    flashWager($("you-wager-flash"), s.you.bet);
    if (oppSet) flashWager($("opp-wager-flash"), s.opponent.bet);
  }
  prevBothWagered = bothWagered;
}

let prevYouPlayed = false;
let prevOppPlayed = false;

function renderReveal(s) {
  const r = s.lastResult;
  const revealed = s.status === "playing" && r && r.round === s.round;
  const empSlot = $("reveal-emp");
  const slvSlot = $("reveal-slv");
  const mySlot = s.you.role === "emperor" ? empSlot : slvSlot;
  const oppSlot = s.you.role === "emperor" ? slvSlot : empSlot;

  if (revealed && r) {
    // First time seeing THIS reveal -> play zawa + animate banner
    const key = r.round + ":" + s.round + ":" + (r.winner || "draw");
    const isNew = key !== revealKey;
    revealKey = key;
    if (isNew && r.winner) playZawa(); // zawa only on a win/loss, not a draw

    empSlot.innerHTML = miniFaceHTML(r.empCard, r.winner === "slave" && r.special);
    slvSlot.innerHTML = miniFaceHTML(r.slaveCard, r.winner === "slave" && r.special);
    $("reveal-caption").textContent = r.winner
      ? `×${r.empBet} vs ×${r.slaveBet} · +${r.winAmount} pts`
      : `×${r.empBet} vs ×${r.slaveBet}`;
    showResultOverlay(s, r, isNew);
    prevYouPlayed = false;
    prevOppPlayed = false;
  } else {
    revealKey = null;
    $("reveal-caption").textContent = "";
    $("result-overlay").classList.add("hidden");

    // Your played card (face-down, empty until played)
    const myPlayed = !!s.you.cardPlayed;
    const myAnim = prevYouPlayed === false && myPlayed ? " place-anim" : "";
    mySlot.innerHTML = myPlayed
      ? `<div class="mini-card back${myAnim}">${backImgTag()}</div>`
      : `<div class="empty-slot"></div>`;
    prevYouPlayed = myPlayed;

    // Opponent's played card (face-down, empty until played)
    const oppPlayed = !!(s.opponent && s.opponent.cardPlayed);
    const oppAnim = prevOppPlayed === false && oppPlayed ? " place-anim" : "";
    oppSlot.innerHTML = oppPlayed
      ? `<div class="mini-card back${oppAnim}">${backImgTag()}</div>`
      : `<div class="empty-slot"></div>`;
    prevOppPlayed = oppPlayed;
  }

  // Match over overlay
  const mo = $("matchover-overlay");
  const rematchBtn = $("btn-rematch");
  if (s.status === "finished" || s.status === "aborted") {
    mo.classList.remove("hidden");
    let title, color, text;
    if (s.status === "finished") {
      const won = s.winnerRole === s.you.role;
      title = won ? "YOU WIN" : "YOU LOSE";
      color = won ? "var(--gold)" : "var(--red)";
      text = `${s.you.name} ${s.you.chips} pts  vs  ${s.opponent ? s.opponent.name : "?"} ${s.opponent ? s.opponent.chips : "?"} pts — decided on points.`;
    } else {
      title = "GAME OVER";
      color = "var(--muted)";
      text = "The match ended.";
    }
    // Both players must click rematch — show the waiting state.
    if (s.you.rematch) text += " Waiting for opponent…";
    else if (s.opponent && s.opponent.rematch) text += " Opponent wants a rematch!";
    rematchBtn.disabled = !!s.you.rematch;
    rematchBtn.textContent = s.you.rematch ? "WAITING…" : "REMATCH";
    $("matchover-title").textContent = title;
    $("matchover-title").style.color = color;
    $("matchover-text").textContent = text;
  } else {
    mo.classList.add("hidden");
    rematchBtn.disabled = false;
    rematchBtn.textContent = "REMATCH";
  }
}

function showResultOverlay(s, r, isNew) {
  const overlay = $("result-overlay");
  const title = $("result-title");
  const kicker = $("result-kicker");
  const text = $("result-text");

  overlay.classList.remove("hidden");

  let t, cls, k;
  if (!r.winner) {
    t = "DRAW"; cls = "draw"; k = "市民 vs 市民";
  } else if (r.special) {
    t = r.winner === s.you.role ? "SPECIAL WIN" : "SPECIAL LOSS";
    cls = "special"; k = "奴隷 SLAYS 皇帝";
  } else if (r.winner === s.you.role) {
    t = "YOU WIN"; cls = "win-emperor"; k = "ROUND WON";
  } else {
    t = "YOU LOSE"; cls = "win-slave"; k = "ROUND LOST";
  }
  title.textContent = t;
  title.className = "result-title " + cls;
  kicker.textContent = k;
  text.textContent = r.winner ? `${r.text} — ${r.chipMessage}` : r.chipMessage;

  if (isNew) {
    overlay.style.animation = "none";
    void overlay.offsetWidth;
    overlay.style.animation = "";
  }
}

function renderHand(s) {
  const hand = $("your-hand");
  const key = s.you.hand.join(",");
  hand.classList.toggle("inactive", !canPlayCard(s));
  if (key === lastHandKey) return; // unchanged order — skip rebuild (no blink)
  lastHandKey = key;
  hand.innerHTML = "";

  const cards = s.you.hand;
  const n = cards.length;
  cards.forEach((card, i) => {
    const fan = fanTransform(i, n);
    const z = zIndexFor(i, n);
    hand.insertAdjacentHTML(
      "beforeend",
      `<div class="card-slot" data-index="${i}" data-fan="${fan}" style="transform:${fan};z-index:${z}">${cardHTML(card, {})}</div>`
    );
  });
}

function renderWagerLine(s) {
  const el = $("you-wager-line");
  el.textContent = s.you.wagerSet ? `WAGER ×${s.you.bet}` : "—";
}

function renderWagerModal(s) {
  const playing = s.status === "playing";
  const oppWagered = !!(s.opponent && s.opponent.wagerSet);
  const bothWagered = s.you.wagerSet && oppWagered;

  // Auto-open at the start of a fresh round.
  if (playing && !s.you.wagerSet && !s.you.cardPlayed && !wagerModalOpen) {
    wagerModalOpen = true;
  }
  // Close once both players have wagered (or the round moved on).
  if (bothWagered || s.you.cardPlayed || !playing) wagerModalOpen = false;

  const show = playing && wagerModalOpen;
  $("wager-overlay").classList.toggle("hidden", !show);
  if (!show) return;

  $("wager-kicker").textContent = s.overtime ? "OVERTIME" : `ROUND ${s.round} / ${s.maxRounds}`;

  // I've wagered but the opponent hasn't -> waiting state.
  if (s.you.wagerSet && !oppWagered) {
    $("wager-title").textContent = "WAGER LOCKED";
    $("wager-sub").textContent = `×${s.you.bet} — waiting for opponent…`;
    $("wager-options").innerHTML = "";
    $("btn-wager-confirm").classList.add("hidden");
    return;
  }

  // Choosing state.
  $("wager-title").textContent = "PLACE YOUR WAGER";
  $("wager-sub").textContent = "Emperor wins ×1 · Slave wins ×5";
  $("btn-wager-confirm").classList.remove("hidden");
  if (pendingWager == null) pendingWager = 5;

  const box = $("wager-options");
  box.innerHTML = "";
  BET_PRESETS.forEach((amount) => {
    const sel = pendingWager === amount;
    box.insertAdjacentHTML("beforeend",
      `<button class="wager-opt${sel ? " selected" : ""}" data-amount="${amount}">${amount}</button>`);
  });
}

/* ============================================================
   Socket wiring
   ============================================================ */
socket.on("state", render);

// Lightweight opponent-hover / drag updates (no full re-render, so our hand stays smooth).
socket.on("opponentHover", (data) => {
  const hand = $("opponent-hand");
  const idx = data?.index;
  const n = hand.querySelectorAll(".card-slot").length;
  hand.querySelectorAll(".card-slot").forEach((slot, i) => {
    slot.classList.toggle("hovered", idx != null && i === (n - 1 - idx));
  });
});

socket.on("opponentDrag", (data) => {
  const hand = $("opponent-hand");
  const idx = data?.index;
  const n = hand.querySelectorAll(".card-slot").length;
  hand.querySelectorAll(".card-slot").forEach((slot, i) => {
    slot.classList.toggle("dragged-out", idx != null && i === (n - 1 - idx));
  });
  if (idx != null) {
    oppDragFrom = idx;
    ensureOppDragEl();
  } else {
    oppDragFrom = null;
    clearOppReorderShift();
    hideOppDragEl();
  }
});

socket.on("opponentDragMove", (data) => {
  const fx = Number(data?.fx);
  const fy = Number(data?.fy);
  if (!Number.isFinite(fx) || !Number.isFinite(fy)) return;
  updateOppDragEl(fx, fy);
  if (oppDragFrom != null && Number.isInteger(Number(data?.to))) {
    applyOppReorderShift(oppDragFrom, Number(data.to));
  }
});

// Shift the opponent's card-backs to make room, mirroring their own make-room shift.
function oppSlots() {
  return [...$("opponent-hand").querySelectorAll(".card-slot")];
}
function oppStep() {
  const cb = document.querySelector("#opponent-hand .card-back");
  return (cb ? cb.offsetWidth : 100) + 4;
}
function applyOppReorderShift(from, to) {
  const slots = oppSlots();
  const n = slots.length;
  const mFrom = n - 1 - from; // mirrored source index
  const mTo = n - 1 - to;     // mirrored target index
  const step = oppStep();
  slots.forEach((slot, i) => {
    let shift = 0;
    if (mTo < mFrom && mTo <= i && i < mFrom) shift = step;
    else if (mTo > mFrom && mFrom < i && i <= mTo) shift = -step;
    slot.style.transform = shift ? `translateX(${shift}px)` : "";
  });
}
function clearOppReorderShift() {
  oppSlots().forEach((slot) => { slot.style.transform = ""; });
}

// Floating card-back that mirrors the opponent's live drag.
function ensureOppDragEl() {
  if (!oppDragEl) {
    const sample = document.querySelector("#opponent-hand .card-back");
    const tmp = document.createElement("div");
    tmp.innerHTML = `<div class="card-back opp-drag-float">${backImgTag()}</div>`;
    oppDragEl = tmp.firstElementChild;
    if (sample) {
      const cs = getComputedStyle(sample);
      oppDragEl.style.width = sample.offsetWidth + "px";
      oppDragEl.style.height = sample.offsetHeight + "px";
      oppDragEl.style.borderRadius = cs.borderRadius;
    }
    oppDragEl.classList.add("hidden"); // hidden until it has a position
    document.body.appendChild(oppDragEl);
  }
  return oppDragEl;
}

function hideOppDragEl() {
  if (oppDragEl) oppDragEl.classList.add("hidden");
}

function updateOppDragEl(fx, fy) {
  const el = ensureOppDragEl();
  // Mirror across the table (180°): map the sender's normalized table-relative coords
  // onto our own screen, flipped, so it works regardless of each screen's size.
  const p = unDragNorm(fx, fy);
  el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) scale(1.06) rotate(180deg)`;
  el.classList.remove("hidden"); // show only once positioned (no corner teleport)
}

socket.on("error", (data) => {
  const msg = data?.message || "Error";
  toast(msg);
  $("menu-error").textContent = msg;
  // A failed auto-rejoin means the saved session is stale.
  if (/no longer exists|could not rejoin/i.test(msg)) clearSession();
});

socket.on("roomClosed", (data) => {
  clearSession();
  lastMatchId = null;
  hideGameOverlays();
  showScreen("menu");
  if (!selfLeft) {
    toast(data?.reason === "opponent_left" ? "Opponent left the room" : "Room closed");
  }
  selfLeft = false;
});

socket.on("connect", () => {
  const urlCode = codeFromURL();
  const savedRoom = localStorage.getItem(LS_ROOM);
  const pid = localStorage.getItem(LS_PLAYER);
  const name = nameFromLS();

  // Refreshing the exact room we're already in -> rejoin in place.
  if (urlCode && savedRoom && savedRoom === urlCode && pid) {
    socket.emit("rejoin", { code: urlCode, playerId: pid });
  }
  // Opening an invite link -> join that room (URL intent wins over stale sessions).
  else if (urlCode && name) {
    socket.emit("joinRoom", { code: urlCode, name });
  }
  // No URL code -> resume a saved in-progress session.
  else if (savedRoom && pid) {
    socket.emit("rejoin", { code: savedRoom, playerId: pid });
  }
});

socket.on("connect_error", () => {
  toast("Connection error — is the server running?");
});

/* ---------- Join-by-link: read room code from BASE/CODE or ?room=CODE ---------- */
function codeFromURL() {
  try {
    const prefix = (BASE || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = location.pathname.match(new RegExp("^" + prefix + "/([A-Z0-9]{5})/?$", "i"));
    if (m) return m[1].toUpperCase();
    const q = new URLSearchParams(location.search).get("room");
    if (q) return q.toUpperCase().replace(/[^A-Z0-9]/g, "");
  } catch {}
  return null;
}

const urlCode = codeFromURL();
if (urlCode) {
  $("code-input").value = urlCode;
  if (!nameFromLS()) {
    $("menu-info").textContent = `Joining room ${urlCode} — enter your name to join.`;
    $("name-input").focus();
  }
}

loadAuth();
