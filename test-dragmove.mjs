import { io } from "socket.io-client";

const URL = "http://localhost:3000";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function connect() {
  return new Promise((res) => { const s = io(URL, { transports: ["websocket"] }); s.on("connect", () => res(s)); });
}

async function main() {
  const a = await connect();
  const b = await connect();
  let stateA = null;
  let gotMove = null;
  a.on("state", (s) => { stateA = s; });
  b.on("opponentDragMove", (d) => { gotMove = d; });

  a.emit("createRoom", { name: "A" });
  await wait(150);
  const code = stateA?.code;
  b.emit("joinRoom", { code, name: "B" });
  await wait(150);
  a.emit("toggleReady");
  b.emit("toggleReady");
  // wait for playing
  for (let i = 0; i < 50 && stateA?.status !== "playing"; i++) await wait(100);
  if (stateA?.status !== "playing") { console.error("never started"); process.exit(1); }

  a.emit("dragCard", { index: 2 });
  await wait(50);
  a.emit("dragMove", { fx: 0.25, fy: 0.4 });
  await wait(100);
  console.log("opponentDragMove received:", JSON.stringify(gotMove));
  if (!gotMove || gotMove.fx !== 0.25 || gotMove.fy !== 0.4) { console.error("FAIL: wrong forwarding"); process.exit(1); }
  console.log("FORWARDING OK");
  a.disconnect(); b.disconnect();
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
