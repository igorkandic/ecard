import { io } from "socket.io-client";

const s = io("https://riftbound.rs", { path: "/ecard/socket.io", transports: ["websocket", "polling"], reconnection: false });
const t = setTimeout(() => { console.error("TIMEOUT"); process.exit(1); }, 10000);
s.on("connect", () => {
  clearTimeout(t);
  console.log("SOCKET.IO CONNECTED OK");
  s.disconnect();
  process.exit(0);
});
s.on("connect_error", (e) => {
  clearTimeout(t);
  console.error("connect_error:", e.message);
  process.exit(1);
});
