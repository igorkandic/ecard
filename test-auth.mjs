import { createHmac } from "crypto";

const SECRET = "dev-insecure-secret";
const BASE = "http://localhost:3000";

function sign(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}

const cookie = `ecard_session=${sign({ sub: "alice" })}`;

const lb = await (await fetch(BASE + "/leaderboard")).json();
console.log("LEADERBOARD (expect alice 3.0, carol 2, bob 0.33):");
for (const u of lb.leaderboard) {
  console.log(`  ${u.name}: ${u.wins}W/${u.losses}L ratio=${u.ratio} games=${u.games}`);
}

const hist = await (await fetch(BASE + "/history", { headers: { cookie } })).json();
console.log("\nHISTORY for alice (expect 3 matches, newest first):");
for (const m of hist.history) {
  console.log(`  ${m.id} vs ${m.opponents.join(", ") || "?"} -> ${m.won ? "WIN" : "LOSS"} (${m.score} pts) ranked=${m.ranked}`);
}

// Sanity: unauthenticated history should 401
const unauth = await fetch(BASE + "/history");
console.log("\nunauth /history status (expect 401):", unauth.status);

const bad = await fetch(BASE + "/history", { headers: { cookie: "ecard_session=bad.token" } });
console.log("bad-token /history status (expect 401):", bad.status);
