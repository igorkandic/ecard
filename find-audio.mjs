const base = "https://e-card-kaiji.netlify.app";
const chunks = ["/static/js/main.69fde9a0.chunk.js", "/static/js/1.29d41fa7.chunk.js"];
for (const c of chunks) {
  const res = await fetch(base + c, { headers: { "user-agent": "Mozilla/5.0" } });
  const js = await res.text();
  console.log(`\n=== ${c} (${js.length} chars) ===`);
  // find any media/audio references
  const re = /["'`]([^"'`]*(?:zawa|\.mp3|\.wav|\.ogg|\.m4a|\.aac|audio|Audio|sound|Sound)[^"'`]*)["'`]/g;
  const seen = new Set();
  for (const m of js.matchAll(re)) {
    if (!seen.has(m[1])) { seen.add(m[1]); console.log(m[1]); }
  }
  // also print any /static/media/ references
  const media = new Set();
  for (const m of js.matchAll(/["'`](\/static\/media\/[^"'`]+)["'`]/g)) media.add(m[1]);
  if (media.size) { console.log("-- static/media refs --"); for (const m of media) console.log(m); }
}
