import { writeFile, mkdir } from "fs/promises";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dest = join(__dirname, "public", "sounds");
await mkdir(dest, { recursive: true });

const url = "https://e-card-kaiji.netlify.app/static/media/zawa.64e04ad4.wav";
const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } });
if (!res.ok) { console.log("FAIL", res.status); process.exit(1); }
const buf = Buffer.from(await res.arrayBuffer());
await writeFile(join(dest, "zawa.wav"), buf);
console.log("zawa.wav ->", buf.length, "bytes");
