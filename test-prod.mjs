import { io } from "socket.io-client";

const URL = "https://riftbound.rs";
const OPTS = { path: "/ecard/socket.io", transports: ["websocket"], reconnection: false };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function connect() {
  return new Promise((res, rej) => {
    const s = io(URL, OPTS);
    s.on("connect", () => res(s));
    s.on("connect_error", rej);
  });
}

async function main() {
  const a = await connect();
  const b = await connect();
  let stateA = null, stateB = null;
  a.on("state", (s) => { stateA = s; });
  b.on("state", (s) => { stateB = s; });

  a.emit("createRoom", { name: "ProdTest" });
  await wait(300);
  const code = stateA?.code;
  if (!code) throw new Error("no room code");

  b.emit("joinRoom", { code, name: "ProdTest2" });
  await wait(300);
  if (stateB?.you?.name !== "ProdTest2") throw new Error("join failed");

  console.log("MULTIPLAYER OK — room", code, "| A role:", stateA.you.role, "| B role:", stateB.you.role);
  a.disconnect(); b.disconnect();
  process.exit(0);
}
main().catch((e) => { console.error("FAIL:", e.message); process.exit(1); });
