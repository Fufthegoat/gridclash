import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';

// ---------------------------------------------------------------------------
// Grid Clash – server-authoritative multiplayer territory duel
// ---------------------------------------------------------------------------

const PORT = process.env.PORT || 3000;
const GRID_W = 16;
const GRID_H = 16;
const MATCH_SECONDS = 60;
const TICK_MS = 100;

// Click combat constants – there is no autonomous spreading, every change
// on the board is caused by a player's click (a 5-cell star: centre + arms).
const CLICK_POWER = 12;        // defence granted to the star centre / damage per strike
const ARM_POWER = 8;           // defence of the four star arms (weaker than the core)
const ATTACK_FOOTHOLD = 8;     // power of an enemy cell when its defence breaks
const MAX_POWER = 60;          // power cap per cell
const START_CORNERS = true;    // each player starts with a home corner

const COLORS = ['#38bdf8', '#fb923c']; // blue / orange

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

/** @type {Map<string, Room>} */
const rooms = new Map();

function makeCell() {
  return { owner: null, power: 0 };
}

function roomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += chars[(Math.random() * chars.length) | 0];
  return s;
}

class Room {
  constructor(id) {
    this.id = id;
    this.cells = Array.from({ length: GRID_H }, () =>
      Array.from({ length: GRID_W }, makeCell)
    );
    /** @type {Array<{id:string,name:string,slot:number|null,ready:boolean,connected:boolean}>} */
    this.players = [];
    this.hostId = null; // first player to join created the room
    this.state = 'lobby'; // lobby | countdown | playing | finished
    this.countdown = 0;
    this.timeLeft = MATCH_SECONDS;
    this.round = 0;
    this.winner = null; // slot index or null (draw)
    this.scores = [0, 0]; // cells owned at match end
    this.lastTick = 0;
    this.emptySince = 0; // gc marker for rooms nobody is connected to
  }

  playerById(id) {
    return this.players.find((p) => p.id === id);
  }

  addPlayer(socket, name) {
    const taken = new Set(this.players.map((p) => p.slot).filter((s) => s !== null));
    const slot = taken.has(0) ? (taken.has(1) ? null : 1) : 0;
    const player = {
      id: socket.id,
      name: String(name || '').trim().slice(0, 20) || 'Player',
      slot,
      ready: false,
      connected: true,
    };
    this.players.push(player);
    if (!this.hostId) this.hostId = player.id;
    return player;
  }

  homeCells(slot) {
    // bottom-left for slot 0, top-right for slot 1
    const cells = [];
    if (slot === 0) {
      cells.push([GRID_H - 1, 0], [GRID_H - 1, 1], [GRID_H - 2, 0]);
    } else {
      cells.push([0, GRID_W - 1], [0, GRID_W - 2], [1, GRID_W - 1]);
    }
    return cells;
  }

  seedStart() {
    for (const c of this.cells.flat()) {
      c.owner = null;
      c.power = 0;
    }
    if (START_CORNERS) {
      for (const p of this.players) {
        if (p.slot === null) continue;
        for (const [r, col] of this.homeCells(p.slot)) {
          this.cells[r][col].owner = p.slot;
          this.cells[r][col].power = CLICK_POWER;
        }
      }
    }
  }

  startCountdown() {
    if (this.state !== 'lobby' && this.state !== 'finished') return;
    const playing = this.players.filter((p) => p.slot !== null && p.connected);
    if (playing.length < 2) return;
    this.players.forEach((p) => (p.ready = false));
    this.seedStart();
    this.state = 'countdown';
    this.countdown = 3;
    this.timeLeft = MATCH_SECONDS;
    this.winner = null;
    this.scores = [0, 0];
    this.round += 1;
    this.emitState();
    const timer = setInterval(() => {
      this.countdown -= 1;
      if (this.countdown <= 0) {
        clearInterval(timer);
        this.state = 'playing';
        this.lastTick = Date.now();
      }
      this.emitState();
    }, 1000);
  }

  tick(dt) {
    // Nothing changes on its own - score is recomputed from clicks only,
    // the tick just runs the clock and detects the end of the match.
    const counts = [0, 0];
    for (const row of this.cells) for (const cell of row) if (cell.owner !== null) counts[cell.owner]++;
    this.scores = counts;

    this.timeLeft -= dt;
    const disconnected = this.players.filter((p) => p.slot !== null && !p.connected).length;
    if (this.timeLeft <= 0 || disconnected > 0) {
      this.state = 'finished';
      if (disconnected > 0) {
        const stay = this.players.find((p) => p.slot !== null && p.connected);
        this.winner = stay ? stay.slot : null;
      } else {
        this.winner = counts[0] === counts[1] ? null : counts[0] > counts[1] ? 0 : 1;
      }
      this.emitState();
    }
  }

