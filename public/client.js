/* Grid Clash client – smooth canvas renderer over server snapshots. */
const socket = io();

const $ = (id) => document.getElementById(id);
const lobbyEl = $('lobby');
const gameEl = $('game');
const canvas = $('board');
const ctx = canvas.getContext('2d');

const COLORS = {
  0: { rgb: [56, 189, 248], css: '#38bdf8' },
  1: { rgb: [251, 146, 60], css: '#fb923c' },
};

let state = null;          // last server snapshot
let mySlot = null;
let view = null;           // animated render state: owner/power per cell
let hover = null;          // hovered cell {r,c}
let ripples = [];          // click ripples
let shownCountdown = null; // for re-triggering the pop animation

// ------------------------------------------------------------------ lobby
function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += chars[(Math.random() * chars.length) | 0];
  return s;
}

$('newroom').addEventListener('click', () => {
  $('code').value = randomCode();
  join();
});
$('join').addEventListener('click', join);
$('code').addEventListener('keydown', (e) => e.key === 'Enter' && join());
$('name').value = localStorage.getItem('gc-name') || '';

function join() {
  const name = $('name').value.trim() || 'Player';
  const code = $('code').value.trim().toUpperCase();
  if (!code) return showError('Enter a room code or click "New room".');
  localStorage.setItem('gc-name', name);
  socket.emit('join', { code, name }, (res) => {
    if (res?.error) showError(res.error);
    else {
      showError('');
      history.replaceState(null, '', '#' + code);
    }
  });
}

function showError(msg) { $('error').textContent = msg; }

$('ready').addEventListener('click', () => {
  socket.emit(state?.state === 'finished' ? 'rematch' : 'ready');
});
$('start').addEventListener('click', () => socket.emit('start'));
$('rematch').addEventListener('click', () => {
  socket.emit('rematch');
});
function copyInvite(btn) {
  navigator.clipboard?.writeText(location.href).then(() => {
    const el = btn.querySelector('span');
    const old = el.textContent;
    el.textContent = 'copied!';
    setTimeout(() => (el.textContent = old), 1200);
  }).catch(() => { /* ignore */ });
}
$('copy').addEventListener('click', () => copyInvite($('copy')));
$('copy2').addEventListener('click', () => copyInvite($('copy2')));

// ------------------------------------------------------------------ board
function cellFromEvent(e) {
  const rect = canvas.getBoundingClientRect();
  const w = state.grid.w, h = state.grid.h;
  const c = Math.floor(((e.clientX - rect.left) / rect.width) * w);
  const r = Math.floor(((e.clientY - rect.top) / rect.height) * h);
  return r >= 0 && r < h && c >= 0 && c < w ? { r, c } : null;
}

// same 5-cell star as the server: centre + orthogonal arms, clipped
function starCells(r, c) {
  const out = [{ r, c }];
  for (const [dr, dc] of [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ]) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr >= 0 && nr < state.grid.h && nc >= 0 && nc < state.grid.w)
      out.push({ r: nr, c: nc });
  }
  return out;
}

canvas.addEventListener('pointerdown', (e) => {
  if (!state || state.state !== 'playing') return;
  const cell = cellFromEvent(e);
  if (!cell) return;
  socket.emit('move', cell);
  for (const s of starCells(cell.r, cell.c)) {
    const { owner } = parseCell(state.cells[s.r][s.c]);
    const hit = owner !== null && owner !== mySlot; // attacking an enemy tile
    ripples.push({ ...s, t: performance.now(), hit, center: s.r === cell.r && s.c === cell.c });
  }
});
canvas.addEventListener('pointermove', (e) => (hover = cellFromEvent(e)));
canvas.addEventListener('pointerleave', () => (hover = null));

function parseCell(s) {
  return { owner: s[0] === 'n' ? null : Number(s[0]), power: Number(s.slice(1)) };
}

function syncView() {
  const { w, h } = state.grid;
  if (!view || view.w !== w || view.h !== h) {
    view = {
      w, h,
      owner: Array.from({ length: h }, () => new Array(w).fill(null)),
      power: Array.from({ length: h }, () => new Float32Array(w)),
      target: Array.from({ length: h }, () => new Float32Array(w)),
    };
  }
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const { owner, power } = parseCell(state.cells[r][c]);
      view.owner[r][c] = owner;
      view.target[r][c] = power;
    }
  }
}

