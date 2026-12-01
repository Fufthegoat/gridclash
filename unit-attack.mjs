/* Deterministic simulation test of the 5-cell star mechanic. */
process.env.GC_NO_LISTEN = '1';
const { Room } = await import('./server.js');

const room = new Room('UNIT');
room.players = [
  { id: 'a', name: 'A', slot: 0, ready: true, connected: true },
  { id: 'b', name: 'B', slot: 1, ready: true, connected: true },
];
room.seedStart();
room.state = 'playing';
room.timeLeft = 60;

const A = { id: 'a', slot: 0 };
const B = { id: 'b', slot: 1 };
let fails = 0;
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${label} ${extra}`);
  if (!cond) fails++;
};
const at = (r, c) => {
  const cell = room.cells[r][c];
  return { owner: cell.owner, power: +cell.power.toFixed(1) };
};

// 1. one click stamps a full star on empty ground
room.handleMove(A, 8, 8);
const star = [[8, 8], [7, 8], [9, 8], [8, 7], [8, 9]].map(([r, c]) => at(r, c));
check('one click captures 5 cells (star)', star.every((x) => x.owner === 0), JSON.stringify(star));
check('star centre is stronger than arms', at(8, 8).power === 12 && at(7, 8).power === 8);

// 2. star clipped at the corner captures 3 cells
room.handleMove(B, 0, 0);
check(
  'corner click captures 3 cells, no crash',
  at(0, 0).owner === 1 && at(0, 1).owner === 1 && at(1, 0).owner === 1
);

// 3. clicking your own star reinforces every covered tile (+12, cap 60)
for (let i = 0; i < 4; i++) room.handleMove(A, 8, 8); // 5 clicks total incl. the stamp
check('repeated clicks reinforce the whole star (centre caps at 60, arms climb too)',
  at(8, 8).power === 60 && at(7, 8).power === 56, `(centre ${at(8, 8).power}, arm ${at(7, 8).power})`);

// 4. enemy star strike: 1st strike only chips (60 -> 48), five break through
room.handleMove(B, 8, 8);
check('strike on reinforced star only chips defence (all -12)',
  at(8, 8).power === 48 && at(7, 8).owner === 0);
for (let i = 0; i < 4; i++) room.handleMove(B, 8, 8);
check('reinforced star falls after 5 strikes',
  at(8, 8).owner === 1 && at(8, 8).power === 8, JSON.stringify(at(8, 8)));

// 5. freshly captured tiles (12/8) flip in a single strike
room.handleMove(A, 4, 4);
room.handleMove(B, 3, 4); // enemy star centred on A's arm
check('fresh arm (8) repaints in one strike', at(3, 4).owner === 1);
check('fresh centre (12) repaints in one strike', at(4, 4).owner === 1);

// 5. nothing changes on its own – no spreading, no decay
const snap = JSON.stringify(room.cellSnapshot());
for (let t = 0; t < 100; t++) room.tick(0.1); // 10 simulated seconds
check('board is frozen between clicks (no virus spreading)', JSON.stringify(room.cellSnapshot()) === snap);

process.exit(fails ? 1 : 0);
