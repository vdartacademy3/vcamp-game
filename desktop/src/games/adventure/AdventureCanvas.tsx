import React, { useEffect } from 'react';
import {
  AdventureGameState,
  Coin,
  Enemy,
  EnvironmentTheme,
  GiftBox,
  Obstacle,
  Platform,
  PlayerState,
  PowerUpItem,
  VIRTUAL_HEIGHT,
  VIRTUAL_WIDTH,
} from './adventureTypes';

interface AdventureCanvasProps {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  onCanvasClick?: () => void;
}

interface ThemePalette {
  skyTop: string;
  skyMid: string;
  skyBot: string;
  sun: string;
  farHill: string;
  nearHill: string;
  treeTop: string;
  treeAccent: string;
  decor: string;
}

const THEME_PALETTES: Record<EnvironmentTheme, ThemePalette> = {
  green_hills: {
    skyTop: '#38bdf8',
    skyMid: '#bae6fd',
    skyBot: '#fef9c3',
    sun: '#fde047',
    farHill: '#7dd3fc',
    nearHill: '#86efac',
    treeTop: '#22c55e',
    treeAccent: '#4ade80',
    decor: '#ffffff',
  },
  candy_world: {
    skyTop: '#f472b6',
    skyMid: '#fbcfe8',
    skyBot: '#fef3c7',
    sun: '#fef08a',
    farHill: '#f9a8d4',
    nearHill: '#a7f3d0',
    treeTop: '#fb7185',
    treeAccent: '#fda4af',
    decor: '#fde68a',
  },
  sunset_world: {
    skyTop: '#7c3aed',
    skyMid: '#fb7185',
    skyBot: '#fde047',
    sun: '#fbbf24',
    farHill: '#c084fc',
    nearHill: '#fdba74',
    treeTop: '#ea580c',
    treeAccent: '#fb923c',
    decor: '#fef08a',
  },
  cloud_world: {
    skyTop: '#0ea5e9',
    skyMid: '#e0f2fe',
    skyBot: '#ffffff',
    sun: '#fef9c3',
    farHill: '#bae6fd',
    nearHill: '#f1f5f9',
    treeTop: '#7dd3fc',
    treeAccent: '#ffffff',
    decor: '#38bdf8',
  },
  rainbow_world: {
    skyTop: '#818cf8',
    skyMid: '#e0e7ff',
    skyBot: '#fce7f3',
    sun: '#fde047',
    farHill: '#c4b5fd',
    nearHill: '#99f6e4',
    treeTop: '#34d399',
    treeAccent: '#a7f3d0',
    decor: '#f472b6',
  },
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function lerpColor(a: string, b: string, t: number): string {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const bl = Math.round(b1 + (b2 - b1) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

function getBlendedPalette(prev: EnvironmentTheme, curr: EnvironmentTheme, t: number): ThemePalette {
  const p1 = THEME_PALETTES[prev] || THEME_PALETTES.green_hills;
  const p2 = THEME_PALETTES[curr] || THEME_PALETTES.green_hills;
  if (prev === curr || t >= 1) return p2;
  return {
    skyTop: lerpColor(p1.skyTop, p2.skyTop, t),
    skyMid: lerpColor(p1.skyMid, p2.skyMid, t),
    skyBot: lerpColor(p1.skyBot, p2.skyBot, t),
    sun: lerpColor(p1.sun, p2.sun, t),
    farHill: lerpColor(p1.farHill, p2.farHill, t),
    nearHill: lerpColor(p1.nearHill, p2.nearHill, t),
    treeTop: lerpColor(p1.treeTop, p2.treeTop, t),
    treeAccent: lerpColor(p1.treeAccent, p2.treeAccent, t),
    decor: lerpColor(p1.decor, p2.decor, t),
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  state: AdventureGameState,
  timeSec: number
): void {
  const palette = getBlendedPalette(
    state.previousTheme,
    state.currentTheme,
    state.themeTransition
  );
  const cameraX = state.cameraX;

  // Sky gradient
  const skyGrad = ctx.createLinearGradient(0, 0, 0, VIRTUAL_HEIGHT);
  skyGrad.addColorStop(0, palette.skyTop);
  skyGrad.addColorStop(0.55, palette.skyMid);
  skyGrad.addColorStop(1, palette.skyBot);
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, VIRTUAL_WIDTH, VIRTUAL_HEIGHT);

  // Rainbow arch in rainbow_world or transitioning to it
  if (state.currentTheme === 'rainbow_world') {
    ctx.save();
    ctx.globalAlpha = 0.25 * state.themeTransition;
    const rx = 250 - (cameraX * 0.04) % 120;
    const ry = 205;
    const bands = ['#f43f5e', '#fb923c', '#facc15', '#4ade80', '#38bdf8', '#a78bfa'];
    bands.forEach((col, i) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(rx, ry, 130 - i * 6, Math.PI, 0);
      ctx.stroke();
    });
    ctx.restore();
  }

  // Cheerful sun
  const sunX = 415 - (cameraX * 0.02) % 80;
  const sunY = state.currentTheme === 'sunset_world' ? 92 : 44;
  ctx.save();
  ctx.translate(sunX, sunY);
  ctx.fillStyle = 'rgba(253, 224, 71, 0.24)';
  ctx.beginPath();
  ctx.arc(0, 0, 31 + Math.sin(timeSec * 2) * 2, 0, Math.PI * 2);
  ctx.fill();

  ctx.rotate(timeSec * 0.18);
  ctx.fillStyle = 'rgba(253, 224, 71, 0.45)';
  for (let i = 0; i < 8; i++) {
    ctx.rotate(Math.PI / 4);
    ctx.beginPath();
    ctx.moveTo(-3, -24);
    ctx.lineTo(3, -24);
    ctx.lineTo(0, -31);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = palette.sun;
  ctx.beginPath();
  ctx.arc(0, 0, 18, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Animated fluffy clouds (parallax 0.14x)
  const cloudSeeds = [
    { x: 70, y: 42, s: 1.0 },
    { x: 225, y: 62, s: 0.85 },
    { x: 380, y: 34, s: 1.1 },
    { x: 540, y: 56, s: 0.9 },
  ];
  ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
  for (const c of cloudSeeds) {
    const cx = (((c.x - cameraX * 0.14 - timeSec * 7) % 640) + 640) % 640 - 80;
    const cy = c.y;
    const r = 13 * c.s;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.arc(cx + r * 0.9, cy - r * 0.35, r * 0.85, 0, Math.PI * 2);
    ctx.arc(cx + r * 1.85, cy, r * 0.78, 0, Math.PI * 2);
    ctx.arc(cx + r * 0.9, cy + r * 0.2, r * 0.9, 0, Math.PI * 2);
    ctx.fill();
  }

  // Floating decorative objects (sparkles/balloons/petals based on environment)
  for (let i = 0; i < 6; i++) {
    const fx = (((i * 95 - cameraX * 0.22 + timeSec * 12) % 570) + 570) % 570 - 30;
    const fy = 65 + ((i * 29) % 75) + Math.sin(timeSec * 2 + i) * 7;
    ctx.save();
    ctx.globalAlpha = 0.65;
    if (state.currentTheme === 'cloud_world' && i % 2 === 0) {
      // Cute pastel mini hot-air balloon
      ctx.fillStyle = i % 4 === 0 ? '#f472b6' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(fx, fy, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#92400e';
      ctx.fillRect(fx - 2, fy + 8, 4, 3);
    } else {
      ctx.fillStyle = palette.decor;
      ctx.beginPath();
      ctx.arc(fx, fy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Far rolling hills (parallax 0.25x)
  ctx.fillStyle = palette.farHill;
  ctx.beginPath();
  ctx.moveTo(0, VIRTUAL_HEIGHT);
  for (let x = 0; x <= VIRTUAL_WIDTH + 20; x += 20) {
    const wx = x + cameraX * 0.25;
    const y = 175 + Math.sin(wx * 0.008) * 18 + Math.cos(wx * 0.015) * 8;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(VIRTUAL_WIDTH, VIRTUAL_HEIGHT);
  ctx.closePath();
  ctx.fill();

  // Midground hills & themed scenery (parallax 0.45x)
  ctx.fillStyle = palette.nearHill;
  ctx.beginPath();
  ctx.moveTo(0, VIRTUAL_HEIGHT);
  for (let x = 0; x <= VIRTUAL_WIDTH + 16; x += 16) {
    const wx = x + cameraX * 0.45;
    const y = 198 + Math.sin(wx * 0.012 + 1.2) * 14;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(VIRTUAL_WIDTH, VIRTUAL_HEIGHT);
  ctx.closePath();
  ctx.fill();

  for (let i = 0; i < 10; i++) {
    const tx = (((i * 145 - cameraX * 0.45) % 1450) + 1450) % 1450 - 60;
    if (tx < -40 || tx > VIRTUAL_WIDTH + 40) continue;
    const baseY = 198 + Math.sin((tx + cameraX * 0.45) * 0.012 + 1.2) * 14;
    ctx.fillStyle = state.currentTheme === 'candy_world' ? '#f8fafc' : '#a16207';
    ctx.fillRect(tx - 3, baseY - 16, 6, 18);
    ctx.fillStyle = i % 2 === 0 ? palette.treeTop : palette.treeAccent;
    ctx.beginPath();
    ctx.arc(tx, baseY - 22, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.treeAccent;
    ctx.beginPath();
    ctx.arc(tx - 3, baseY - 25, 6, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPlatform(
  ctx: CanvasRenderingContext2D,
  p: Platform,
  theme: EnvironmentTheme
): void {
  if (p.type === 'ground') {
    const earth = theme === 'candy_world' ? '#db2777' : '#92400e';
    const grass =
      theme === 'candy_world'
        ? '#f472b6'
        : theme === 'sunset_world'
        ? '#f59e0b'
        : theme === 'cloud_world'
        ? '#38bdf8'
        : '#22c55e';
    const grassLight =
      theme === 'candy_world'
        ? '#fbcfe8'
        : theme === 'sunset_world'
        ? '#fde047'
        : theme === 'cloud_world'
        ? '#bae6fd'
        : '#4ade80';

    ctx.fillStyle = earth;
    drawRoundedRect(ctx, p.x, p.y + 4, p.width, p.height - 4, 4);
    ctx.fill();

    ctx.fillStyle = grass;
    drawRoundedRect(ctx, p.x, p.y, p.width, 11, 5);
    ctx.fill();
    ctx.fillStyle = grassLight;
    drawRoundedRect(ctx, p.x + 2, p.y + 1, p.width - 4, 4, 3);
    ctx.fill();
  } else if (p.type === 'stone') {
    ctx.fillStyle = '#64748b';
    drawRoundedRect(ctx, p.x, p.y, p.width, p.height, 5);
    ctx.fill();
    ctx.fillStyle = '#94a3b8';
    drawRoundedRect(ctx, p.x + 2, p.y + 2, p.width - 4, 5, 3);
    ctx.fill();
  } else if (p.type === 'wood') {
    ctx.fillStyle = '#d97706';
    drawRoundedRect(ctx, p.x, p.y, p.width, p.height, 4);
    ctx.fill();
    ctx.fillStyle = '#f59e0b';
    drawRoundedRect(ctx, p.x + 2, p.y + 2, p.width - 4, 4, 2);
    ctx.fill();
  } else if (p.type === 'moving') {
    ctx.fillStyle = '#0284c7';
    drawRoundedRect(ctx, p.x, p.y, p.width, p.height, 6);
    ctx.fill();
    ctx.fillStyle = '#38bdf8';
    drawRoundedRect(ctx, p.x + 2, p.y + 2, p.width - 4, 5, 3);
    ctx.fill();
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(p.x + 12, p.y + p.height + 2, 3, 0, Math.PI * 2);
    ctx.arc(p.x + p.width - 12, p.y + p.height + 2, 3, 0, Math.PI * 2);
    ctx.fill();
  } else if (p.type === 'bounce') {
    const squash = p.bounceTimer && p.bounceTimer > 0 ? Math.sin(p.bounceTimer * 22) * 3 : 0;
    ctx.fillStyle = '#475569';
    ctx.fillRect(p.x + 6, p.y + 6, p.width - 12, p.height - 6);
    ctx.fillStyle = '#ec4899';
    drawRoundedRect(ctx, p.x, p.y + squash, p.width, 7, 4);
    ctx.fill();
    ctx.fillStyle = '#fbcfe8';
    drawRoundedRect(ctx, p.x + 3, p.y + 1 + squash, p.width - 6, 2.5, 2);
    ctx.fill();
  }
}

function drawObstacle(ctx: CanvasRenderingContext2D, o: Obstacle): void {
  if (o.type === 'crate') {
    ctx.fillStyle = '#b45309';
    drawRoundedRect(ctx, o.x, o.y, o.width, o.height, 3);
    ctx.fill();
    ctx.fillStyle = '#f59e0b';
    drawRoundedRect(ctx, o.x + 3, o.y + 3, o.width - 6, o.height - 6, 2);
    ctx.fill();
    ctx.strokeStyle = '#92400e';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(o.x + 4, o.y + 4);
    ctx.lineTo(o.x + o.width - 4, o.y + o.height - 4);
    ctx.moveTo(o.x + o.width - 4, o.y + 4);
    ctx.lineTo(o.x + 4, o.y + o.height - 4);
    ctx.stroke();
  } else if (o.type === 'moving_bumper') {
    ctx.fillStyle = '#0d9488';
    drawRoundedRect(ctx, o.x, o.y, o.width, o.height, 5);
    ctx.fill();
    ctx.fillStyle = '#5eead4';
    drawRoundedRect(ctx, o.x + 3, o.y + 3, o.width - 6, 5, 2);
    ctx.fill();
  } else if (o.type === 'boulder') {
    ctx.fillStyle = '#64748b';
    drawRoundedRect(ctx, o.x, o.y, o.width, o.height, 9);
    ctx.fill();
    ctx.fillStyle = '#94a3b8';
    drawRoundedRect(ctx, o.x + 4, o.y + 3, o.width - 10, o.height * 0.4, 6);
    ctx.fill();
    ctx.fillStyle = '#22c55e';
    drawRoundedRect(ctx, o.x + 3, o.y, o.width - 6, 5, 3);
    ctx.fill();
  } else if (o.type === 'spike') {
    const spikeCount = Math.max(2, Math.round(o.width / 9));
    const sw = o.width / spikeCount;
    for (let i = 0; i < spikeCount; i++) {
      const sx = o.x + i * sw;
      ctx.fillStyle = '#e11d48';
      ctx.beginPath();
      ctx.moveTo(sx, o.y + o.height);
      ctx.lineTo(sx + sw / 2, o.y);
      ctx.lineTo(sx + sw, o.y + o.height);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#fda4af';
      ctx.beginPath();
      ctx.moveTo(sx + sw * 0.25, o.y + o.height);
      ctx.lineTo(sx + sw / 2, o.y + 2);
      ctx.lineTo(sx + sw * 0.55, o.y + o.height);
      ctx.closePath();
      ctx.fill();
    }
  }
}

function drawCoin(ctx: CanvasRenderingContext2D, coin: Coin): void {
  if (coin.collected) return;
  const spinScale = Math.max(0.24, Math.abs(Math.cos(coin.spinPhase)));
  const isGolden = coin.kind === 'golden';

  ctx.save();
  ctx.translate(coin.x, coin.y);

  if (isGolden) {
    ctx.fillStyle = 'rgba(250, 204, 21, 0.3)';
    ctx.beginPath();
    ctx.arc(0, 0, coin.radius + 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.scale(spinScale, 1);

  ctx.fillStyle = isGolden ? '#ea580c' : '#f59e0b';
  ctx.beginPath();
  ctx.arc(0, 0, coin.radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = isGolden ? '#fef08a' : '#fde047';
  ctx.beginPath();
  ctx.arc(0, 0, coin.radius - 1.6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-1.5, -coin.radius * 0.48, 3, coin.radius * 0.96);

  ctx.restore();
}

function drawPowerUp(ctx: CanvasRenderingContext2D, item: PowerUpItem, timeSec: number): void {
  if (item.collected) return;

  const colorMap: Record<PowerUpItem['type'], { bg: string; glow: string; label: string }> = {
    speed: { bg: '#0ea5e9', glow: 'rgba(14, 165, 233, 0.28)', label: '⚡' },
    super_jump: { bg: '#ec4899', glow: 'rgba(236, 72, 153, 0.28)', label: '🚀' },
    shield: { bg: '#14b8a6', glow: 'rgba(20, 184, 166, 0.28)', label: '🛡️' },
    magnet: { bg: '#6366f1', glow: 'rgba(99, 102, 241, 0.28)', label: '🧲' },
    golden_coin: { bg: '#f59e0b', glow: 'rgba(245, 158, 11, 0.3)', label: '★' },
  };
  const meta = colorMap[item.type];
  const pulse = 1 + Math.sin(timeSec * 6 + item.bobPhase) * 0.08;

  ctx.save();
  ctx.translate(item.x, item.y);
  ctx.scale(pulse, pulse);

  ctx.fillStyle = meta.glow;
  ctx.beginPath();
  ctx.arc(0, 0, item.radius + 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = meta.bg;
  ctx.beginPath();
  ctx.arc(0, 0, item.radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 10px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(meta.label, 0, 0.5);

  ctx.restore();
}

function drawGiftBox(ctx: CanvasRenderingContext2D, box: GiftBox, timeSec: number): void {
  if (box.opened) return;
  const tilt = Math.sin(timeSec * 4 + box.bobPhase) * 0.06;

  ctx.save();
  ctx.translate(box.x + box.width / 2, box.y + box.height / 2);
  ctx.rotate(tilt);

  const hw = box.width / 2;
  const hh = box.height / 2;

  ctx.fillStyle = '#f43f5e';
  drawRoundedRect(ctx, -hw, -hh, box.width, box.height, 4);
  ctx.fill();

  // Golden ribbon cross
  ctx.fillStyle = '#fde047';
  ctx.fillRect(-2.5, -hh, 5, box.height);
  ctx.fillRect(-hw, -2.5, box.width, 5);

  // Cute ribbon bow on top
  ctx.beginPath();
  ctx.arc(-4, -hh - 2, 3.2, 0, Math.PI * 2);
  ctx.arc(4, -hh - 2, 3.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawEnemy(ctx: CanvasRenderingContext2D, e: Enemy, timeSec: number): void {
  if (e.defeated && e.squashTimer <= 0) return;

  ctx.save();
  const cx = e.x + e.width / 2;
  const cy = e.y + e.height;
  ctx.translate(cx, cy);

  if (e.defeated) {
    ctx.scale(1.35, 0.35);
    ctx.globalAlpha = Math.max(0.2, e.squashTimer / 0.45);
  }

  if (e.type === 'hopper') {
    const wobble = Math.sin(timeSec * 8 + e.minX) * 0.08;
    ctx.scale(1 + wobble, 1 - wobble);
    ctx.fillStyle = '#9333ea';
    drawRoundedRect(ctx, -e.width / 2, -e.height, e.width, e.height, 9);
    ctx.fill();
    ctx.fillStyle = '#c084fc';
    drawRoundedRect(ctx, -e.width / 2 + 3, -e.height + 2, e.width - 8, 5, 3);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(-4 + e.direction * 1.5, -e.height * 0.55, 3.2, 0, Math.PI * 2);
    ctx.arc(4 + e.direction * 1.5, -e.height * 0.55, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1e1b4b';
    ctx.beginPath();
    ctx.arc(-3.5 + e.direction * 2.3, -e.height * 0.55, 1.5, 0, Math.PI * 2);
    ctx.arc(4.5 + e.direction * 2.3, -e.height * 0.55, 1.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (e.type === 'roller') {
    ctx.fillStyle = '#ea580c';
    drawRoundedRect(ctx, -e.width / 2, -e.height, e.width, e.height - 3, 8);
    ctx.fill();
    ctx.fillStyle = '#fdba74';
    ctx.beginPath();
    ctx.arc(0, -e.height + 5, 4, 0, Math.PI * 2);
    ctx.fill();

    const step = Math.sin(timeSec * 16) * 2.5;
    ctx.fillStyle = '#431407';
    ctx.fillRect(-7 + step, -4, 5, 4);
    ctx.fillRect(2 - step, -4, 5, 4);

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(e.direction * 4 - 2.5, -e.height * 0.45, 2.7, 0, Math.PI * 2);
    ctx.arc(e.direction * 4 + 3.5, -e.height * 0.45, 2.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(e.direction * 4.8 - 2.5, -e.height * 0.45, 1.3, 0, Math.PI * 2);
    ctx.arc(e.direction * 4.8 + 3.5, -e.height * 0.45, 1.3, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(-1, -e.height - 4, 2, 5);
    const propW = 6 + Math.abs(Math.sin(timeSec * 28)) * 8;
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(-propW, -e.height - 5, propW * 2, 2.5);

    ctx.fillStyle = '#f43f5e';
    drawRoundedRect(ctx, -e.width / 2, -e.height, e.width, e.height - 2, 7);
    ctx.fill();
    ctx.fillStyle = '#fef08a';
    drawRoundedRect(ctx, -6, -e.height + 5, 12, 6, 3);
    ctx.fill();
  }

  ctx.restore();
}

function drawPlayer(
  ctx: CanvasRenderingContext2D,
  player: PlayerState,
  state: AdventureGameState,
  timeSec: number
): void {
  const cx = player.x + player.width / 2;
  const cy = player.y + player.height / 2;

  // Magnet ring pulse
  if (state.activePowerUps.magnet > 0) {
    ctx.save();
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.35)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, 18 + (timeSec * 20) % 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Protective Shield bubble
  if (state.activePowerUps.shield > 0) {
    ctx.save();
    ctx.fillStyle = 'rgba(45, 212, 191, 0.22)';
    ctx.strokeStyle = '#14b8a6';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy - 2, 18 + Math.sin(timeSec * 7) * 1.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (player.invulnTimer > 0 && Math.floor(player.invulnTimer * 14) % 2 === 0) {
    ctx.save();
    ctx.globalAlpha = 0.55;
    drawPlayerSprite(ctx, player, state, timeSec);
    ctx.restore();
    return;
  }
  drawPlayerSprite(ctx, player, state, timeSec);
}

function drawPlayerSprite(
  ctx: CanvasRenderingContext2D,
  p: PlayerState,
  state: AdventureGameState,
  timeSec: number
): void {
  ctx.save();
  const cx = p.x + p.width / 2;
  const bottomY = p.y + p.height;
  ctx.translate(cx, bottomY);

  // Double-jump celebratory somersault spin
  if (p.animState === 'double_jumping' && p.spinAngle > 0) {
    ctx.translate(0, -p.height / 2);
    ctx.rotate(p.spinAngle * p.facing);
    ctx.translate(0, p.height / 2);
  }

  // Victory dance / friendly goodbye wiggle
  if (p.animState === 'celebrating' || p.animState === 'goodbye') {
    const danceHop = Math.abs(Math.sin(timeSec * 12)) * 4;
    ctx.translate(0, -danceHop);
    ctx.rotate(Math.sin(timeSec * 10) * 0.08);
  }

  ctx.scale(p.scaleX, p.scaleY);

  const isMoving = Math.abs(p.vx) > 12;
  const idleBob = p.onGround && !isMoving ? Math.sin(timeSec * 5) * 1.2 : 0;
  const runBounce = p.onGround && isMoving ? Math.abs(Math.sin(p.walkCycle * 2)) * 2.5 : 0;
  ctx.translate(0, -idleBob - runBounce);

  // Trailing adventure scarf
  const scarfDir = -p.facing;
  const scarfLen = 9 + Math.min(10, Math.abs(p.vx) * 0.04);
  const waveY = Math.sin(p.scarfWave) * 3;
  ctx.fillStyle = state.activePowerUps.speed > 0 ? '#38bdf8' : '#fb7185';
  ctx.beginPath();
  ctx.moveTo(scarfDir * 4, -12);
  ctx.quadraticCurveTo(scarfDir * (6 + scarfLen * 0.6), -14 + waveY, scarfDir * (5 + scarfLen), -9 - waveY);
  ctx.lineTo(scarfDir * 4, -8);
  ctx.closePath();
  ctx.fill();

  // Animated sneakers
  const stride = p.onGround ? (isMoving ? Math.sin(p.walkCycle * 2) * 5.5 : 0) : 4 * p.facing;
  const liftL = p.onGround && isMoving ? Math.max(0, -Math.cos(p.walkCycle * 2)) * 3.5 : 0;
  const liftR = p.onGround && isMoving ? Math.max(0, Math.cos(p.walkCycle * 2)) * 3.5 : 0;

  ctx.fillStyle = state.activePowerUps.super_jump > 0 ? '#ec4899' : '#f97316';
  drawRoundedRect(ctx, -8 + stride, -5 - liftL, 7, 5, 2.5);
  ctx.fill();
  drawRoundedRect(ctx, 1 - stride, -5 - liftR, 7, 5, 2.5);
  ctx.fill();

  // Spring antenna
  const antTilt = -p.vx * 0.025 + Math.sin(timeSec * 7) * 1.5;
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(0, -24);
  ctx.quadraticCurveTo(antTilt * 0.5, -28, antTilt, -31);
  ctx.stroke();
  ctx.fillStyle =
    p.animState === 'celebrating' || p.animState === 'goodbye' ? '#22c55e' : '#fde047';
  ctx.beginPath();
  ctx.arc(antTilt, -32, p.animState === 'surprised' ? 3.8 : 3.2, 0, Math.PI * 2);
  ctx.fill();

  // Explorer body
  ctx.fillStyle = '#2563eb';
  drawRoundedRect(ctx, -10, -25, 20, 21, 9);
  ctx.fill();
  ctx.fillStyle = '#60a5fa';
  drawRoundedRect(ctx, -7, -23, 14, 13, 6);
  ctx.fill();

  // Visor face
  ctx.fillStyle = '#eff6ff';
  drawRoundedRect(ctx, -8 + p.facing * 1.5, -21, 16, 10, 5);
  ctx.fill();

  const eyeOffsetX = p.facing * 2.2;
  const eyeY = -16;

  if (p.animState === 'surprised' || p.animState === 'falling') {
    // Funny O_O wide surprised eyes
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(-3.5 + eyeOffsetX, eyeY, 2.8, 0, Math.PI * 2);
    ctx.arc(3.5 + eyeOffsetX, eyeY, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(-3.5 + eyeOffsetX, eyeY, 1.0, 0, Math.PI * 2);
    ctx.arc(3.5 + eyeOffsetX, eyeY, 1.0, 0, Math.PI * 2);
    ctx.fill();
  } else if (
    p.animState === 'celebrating' ||
    p.animState === 'goodbye' ||
    p.mood === 'celebrating' ||
    p.mood === 'excited'
  ) {
    // Happy ^ ^ crescent eyes
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(-3.5 + eyeOffsetX, eyeY + 1, 2.3, Math.PI, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(3.5 + eyeOffsetX, eyeY + 1, 2.3, Math.PI, 0);
    ctx.stroke();
  } else if (p.blinkTimer < 0) {
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-5.5 + eyeOffsetX, eyeY);
    ctx.lineTo(-1.5 + eyeOffsetX, eyeY);
    ctx.moveTo(1.5 + eyeOffsetX, eyeY);
    ctx.lineTo(5.5 + eyeOffsetX, eyeY);
    ctx.stroke();
  } else {
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(-3.5 + eyeOffsetX, eyeY, 2.1, 0, Math.PI * 2);
    ctx.arc(3.5 + eyeOffsetX, eyeY, 2.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(-4 + eyeOffsetX, eyeY - 0.8, 0.8, 0, Math.PI * 2);
    ctx.arc(3 + eyeOffsetX, eyeY - 0.8, 0.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // Arms: waving goodbye / celebrating, raised while falling, swinging while running
  let armAngle = 0.2;
  if (p.animState === 'goodbye' || p.animState === 'celebrating') {
    armAngle = -1.6 + Math.sin(timeSec * 18) * 0.55;
  } else if (!p.onGround) {
    armAngle = p.animState === 'falling' ? -1.45 : -1.0;
  } else if (isMoving) {
    armAngle = Math.sin(p.walkCycle * 2) * 0.6;
  }

  ctx.fillStyle = '#3b82f6';
  ctx.save();
  ctx.translate(p.facing * 8, -12);
  ctx.rotate(armAngle * p.facing);
  drawRoundedRect(ctx, -2, 0, 4, 7, 2);
  ctx.fill();
  ctx.restore();

  ctx.restore();
}

export function renderAdventureScene(
  ctx: CanvasRenderingContext2D,
  state: AdventureGameState,
  timeSec: number
): void {
  ctx.save();
  ctx.clearRect(0, 0, VIRTUAL_WIDTH, VIRTUAL_HEIGHT);

  const shakeX = state.cameraShake > 0 ? (Math.random() - 0.5) * state.cameraShake : 0;
  const shakeY = state.cameraShake > 0 ? (Math.random() - 0.5) * state.cameraShake : 0;

  drawBackground(ctx, state, timeSec);

  ctx.save();
  ctx.translate(-Math.round(state.cameraX) + shakeX, shakeY);

  const viewLeft = state.cameraX - 40;
  const viewRight = state.cameraX + VIRTUAL_WIDTH + 40;

  // Endless distance mileposts every 100m
  const firstMile = Math.max(100, Math.floor(Math.max(0, viewLeft - 42) / 1600) * 100);
  for (let m = firstMile; m * 16 + 42 <= viewRight; m += 100) {
    const mx = 42 + m * 16;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
    drawRoundedRect(ctx, mx - 16, 176, 32, 16, 5);
    ctx.fill();
    ctx.fillStyle = '#0369a1';
    ctx.font = 'bold 9px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${m}m`, mx, 187);
  }

  for (const p of state.platforms) {
    if (p.x + p.width < viewLeft || p.x > viewRight) continue;
    drawPlatform(ctx, p, state.currentTheme);
  }

  for (const o of state.obstacles) {
    if (o.x + o.width < viewLeft || o.x > viewRight) continue;
    drawObstacle(ctx, o);
  }

  for (const box of state.giftBoxes) {
    if (box.opened || box.x + box.width < viewLeft || box.x > viewRight) continue;
    drawGiftBox(ctx, box, timeSec);
  }

  for (const pu of state.powerUps) {
    if (pu.collected || pu.x + pu.radius < viewLeft || pu.x - pu.radius > viewRight) continue;
    drawPowerUp(ctx, pu, timeSec);
  }

  for (const coin of state.coins) {
    if (coin.collected || coin.x < viewLeft || coin.x > viewRight) continue;
    drawCoin(ctx, coin);
  }

  for (const enemy of state.enemies) {
    if (enemy.x + enemy.width < viewLeft || enemy.x > viewRight) continue;
    drawEnemy(ctx, enemy, timeSec);
  }

  drawPlayer(ctx, state.player, state, timeSec);

  // Particles
  for (const pt of state.particles) {
    ctx.save();
    ctx.globalAlpha = pt.alpha;
    ctx.translate(pt.x, pt.y);
    ctx.rotate(pt.rotation);
    if (pt.shape === 'ring') {
      ctx.strokeStyle = pt.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, pt.size, 0, Math.PI * 2);
      ctx.stroke();
    } else if (pt.shape === 'confetti') {
      ctx.fillStyle = pt.color;
      ctx.fillRect(-pt.size, -pt.size * 0.5, pt.size * 2, pt.size);
    } else {
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(0, 0, pt.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Floating score/feedback popups
  for (const ft of state.floatingTexts) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, ft.life / (ft.maxLife * 0.6));
    ctx.font = 'bold 11px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.strokeText(ft.text, ft.x, ft.y);
    ctx.fillStyle = ft.color;
    ctx.fillText(ft.text, ft.x, ft.y);
    ctx.restore();
  }

  ctx.restore();
  ctx.restore();
}

export const AdventureCanvas: React.FC<AdventureCanvasProps> = ({ canvasRef, onCanvasClick }) => {
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = VIRTUAL_WIDTH * dpr;
    canvas.height = VIRTUAL_HEIGHT * dpr;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }, [canvasRef]);

  return (
    <canvas
      ref={canvasRef}
      onClick={onCanvasClick}
      className="adventure-canvas"
      aria-label="SkyHop Adventure game canvas"
    />
  );
};