function roundRect(x, y, w, h, rad) {
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function draw(now) {
  if (!state?.cells || !view) return;
  const { w, h } = state.grid;
  const size = canvas.width / w;

  // background
  const bg = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
  bg.addColorStop(0, '#0a101f');
  bg.addColorStop(1, '#0b1326');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      // ease displayed power towards the server value
      const target = view.target[r][c];
      const cur = view.power[r][c];
      view.power[r][c] = cur + (target - cur) * 0.22;
      const power = view.power[r][c];
      const owner = view.owner[r][c];
      const x = c * size, y = r * size;

      if (owner !== null) {
        const [cr, cg, cb] = COLORS[owner].rgb;
        const a = 0.18 + Math.min(power / 40, 1) * 0.72;
        ctx.fillStyle = `rgba(${cr},${cg},${cb},${a})`;
        roundRect(x + 1.5, y + 1.5, size - 3, size - 3, 4);
        ctx.fill();

        // hot core glow on strong tiles
        if (power > 18) {
          const glow = Math.min((power - 18) / 42, 1);
          const g = ctx.createRadialGradient(
            x + size / 2, y + size / 2, size * 0.1,
            x + size / 2, y + size / 2, size * 0.55
          );
          g.addColorStop(0, `rgba(255,255,255,${0.14 * glow})`);
          g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g;
          ctx.fillRect(x, y, size, size);
        }
      }

      ctx.strokeStyle = 'rgba(126,139,176,0.08)';
      ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
    }
  }

  // hover: star-shaped placement preview (white = claim/reinforce, red = strike)
  if (hover && state.state === 'playing') {
    for (const s of starCells(hover.r, hover.c)) {
      const { owner, power } = parseCell(state.cells[s.r][s.c]);
      const oneShot = owner === null || owner === mySlot || power <= 12;
      const color = oneShot ? 'rgba(255,255,255,0.8)' : 'rgba(248,113,113,0.85)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      roundRect(s.c * size + 2, s.r * size + 2, size - 4, size - 4, 5);
      ctx.stroke();
      ctx.fillStyle = oneShot ? 'rgba(255,255,255,0.07)' : 'rgba(248,113,113,0.08)';
      ctx.fill();
      ctx.lineWidth = 1;
    }
  }

  // click ripples
  ripples = ripples.filter((rp) => now - rp.t < 450);
  for (const rp of ripples) {
    const p = (now - rp.t) / 450;
    ctx.strokeStyle = rp.hit
      ? `rgba(248,113,113,${0.85 * (1 - p)})`
      : `rgba(255,255,255,${0.55 * (1 - p)})`;
    ctx.lineWidth = rp.hit ? 3 : 2;
    ctx.beginPath();
    const grow = rp.center ? 0.25 : 0.15;
    ctx.arc(rp.c * size + size / 2, rp.r * size + size / 2, size * (grow + p * 0.6), 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1;
  }
}

requestAnimationFrame(function loop(now) {
  draw(now);
  drawHero(now);
  requestAnimationFrame(loop);
});

// tiny animated grid in the lobby hero
const hero = $('hero-canvas');
const hctx = hero.getContext('2d');
function drawHero(now) {
  if (lobbyEl.classList.contains('hidden')) return;
  const n = 6, s = hero.width / n;
  hctx.fillStyle = '#0a101f';
  hctx.fillRect(0, 0, hero.width, hero.height);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const wave = Math.sin(now / 600 + (r + c) / 2);
      const a = Math.max(0, wave) * 0.7;
      hctx.fillStyle = wave > 0.15
        ? `rgba(56,189,248,${a})`
        : wave < -0.15 ? `rgba(251,146,60,${-wave * 0.5})` : 'rgba(126,139,176,0.08)';
      hctx.fillRect(c * s + 1, r * s + 1, s - 2, s - 2);
    }
  }
}

// ------------------------------------------------------------------ HUD / state
function render() {
  if (!state) return;
  const joined = state.players.some((p) => p.isMe);
  lobbyEl.classList.toggle('hidden', joined);
  gameEl.classList.toggle('hidden', !joined);
  if (!joined) return;

  mySlot = state.players.find((p) => p.isMe)?.slot ?? null;
  syncView();

  $('room-code').textContent = 'ROOM ' + state.code;
  $('status').textContent =
    state.state === 'playing' ? 'Match in progress' :
    state.state === 'countdown' ? 'Get ready…' :
    state.state === 'finished' ? 'Match over' : 'Waiting for players';

  const bySlot = { 0: null, 1: null };
  state.players.forEach((p) => { if (p.slot !== null) bySlot[p.slot] = p; });
  $('name0').textContent = bySlot[0]?.name ?? 'waiting…';
  $('name1').textContent = bySlot[1]?.name ?? 'waiting…';
  $('av0').textContent = (bySlot[0]?.name ?? '?')[0].toUpperCase();
  $('av1').textContent = (bySlot[1]?.name ?? '?')[0].toUpperCase();
  $('score0').textContent = state.scores[0];
  $('score1').textContent = state.scores[1];
  $('card0').classList.toggle('lead', state.scores[0] > state.scores[1]);
  $('card1').classList.toggle('lead', state.scores[1] > state.scores[0]);

  const timer = $('timer');
  timer.textContent = state.timeLeft;
  timer.classList.toggle('low', state.state === 'playing' && state.timeLeft <= 10);
  const total = Math.max(1, state.scores[0] + state.scores[1]);
  $('barfill').style.width = ((state.scores[0] / total) * 100) + '%';

  renderChips();
  renderReadyBtn();
  renderOverlay();
}

