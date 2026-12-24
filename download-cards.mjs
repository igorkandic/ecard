import { writeFile } from "fs/promises";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dest = join(__dirname, "public", "cards");

const base = "https://e-card-kaiji.netlify.app/static/media";
const files = [
  ["emperor.468e393b.jpg", "emperor.jpg"],
  ["slave.cdf638fd.jpg", "slave.jpg"],
  ["citizen.095ee3dc.jpg", "citizen.jpg"],
  ["back.7eac01d7.jpg", "back.jpg"],
];

for (const [src, name] of files) {
  try {
    const res = await fetch(`${base}/${src}`, {
      headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    });
    if (!res.ok) {
      console.log(`FAIL ${name}: HTTP ${res.status}`);
      continue;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    await writeFile(join(dest, name), buf);
    console.log(`${name} -> ${buf.length} bytes`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
