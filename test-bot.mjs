import { io } from "socket.io-client";

const URL = "http://localhost:3000";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred, timeout) {
  const s = Date.now();
  while (!pred()) { if (Date.now() - s > timeout) throw new Error("timeout"); await wait(50); }
}
function connect() {
  return new Promise((res) => { const s = io(URL, { transports: ["websocket"] }); s.on("connect", () => res(s)); });
}

async function main() {
  const c = await connect();
  let st = null;
  c.on("state", (s) => { st = s; });
  c.on("error", (d) => console.log("ERR:", d.message));

  c.emit("createRoom", { name: "Solo", bot: true });
  await waitUntil(() => st && st.status === "playing", 3000);
  console.log("Bot game. my role:", st.you.role, "| opp:", st.opponent.name, st.opponent.role);

  // Human wagers, then plays.
  c.emit("setBet", { amount: 5 });
  await waitUntil(() => st.you.wagerSet, 4000);
  console.log("My wager set. bot wagerSet:", st.opponent.wagerSet);

  const card = st.you.hand.find((c) => c !== "citizen");
  c.emit("playCard", { card });
  await waitUntil(() => st.lastResult && st.lastResult.round === st.round, 5000);
  console.log("Round result:", st.lastResult.empCard, "vs", st.lastResult.slaveCard,
    "-> winner:", st.lastResult.winner, "pot:", st.lastResult.pot,
    "| chips me:", st.you.chips, "bot:", st.opponent.chips);

  // Advance to round 2 and confirm the bot plays again
  await waitUntil(() => st.round === 2, 8000);
  console.log("Advanced to round", st.round, "| my hand:", st.you.hand.length, "bot hand:", st.opponent.handCount);
  c.emit("setBet", { amount: 3 });
  await waitUntil(() => st.you.wagerSet, 4000);
  console.log("Round 2 wager set.");

  c.disconnect();
  console.log("BOT TEST COMPLETE");
  process.exit(0);
}

main().catch((e) => { console.error("BOT TEST FAILED:", e.message); process.exit(1); });
