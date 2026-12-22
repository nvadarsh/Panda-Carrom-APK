'use strict';

const CONSTANTS = {
  BOARD_SIZE: 600,
  BORDER: 44,
  MIN: 44,
  MAX: 556,
  CENTER: 300,
  COIN_R: 12.5,
  STRIKER_R: 16.5,
  POCKET_R: 25,
  POCKET_SINK_DIST: 24.5,
  COIN_MASS: 1.0,
  STRIKER_MASS: 1.85,
  COIN_RESTITUTION: 0.90,
  WALL_RESTITUTION: 0.78,
  FIXED_DT: 1 / 120,
  FRICTION_PER_FRAME: 0.9855,
  STOP_SPEED: 8.5,
  MAX_SHOT_SPEED: 1120,
  MIN_SHOT_SPEED: 90,
  BASE_MIN_X: 114,
  BASE_MAX_X: 486,
  BASELINE_OFFSET: 92, // distance from edge (bottom = 508, top = 92)
  MAX_SIM_STEPS: 120 * 9
};

const POCKETS = [
  { x: CONSTANTS.MIN + 6, y: CONSTANTS.MIN + 6 },
  { x: CONSTANTS.MAX - 6, y: CONSTANTS.MIN + 6 },
  { x: CONSTANTS.MIN + 6, y: CONSTANTS.MAX - 6 },
  { x: CONSTANTS.MAX - 6, y: CONSTANTS.MAX - 6 }
];

function createInitialCoins() {
  const { CENTER, COIN_R } = CONSTANTS;
  const coins = [];
  let id = 1;
  // Queen at center
  coins.push({ id: id++, type: 'queen', x: CENTER, y: CENTER, vx: 0, vy: 0, r: COIN_R, m: CONSTANTS.COIN_MASS, pocketed: false });
  // Inner ring of 6 alternating white/black
  const d1 = COIN_R * 2 + 1.0;
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    coins.push({
      id: id++,
      type: i % 2 === 0 ? 'white' : 'black',
      x: CENTER + Math.cos(a) * d1,
      y: CENTER + Math.sin(a) * d1,
      vx: 0, vy: 0, r: COIN_R, m: CONSTANTS.COIN_MASS, pocketed: false
    });
  }
  // Outer ring of 12 (6 radial + 6 mid)
  const d2 = d1 * 2 - 0.5;
  const dMid = d1 * Math.sqrt(3) + 0.6;
  for (let i = 0; i < 6; i++) {
    const a1 = (i * Math.PI) / 3;
    const a2 = a1 + Math.PI / 6;
    coins.push({
      id: id++,
      type: i % 2 === 0 ? 'white' : 'black',
      x: CENTER + Math.cos(a1) * d2,
      y: CENTER + Math.sin(a1) * d2,
      vx: 0, vy: 0, r: COIN_R, m: CONSTANTS.COIN_MASS, pocketed: false
    });
    coins.push({
      id: id++,
      type: i % 2 === 0 ? 'black' : 'white',
      x: CENTER + Math.cos(a2) * dMid,
      y: CENTER + Math.sin(a2) * dMid,
      vx: 0, vy: 0, r: COIN_R, m: CONSTANTS.COIN_MASS, pocketed: false
    });
  }
  return coins;
}

function getBaselineCoords(seatSide) {
  // seatSide: 0 = bottom (white), 1 = top (black), 2 = right (white 2v2), 3 = left (black 2v2)
  const { BASELINE_OFFSET, BOARD_SIZE } = CONSTANTS;
  if (seatSide === 0) return { axis: 'x', fixed: BOARD_SIZE - BASELINE_OFFSET };
  if (seatSide === 1) return { axis: 'x', fixed: BASELINE_OFFSET };
  if (seatSide === 2) return { axis: 'y', fixed: BOARD_SIZE - BASELINE_OFFSET };
  return { axis: 'y', fixed: BASELINE_OFFSET };
}

function isStrikerPlacementValid(coins, x, y, seatSide) {
  const { STRIKER_R, BASE_MIN_X, BASE_MAX_X, MIN, MAX } = CONSTANTS;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  const bl = getBaselineCoords(seatSide);
  if (bl.axis === 'x') {
    if (x < BASE_MIN_X || x > BASE_MAX_X) return false;
    if (Math.abs(y - bl.fixed) > 2) return false;
  } else {
    if (y < BASE_MIN_X || y > BASE_MAX_X) return false;
    if (Math.abs(x - bl.fixed) > 2) return false;
  }
  if (x - STRIKER_R < MIN || x + STRIKER_R > MAX || y - STRIKER_R < MIN || y + STRIKER_R > MAX) return false;
  for (const c of coins) {
    if (c.pocketed) continue;
    const dx = x - c.x, dy = y - c.y;
    const minD = STRIKER_R + c.r + 0.5;
    if (dx * dx + dy * dy < minD * minD) return false;
  }
  return true;
}

