import { io } from "socket.io-client";
import { createHmac } from "crypto";

const URL = "http://localhost:3000";
const SECRET = "dev-insecure-secret";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred, timeout) {
  const s = Date.now();
  while (!pred()) { if (Date.now() - s > timeout) throw new Error("waitUntil timeout"); await wait(50); }
}
function cookieFor(sub) {
  const data = Buffer.from(JSON.stringify({ sub })).toString("base64url");
  const sig = createHmac("sha256", SECRET).update(data).digest("base64url");
  return `ecard_session=${data}.${sig}`;
}
function connect(cookie) {
  return new Promise((res) => {
    const s = io(URL, { transports: ["websocket"], extraHeaders: { cookie } });
    s.on("connect", () => res(s));
  });
}

async function main() {
  const host = await connect(cookieFor("alice"));
  const guest = await connect(cookieFor("bob"));
  let hs = null, gs = null;
  host.on("state", (s) => { hs = s; });
  guest.on("state", (s) => { gs = s; });

  host.emit("createRoom", { name: "ignored" });
  await waitUntil(() => hs && hs.code, 3000);
  const code = hs.code;
  console.log("Room:", code, "| host name from cookie:", hs.you.name, "| loggedIn:", hs.you.loggedIn);
  if (hs.you.name !== "Alice") throw new Error("socket cookie -> user lookup failed (host)");

  guest.emit("joinRoom", { code, name: "ignored" });
  await waitUntil(() => gs && gs.you.name === "Bob", 3000);
  console.log("guest name from cookie:", gs.you.name, "| loggedIn:", gs.you.loggedIn);

  host.emit("toggleReady");
  guest.emit("toggleReady");
  await waitUntil(() => hs.status === "playing", 3000);

  // Play a full match (12 rounds + overtime) to trigger finishMatch -> recordMatch.
  while (hs.status === "playing") {
    const r = hs.round;
    await waitUntil(() => hs.you.wagerSet === false || hs.status !== "playing", 5000);
    if (hs.status !== "playing") break;
    host.emit("setBet", { amount: 5 });
    guest.emit("setBet", { amount: 5 });
    await waitUntil(() => hs.you.wagerSet && gs.you.wagerSet, 2000);
    host.emit("playCard", { card: hs.you.hand.find((c) => c !== "citizen") });
    guest.emit("playCard", { card: gs.you.hand.find((c) => c !== "citizen") });
    await waitUntil(() => (hs.lastResult && hs.lastResult.round === r) || hs.status !== "playing", 6000);
    await waitUntil(() => hs.status !== "playing" || hs.round !== r, 10000);
  }
  console.log("Match finished:", hs.status, "winnerRole:", hs.winnerRole, "| chips", hs.you.chips, "/", gs.you.chips);
  await wait(300);

  // Verify persistence via HTTP.
  const lb = await (await fetch(URL + "/leaderboard")).json();
  console.log("\nLEADERBOARD (expect Alice + Bob, one win / one loss):");
  for (const u of lb.leaderboard) console.log(`  ${u.name}: ${u.wins}W/${u.losses}L ratio=${u.ratio}`);

  const hist = await (await fetch(URL + "/history", { headers: { cookie: cookieFor("alice") } })).json();
  console.log("\nHISTORY for alice (expect 1 ranked match):");
  for (const m of hist.history) console.log(`  vs ${m.opponents.join(", ")} -> ${m.won ? "WIN" : "LOSS"} ranked=${m.ranked}`);

  if (lb.leaderboard.length !== 2) throw new Error("Leaderboard should have exactly 2 players");
  if (hist.history.length !== 1 || !hist.history[0].ranked) throw new Error("History should have exactly 1 ranked match");

  host.disconnect(); guest.disconnect();
  console.log("\nRANKED TEST COMPLETE");
  setTimeout(() => process.exit(0), 120);
}
main().catch((e) => { console.error("RANKED TEST FAILED:", e.message); process.exit(1); });