function renderChips() {
  const chips = state.players.map((p) => {
    const cls = ['chip', p.slot !== null ? 'p' + p.slot : '', p.ready ? 'ready' : '', p.connected ? '' : 'off', p.isMe ? 'me' : '', p.host ? 'host' : ''].join(' ');
    const label = (p.host ? '<span class="crown">👑</span> ' : '') + esc(p.name) + (p.isMe ? ' (you)' : '') + (p.ready ? ' ✓' : '');
    return `<span class="${cls}">${label}</span>`;
  });
  while (chips.length < 2) chips.push('<span class="chip">empty slot</span>');
  $('players').innerHTML = chips.join('');
}

function renderReadyBtn() {
  const inLobby = state.state === 'lobby' || state.state === 'finished';
  const me = state.players.find((p) => p.isMe);
  const opponent = state.players.find((p) => p.slot !== null && !p.isMe && p.connected);

  const readyBtn = $('ready');
  readyBtn.classList.toggle('hidden', !inLobby);
  readyBtn.disabled = Boolean(me?.ready);
  readyBtn.textContent = state.state === 'finished' ? "I'm in for a rematch" : 'Ready';
  if (me?.ready) {
    readyBtn.textContent = state.state === 'finished' ? 'Waiting for host… ✓' : 'Ready ✓';
  }

  // Start button: visible to the host, enabled when both players are ready
  const start = $('start');
  const bothReady =
    state.players.filter((p) => p.slot !== null && p.ready && p.connected).length >= 2;
  start.classList.toggle('hidden', !inLobby || !me?.host);
  start.disabled = !bothReady;
  start.innerHTML = bothReady
    ? '▶ Start game'
    : !opponent
      ? '⏳ Waiting for opponent…'
      : "⏳ Waiting for opponent's ready…";
}

function renderOverlay() {
  const overlay = $('overlay');
  const count = $('overlay-count');
  const otext = $('overlay-text');
  const rematch = $('rematch');
  const banner = $('room-banner');

  banner.classList.toggle('hidden', state.state !== 'lobby');
  if (state.state === 'lobby') {
    overlay.classList.remove('hidden');
    count.classList.add('hidden');
    otext.innerHTML = '';
    rematch.classList.add('hidden');
    $('rb-code').textContent = state.code;
    const joined = state.players.filter((p) => p.slot !== null).length;
    const wait = $('rb-wait');
    if (joined < 2) {
      wait.className = 'rb-wait';
      wait.innerHTML = 'Waiting for your opponent to join with this code<span class="dots"><i>.</i><i>.</i><i>.</i></span>';
    } else {
      const readyN = state.players.filter((p) => p.slot !== null && p.ready).length;
      wait.className = 'rb-wait full';
      wait.textContent = readyN >= 2
        ? 'Both players ready — the host can start the match!'
        : `Players joined. Waiting for ready (${readyN}/2)…`;
    }
    return;
  }

  if (state.state === 'countdown') {
    overlay.classList.remove('hidden');
    otext.innerHTML = '';
    rematch.classList.add('hidden');
    count.classList.remove('hidden');
    const label = state.countdown > 0 ? String(state.countdown) : 'GO!';
    count.classList.toggle('go', label === 'GO!');
    if (shownCountdown !== label) {
      shownCountdown = label;
      count.textContent = label;
      count.style.animation = 'none';
      void count.offsetWidth; // restart CSS animation
      count.style.animation = '';
    }
  } else {
    count.classList.add('hidden');
    shownCountdown = null;
    if (state.state === 'finished') {
      overlay.classList.remove('hidden');
      otext.innerHTML = winnerText();
      const me = state.players.find((p) => p.isMe);
      rematch.classList.toggle('hidden', !(me && me.slot !== null) || me.ready);
    } else {
      overlay.classList.add('hidden');
    }
  }
}

function winnerText() {
  const names = { 0: $('name0').textContent, 1: $('name1').textContent };
  const score = `<div class="sub">${state.scores[0]} : ${state.scores[1]} tiles</div>`;
  if (state.winner === null) return `DRAW${score}`;
  const color = COLORS[state.winner].css;
  const me = state.players.find((p) => p.isMe);
  const who = me && me.slot === state.winner
    ? 'YOU WIN'
    : `${esc(names[state.winner] || 'OPPONENT')} WINS`;
  return `<span style="color:${color};text-shadow:0 0 30px ${color}">${who}</span>${score}`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

socket.on('state', (s) => {
  const fresh = !state || s.round !== state.round || s.state !== state.state;
  state = s;
  if (fresh && (s.state === 'countdown' || s.state === 'lobby')) {
    // new round: snap animated power to server values
    syncView();
    for (let r = 0; r < view.h; r++) view.power[r].set(view.target[r]);
  }
  render();
});

socket.on('connect', () => {
  const code = location.hash.slice(1);
  if (code) {
    $('code').value = code;
    join();
  }
});
