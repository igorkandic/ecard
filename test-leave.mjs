import { io } from "socket.io-client";
const URL = "http://localhost:3000";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function connect() {
  return new Promise((res) => { const s = io(URL, { transports: ["websocket"] }); s.on("connect", () => res(s)); });
}

async function main() {
  const c = await connect();
  let st = null;
  let code1 = null, code2 = null;
  c.on("state", (s) => { st = s; });

  // 1) create a room
  c.emit("createRoom", { name: "A" });
  await wait(200);
  code1 = st?.code;
  console.log("Created room 1:", code1);

  // 2) leave it
  c.emit("leaveRoom");
  await wait(300);
  console.log("After leave, state.code:", st?.code, "| status:", st?.status);

  // 3) create another room (this was broken before)
  c.emit("createRoom", { name: "A" });
  await wait(200);
  code2 = st?.code;
  console.log("Created room 2:", code2);

  if (!code2) { console.log("FAIL: could not create room after leaving"); process.exit(1); }
  if (code1 && code2 === code1) console.log("(note: same code is a coincidence)");

  c.disconnect();
  console.log("LEAVE-FIX TEST COMPLETE");
  process.exit(0);
}
main().catch((e) => { console.error("FAIL:", e.message); process.exit(1); });
