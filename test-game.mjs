import { io } from "socket.io-client";

const URL = "http://localhost:3000";
const log = (...a) => console.log(...a);

function connectClient() {
  return new Promise((resolve) => {
    const s = io(URL, { transports: ["websocket"] });
    s.on("connect", () => resolve(s));
  });
}

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitUntil(pred, timeout) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeout) throw new Error("waitUntil timeout");
    await wait(50);
  }
}

async function main() {
  const host = await connectClient();
  const guest = await connectClient();

  let hostState = null;
  let guestState = null;
  host.on("state", (s) => { hostState = s; });
  guest.on("state", (s) => { guestState = s; });
  host.on("error", (d) => log("HOST ERROR:", d.message));
  guest.on("error", (d) => log("GUEST ERROR:", d.message));

  host.emit("createRoom", { name: "Kaiji", side: "emperor" });
  await wait(200);
  const code = hostState?.code;
  if (!code) throw new Error("No room code");
  log("Room:", code, "| host role:", hostState.you.role);

  guest.emit("joinRoom", { code, name: "Kazutaka" });
  await wait(200);
  log("Guest role:", guestState.you.role);

  host.emit("toggleReady");
  guest.emit("toggleReady");
  await waitUntil(() => hostState.status === "playing", 3000);
  const hostRole0 = hostState.you.role;
  log("Playing. host hand:", hostState.you.hand.length, "| host starts as:", hostRole0, "| guest:", guestState.you.role);
  if (hostRole0 === guestState.you.role) throw new Error("Roles must be opposite after coin flip");

  for (let r = 1; r <= 12; r++) {
    await waitUntil(() => hostState.status === "playing" && hostState.round === r, 5000);
    if (r === 4) {
      log("Round 4: sides swapped -> host now:", hostState.you.role, "(was", hostRole0 + ")");
      if (hostState.you.role === hostRole0) throw new Error("Side swap failed");
    }
    log(`--- Round ${r} (host=${hostState.you.role}) ---`);

    // Both players wager.
    host.emit("setBet", { amount: 5 });
    guest.emit("setBet", { amount: 5 });
    await waitUntil(() => hostState.you.wagerSet && guestState.you.wagerSet, 2000);

    const hCard = hostState.you.hand.find((c) => c !== "citizen");
    const gCard = guestState.you.hand.find((c) => c !== "citizen");
    host.emit("playCard", { card: hCard });
    await wait(100);
    guest.emit("playCard", { card: gCard });

    await waitUntil(() => hostState.lastResult && hostState.lastResult.round === r, 5000);
    const rl = hostState.lastResult;
    log(`  ${rl.empCard} vs ${rl.slaveCard} -> ${rl.winner || "draw"} (pot ${rl.pot}) | chips ${hostState.you.chips}/${guestState.you.chips}`);

    await waitUntil(() => hostState.status === "finished" || (hostState.status === "playing" && hostState.round === r + 1), 8000);
    if (hostState.status === "finished") break;
  }

  log("\nFINAL:", hostState.status, "winnerRole:", hostState.winnerRole,
      "| chips:", hostState.you.chips, "/", guestState.you.chips);

  // Resolve overtime (sudden death) if the match is still tied after 12 rounds.
  let guard = 0;
  while (hostState.status === "playing" && guard++ < 10) {
    const r = hostState.round;
    log(`Overtime round ${r} ...`);
    host.emit("setBet", { amount: 1 });
    guest.emit("setBet", { amount: 1 });
    await waitUntil(() => hostState.you.wagerSet && guestState.you.wagerSet, 2000);
    host.emit("playCard", { card: hostState.you.hand.find((c) => c !== "citizen") });
    guest.emit("playCard", { card: guestState.you.hand.find((c) => c !== "citizen") });
    await waitUntil(() => (hostState.lastResult && hostState.lastResult.round === r) || hostState.status === "finished", 5000);
    await waitUntil(() => hostState.status === "finished" || hostState.round === r + 1, 8000);
  }
  log("After overtime:", hostState.status, "winnerRole:", hostState.winnerRole,
      "| chips:", hostState.you.chips, "/", guestState.you.chips);

  host.emit("rematch");
  await wait(300);
  log("After host-only rematch: status=", hostState.status, "(should still be finished)");
  if (hostState.status !== "finished") throw new Error("Rematch should wait for both players");

  guest.emit("rematch");
  await waitUntil(() => hostState.status === "playing", 3000);
  log("After both rematch: status=", hostState.status, "roles=", hostState.you.role, "/", guestState.you.role);

  host.disconnect();
  guest.disconnect();
  log("TEST COMPLETE");
  process.exit(0);
}

main().catch((e) => { console.error("TEST FAILED:", e.message); process.exit(1); });
