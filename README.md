# Grid Clash ⚔️

Real-time multiplayer **territory duel** built with **Node.js + Socket.IO**.
Two players fight over a 16×16 grid — capture tiles, hold them, and swallow
your opponent's territory before the clock runs out.

## How to play

### Option A – run directly
1. `npm install && npm start` → open http://localhost:3000
   (port taken? `PORT=3111 npm start`)
2. One player clicks **New room** → becomes the **host 👑**, a big room code
   banner appears with an invite-link copy button.
3. The opponent enters the code (or opens the invite link) → lands in the
   room immediately.
4. Both click **Ready** → the host's **▶ Start game** button lights up.
5. Host clicks Start → 3‑2‑1‑GO, a 60-second match begins. After the match,
   both click “I'm in for a rematch” and the host starts the next round.

### Option B – run in Docker
```bash
docker build -t grid-clash .
docker run -d --name grid-clash -p 3111:3000 grid-clash
# open http://localhost:3111
```

### Rules

- **One click stamps a 5-tile star ★** – the clicked tile (core, 12 defence)
  plus its four neighbours (arms, 8 defence). Nothing spreads on its own:
  the board only changes when someone clicks.
- **Reinforce:** clicking your own tiles adds **+12 defence** (cap 60).
  Spamming a hotspot digs it in – visible as a brighter, glowing tile.
- **Attack:** clicking enemy tiles strikes the whole star: every enemy tile
  covered loses **−12 defence**. Fresh tiles (≤ 12) flip in one strike;
  a fully reinforced star (60) takes five. Broken tiles repaint at power 8,
  so deep strikes need follow-up clicks to hold ground.
- Hover shows the star preview: **white = claim/reinforce**,
  **red = solid enemy tile that needs several strikes**.
- Most tiles when the timer hits 0 wins. Disconnect = forfeit.
- After the match both click **“I'm in for a rematch”**, the host starts
  the next round.

## Visual design

- Server-authoritative snapshots (10×/s); the client **eases tile power**
  between snapshots, so borders melt and glow instead of jumping.
- Rounded glowing tiles, click ripples, hover capture-cursor, animated
  3‑2‑1‑GO overlay, lead-highlighted player cards, pulsing last-10s timer.
- Animated mini-grid in the lobby, drifting ambient background glow.
- Room link in the URL hash (`#ABCDE`) — reload rejoins automatically.

## Architecture

- `server.js` — authoritative game server: rooms, lobby, countdown,
  fixed-timestep simulation tick (10 Hz), state broadcast (10×/s),
  disconnect handling.
- `public/` — zero-build client: HTML + CSS + vanilla JS canvas renderer.
  The client only renders snapshots and sends `move` events, so game state
  can never drift between players.

### Socket.IO protocol

| Event      | Direction       | Payload                    |
|------------|-----------------|----------------------------|
| `join`     | client → server | `{ code, name }` + ack     |
| `ready`    | client → server | –                          |
| `start`    | client → server | – (host only, needs 2 ready) |
| `move`     | client → server | `{ r, c }`                 |
| `rematch`  | client → server | – (re-readies for the next round) |
| `state`    | server → client | per-player snapshot (grid, scores, players + host/isMe flags, timer) |

## Tuning

Game feel lives in constants at the top of `server.js`
(`CLICK_POWER`, `ARM_POWER`, `ATTACK_FOOTHOLD`, `MAX_POWER`,
`MATCH_SECONDS`, …).

## Tests

`npm test` runs a deterministic simulation test of the attack/hold mechanic
(`unit-attack.mjs`).