  // Cells covered by one click: the centre plus its four orthogonal
  // neighbours - a 5-cell star, clipped at the board edge.
  starCells(r, c) {
    const out = [{ r, c, isCenter: true }];
    for (const [dr, dc] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ]) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < GRID_H && nc >= 0 && nc < GRID_W)
        out.push({ r: nr, c: nc, isCenter: false });
    }
    return out;
  }

  handleMove(player, r, c) {
    if (this.state !== 'playing' || player.slot === null) return;
    if (r < 0 || r >= GRID_H || c < 0 || c >= GRID_W) return;
    for (const { r: rr, c: cc, isCenter } of this.starCells(r, c)) {
      const cell = this.cells[rr][cc];
      if (cell.owner === null) {
        // claim empty ground: strong core, softer arms
        cell.owner = player.slot;
        cell.power = isCenter ? CLICK_POWER : ARM_POWER;
      } else if (cell.owner === player.slot) {
        // reinforce your own tile - spamming a hotspot digs it in
        cell.power = Math.min(MAX_POWER, cell.power + CLICK_POWER);
      } else {
        // strike an enemy tile: chip its defence, break through at zero
        cell.power -= CLICK_POWER;
        if (cell.power <= 0) {
          cell.owner = player.slot;
          cell.power = ATTACK_FOOTHOLD;
        }
      }
    }
    this.scores = [0, 0];
    for (const row of this.cells) for (const cell of row) if (cell.owner !== null) this.scores[cell.owner]++;
  }

  totalPlayers() {
    return this.players.length;
  }

  slotName(slot) {
    const p = this.players.find((pl) => pl.slot === slot);
    return p ? p.name : null;
  }

  publicState(playerId) {
    const me = this.playerById(playerId);
    return {
      code: this.id,
      state: this.state,
      grid: { w: GRID_W, h: GRID_H },
      matchSeconds: MATCH_SECONDS,
      countdown: this.countdown,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      scores: this.scores,
      winner: this.winner,
      round: this.round,
      colors: COLORS,
      players: this.players.map((p) => ({
        name: p.name,
        slot: p.slot,
        ready: p.ready,
        connected: p.connected,
        host: p.id === this.hostId,
        isMe: p.id === playerId,
      })),
      canJoin: Boolean(me) || this.players.filter((p) => p.slot !== null).length < 2,
    };
  }

  cellSnapshot() {
    // compact: owner letter + rounded power
    return this.cells.map((row) =>
      row.map((c) => (c.owner === null ? `n${Math.round(c.power)}` : `${c.owner}${Math.round(c.power)}`))
    );
  }

  emitState() {
    for (const p of this.players) {
      io.to(p.id).emit('state', { ...this.publicState(p.id), cells: this.cellSnapshot() });
    }
  }
}

// Global simulation loop
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.state === 'playing') {
      const dt = (now - room.lastTick) / 1000;
      room.lastTick = now;
      room.tick(Math.min(dt, 0.5));
    }
    // garbage-collect rooms that nobody is connected to for 5 minutes
    if (room.players.some((p) => p.connected)) {
      room.emptySince = 0;
    } else {
      room.emptySince ||= now;
      if (now - room.emptySince > 5 * 60 * 1000) rooms.delete(room.id);
    }
    if (room.players.length === 0) rooms.delete(room.id);
  }
}, TICK_MS);

io.on('connection', (socket) => {
  socket.on('join', ({ code, name } = {}, ack) => {
    const id = String(code || '').trim().toUpperCase().slice(0, 5);
    if (!id) return ack?.({ error: 'Missing room code' });
    let room = rooms.get(id);
    if (!room) {
      room = new Room(id);
      rooms.set(id, room);
    }
    let player = room.playerById(socket.id);
    if (!player) {
      const occupied = room.players.filter((p) => p.slot !== null).length;
      if (occupied >= 2 && (room.state === 'lobby' || room.state === 'finished')) {
        // allow replacing disconnected players in an idle room
        for (const gone of room.players.filter((p) => p.slot !== null && !p.connected)) {
          gone.slot = null;
          gone.ready = false;
        }
      }
      if (room.players.filter((p) => p.slot !== null).length >= 2) {
        return ack?.({ error: 'Room is full' });
      }
      player = room.addPlayer(socket, name);
    }
    socket.join(room.id);
    ack?.({ ok: true, code: room.id });
    room.emitState();
  });

  socket.on('ready', () => {
    const room = findRoom(socket);
    if (!room) return;
    const me = room.playerById(socket.id);
    if (!me || me.slot === null) return;
    me.ready = true;
    room.emitState();
  });

  // Only the room host can launch the match, and only when both players are ready.
  socket.on('start', () => {
    const room = findRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    const readyCount = room.players.filter((p) => p.slot !== null && p.ready && p.connected).length;
    if (readyCount < 2) return;
    room.startCountdown();
  });

  socket.on('move', ({ r, c } = {}) => {
    const room = findRoom(socket);
    if (!room) return;
    const me = room.playerById(socket.id);
    if (!me) return;
    room.handleMove(me, Number(r), Number(c));
  });

  socket.on('rematch', () => {
    const room = findRoom(socket);
    if (!room) return;
    const me = room.playerById(socket.id);
    if (!me || me.slot === null) return;
    me.ready = true;
    room.emitState();
  });

  socket.on('disconnect', () => {
    const room = findRoom(socket);
    if (!room) return;
    const me = room.playerById(socket.id);
    if (me) {
      me.connected = false;
      me.ready = false;
    }
    if (room.state === 'playing' || room.state === 'countdown') {
      if (room.hostId === me?.id) {
        const heir = room.players.find((p) => p.id !== me?.id && p.connected);
        room.hostId = heir ? heir.id : null;
      }
      room.emitState();
    } else {
      room.players = room.players.filter((p) => p.connected);
      if (room.players.length === 0) {
        rooms.delete(room.id);
      } else {
        if (!room.players.some((p) => p.id === room.hostId)) room.hostId = room.players[0].id;
        room.emitState();
      }
    }
  });
});

function findRoom(socket) {
  for (const id of socket.rooms) {
    const room = rooms.get(id);
    if (room) return room;
  }
  return null;
}

// Periodic state broadcast during a match (keeps clients in sync ~10x/s)
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.state === 'playing') room.emitState();
  }
}, 100);

if (!process.env.GC_NO_LISTEN) {
  server.listen(PORT, () => {
    console.log(`Grid Clash listening on http://localhost:${PORT} (rooms: ${roomCode()})`);
  });
}

export { Room, GRID_W, GRID_H, CLICK_POWER, ATTACK_FOOTHOLD };
