# E·CARD — Kaiji

A real-time, multiplayer browser version of **E-Card** (Eカード) from *Kaiji* — the psychological duel between the **Emperor** (皇帝), the **Citizens** (市民), and the **Slave** (奴隷).

Built with **Node.js + Express + Socket.IO** (single process, no database — rooms live in memory).

---

## The game

- A **coin flip** decides who starts as Emperor; there's no side selection.
- Two players: the **Emperor side** holds `1× Emperor + 4× Citizen`; the **Slave side** holds `1× Slave + 4× Citizen`.
- **12 rounds** — you play **6 as Emperor and 6 as Slave** (sides swap every 3 rounds). Each round both players **wager**, then play a card and reveal simultaneously.
- Hierarchy:
  - **皇帝 Emperor** beats **市民 Citizen**
  - **市民 Citizen** beats **奴隷 Slave**
  - **奴隷 Slave** beats **皇帝 Emperor** (a *SPECIAL* win — the only way the Slave side can score)
  - **市民 vs 市民** is a draw — the round keeps going (play another card) until an Emperor/Slave is played
- **Points:** both players start at **0**. The **Emperor** wins **+1× their wager**; the **Slave** catching the Emperor wins **+5× their wager**. A draw just discards both citizens and the round continues.
- **Winning the match:** most points after 12 rounds (sudden-death overtime if tied).
- **Bot mode:** play solo against a bot that picks random cards and wagers.
- **Controls:** both players choose a wager in the modal (it closes once both have picked); then tap a card or drag it onto the table to play it. Each player's wager flashes as a bold red **×N** when locked in. The hand fans out and cards pop up on hover.

> Faithful to the source material: the Slave is the underdog whose entire game hinges on catching the Emperor — the tension is in the timing, the bluffs, and the size of your wager.

---

## Run locally

Requirements: **Node.js 18+**.

```bash
cd ecard-kaiji
npm install
npm start
```

Open **http://localhost:3000**.

- **Multiplayer:** open a second tab (or another device on the same network), **CREATE ROOM** in one, then tap **SHARE** — on phones this opens the native share sheet ("Do you want to play E-Card (Kaiji) with me?" + the room link); on desktop it copies the link. Opening the link (`http://localhost:3000/CODE`) auto-joins the room. You can also type the 5-letter code manually.
- **Solo:** click **PLAY VS BOT**.
- Your name is saved in the browser and remembered on your next visit.
- Change the port with `PORT=8080 npm start` (Linux/macOS) or `$env:PORT=8080; npm start` (PowerShell).

---

## Hosting on your VPS + domain

The app is a single Node process that serves both the frontend and the WebSocket game traffic, so hosting is simple.

### 1. Get the code on the server

```bash
git clone <your-repo> /opt/ecard-kaiji   # or scp the folder
cd /opt/ecard-kaiji
npm install --omit=dev
```

### 2. Run it (recommended: systemd + pm2)

Install pm2 (or use a plain systemd unit):

```bash
npm install -g pm2
pm2 start server.js --name ecard -- --env PORT=3000
pm2 save
pm2 startup   # follow the printed command to enable on boot
```

### 3. Point your domain at it (nginx reverse proxy)

Add an nginx server block. It proxies both HTTP **and** WebSocket (the `Upgrade` headers) to the Node app:

```nginx
server {
    listen 80;
    server_name ecard.yourdomain.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Then enable it and get a free TLS cert:

```bash
sudo ln -s /etc/nginx/sites-available/ecard /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d ecard.yourdomain.com
```

Done — players visit **https://ecard.yourdomain.com**, create a room, and tap **SHARE** (native share sheet on mobile, link copy on desktop) to invite — opening `https://ecard.yourdomain.com/CODE` auto-joins the room.

> **Note:** the Web Share API (native share sheet) requires HTTPS on a real domain, which the certbot step above provides — it already works on `localhost` for testing.

---

## Card artwork

The game ships with anime-style card art. To swap in your own, replace these files in [`public/cards/`](public/cards/README.txt):

```
public/cards/emperor.jpg   # 皇帝
public/cards/slave.jpg     # 奴隷
public/cards/citizen.jpg   # 市民
public/cards/back.jpg      # card back
```

Portrait ~2:3 ratio works best. If a file is missing, the app automatically falls back to the kanji design. See [`public/cards/README.txt`](public/cards/README.txt) for details.

---

## Project layout

```
ecard-kaiji/
├── server.js           # Express + Socket.IO server, game logic, bot opponent
├── public/
│   ├── index.html      # UI shell
│   ├── style.css       # Kaiji-themed styling (responsive / mobile)
│   ├── app.js          # client-side socket logic + rendering
│   └── cards/          # optional drop-in card artwork (emperor/slave/citizen/back.png)
├── test-game.mjs       # two-client multiplayer end-to-end simulation
├── test-bot.mjs        # bot-mode end-to-end simulation
└── package.json
```

## Notes

- Rooms are held in memory and are cleaned up automatically when both players leave or a player abandons the match. For a public deployment with many concurrent rooms you may later add Redis or a shared store, but it isn't required to get started.
- A player who drops their connection mid-game has a 60-second grace window to rejoin (refresh the page and it auto-reconnects via the saved session).