function findSpotNearCenter(coins, r) {
  const { CENTER, MIN, MAX } = CONSTANTS;
  const isFree = (tx, ty) => {
    if (tx - r < MIN + 8 || tx + r > MAX - 8 || ty - r < MIN + 8 || ty + r > MAX - 8) return false;
    return coins.every(c => c.pocketed || Math.hypot(c.x - tx, c.y - ty) >= c.r + r + 1.5);
  };
  if (isFree(CENTER, CENTER)) return { x: CENTER, y: CENTER };
  for (let dist = r * 2 + 2; dist < 180; dist += 5) {
    for (let i = 0; i < 24; i++) {
      const a = (i * Math.PI * 2) / 24;
      const tx = CENTER + Math.cos(a) * dist;
      const ty = CENTER + Math.sin(a) * dist;
      if (isFree(tx, ty)) return { x: tx, y: ty };
    }
  }
  return { x: CENTER, y: CENTER };
}

function simulateShot(coinsInput, strikerPos, vx, vy) {
  // Deep copy coins
  const coins = coinsInput.map(c => ({ ...c, vx: 0, vy: 0 }));
  const striker = {
    id: 0, type: 'striker',
    x: strikerPos.x, y: strikerPos.y,
    vx, vy, r: CONSTANTS.STRIKER_R, m: CONSTANTS.STRIKER_MASS, pocketed: false
  };
  const bodies = [striker, ...coins.filter(c => !c.pocketed)];
  const pocketedThisShot = [];
  const { MIN, MAX, FIXED_DT, FRICTION_PER_FRAME, STOP_SPEED, COIN_RESTITUTION, WALL_RESTITUTION, POCKET_SINK_DIST } = CONSTANTS;

  const dampFactor = Math.pow(FRICTION_PER_FRAME, FIXED_DT * 60);
  let steps = 0;
  while (steps < CONSTANTS.MAX_SIM_STEPS) {
    steps++;
    let moving = false;

    for (const b of bodies) {
      if (b.pocketed) continue;
      b.x += b.vx * FIXED_DT;
      b.y += b.vy * FIXED_DT;
      b.vx *= dampFactor;
      b.vy *= dampFactor;
      const sp = Math.hypot(b.vx, b.vy);
      if (sp < STOP_SPEED) {
        b.vx = 0; b.vy = 0;
      } else {
        moving = true;
      }
      // Pocket check
      for (const p of POCKETS) {
        if (Math.hypot(b.x - p.x, b.y - p.y) <= POCKET_SINK_DIST) {
          b.pocketed = true;
          b.vx = 0; b.vy = 0;
          pocketedThisShot.push({ id: b.id, type: b.type });
          break;
        }
      }
      if (b.pocketed) continue;
      // Wall rebound
      if (b.x - b.r < MIN) { b.x = MIN + b.r; b.vx = Math.abs(b.vx) * WALL_RESTITUTION; }
      else if (b.x + b.r > MAX) { b.x = MAX - b.r; b.vx = -Math.abs(b.vx) * WALL_RESTITUTION; }
      if (b.y - b.r < MIN) { b.y = MIN + b.r; b.vy = Math.abs(b.vy) * WALL_RESTITUTION; }
      else if (b.y + b.r > MAX) { b.y = MAX - b.r; b.vy = -Math.abs(b.vy) * WALL_RESTITUTION; }
    }

    // Sub-stepped collision relaxation
    for (let iter = 0; iter < 3; iter++) {
      for (let i = 0; i < bodies.length; i++) {
        const a = bodies[i];
        if (a.pocketed) continue;
        for (let j = i + 1; j < bodies.length; j++) {
          const b = bodies[j];
          if (b.pocketed) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const minDist = a.r + b.r;
          const distSq = dx * dx + dy * dy;
          if (distSq < minDist * minDist && distSq > 1e-8) {
            const dist = Math.sqrt(distSq);
            const nx = dx / dist, ny = dy / dist;
            const overlap = minDist - dist;
            const invA = 1 / a.m, invB = 1 / b.m;
            const invSum = invA + invB;
            a.x -= nx * overlap * (invA / invSum);
            a.y -= ny * overlap * (invA / invSum);
            b.x += nx * overlap * (invB / invSum);
            b.y += ny * overlap * (invB / invSum);

            const rvx = b.vx - a.vx;
            const rvy = b.vy - a.vy;
            const vn = rvx * nx + rvy * ny;
            if (vn < 0) {
              const jImp = (-(1 + COIN_RESTITUTION) * vn) / invSum;
              a.vx -= jImp * invA * nx;
              a.vy -= jImp * invA * ny;
              b.vx += jImp * invB * nx;
              b.vy += jImp * invB * ny;
            }
          }
        }
      }
    }

    if (!moving) break;
  }

  // Round to 3 decimals for compact deterministic sync
  for (const c of coins) {
    c.x = Math.round(c.x * 1000) / 1000;
    c.y = Math.round(c.y * 1000) / 1000;
    c.vx = 0; c.vy = 0;
  }

  return { coins, pocketedThisShot };
}

module.exports = {
  CONSTANTS,
  POCKETS,
  createInitialCoins,
  getBaselineCoords,
  isStrikerPlacementValid,
  findSpotNearCenter,
  simulateShot
};
