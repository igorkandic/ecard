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
  const a = await connect(), b = await connect();
  let as = null, bs = null;
  a.on("state", (s) => { as = s; });
  b.on("state", (s) => { bs = s; });

  a.emit("createRoom", { name: "A" });
  await wait(200);
  b.emit("joinRoom", { code: as.code, name: "B" });
  await wait(200);
  a.emit("toggleReady"); b.emit("toggleReady");
  await waitUntil(() => as.status === "playing", 3000);
  console.log("Roles: A=", as.you.role, "B=", bs.you.role);

  a.emit("setBet", { amount: 5 });
  b.emit("setBet", { amount: 5 });
  await waitUntil(() => as.you.wagerSet && bs.you.wagerSet, 2000);

  // 1) Both play citizens -> draw
  const aCit = as.you.hand.find((c) => c === "citizen");
  const bCit = bs.you.hand.find((c) => c === "citizen");
  a.emit("playCard", { card: aCit });
  b.emit("playCard", { card: bCit });
  await waitUntil(() => as.lastResult && as.lastResult.round === as.round, 5000);
  console.log("Play 1:", as.lastResult.empCard, "vs", as.lastResult.slaveCard, "-> winner:", as.lastResult.winner);
  if (as.lastResult.winner !== null) throw new Error("expected a draw");

  // Wait for the round to continue (cards reset, same wager)
  await waitUntil(() => !as.you.cardPlayed, 5000);
  console.log("Round continued. A hand:", as.you.hand.length, "| wager still set:", as.you.wagerSet);

  // 2) Both play their special card -> decisive
  const aSpec = as.you.hand.find((c) => c !== "citizen");
  const bSpec = bs.you.hand.find((c) => c !== "citizen");
  a.emit("playCard", { card: aSpec });
  b.emit("playCard", { card: bSpec });
  await waitUntil(() => as.lastResult && as.lastResult.round === as.round && as.lastResult.winner, 5000);
  console.log("Play 2:", as.lastResult.empCard, "vs", as.lastResult.slaveCard, "-> winner:", as.lastResult.winner,
    "| chips A:", as.you.chips, "B:", bs.you.chips);

  a.disconnect(); b.disconnect();
  console.log("DRAW-CONTINUES TEST COMPLETE");
  process.exit(0);
}
main().catch((e) => { console.error("FAIL:", e.message); process.exit(1); });
