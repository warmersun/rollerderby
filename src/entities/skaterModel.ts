import * as THREE from 'three';
import { addPlayerHead } from './playerHead';
import type {
  RefereeRig,
  RefereeSignal,
  SkaterIdentity,
  SkaterPose,
  SkaterRig,
  SkaterRole,
  TeamPalette,
} from '../types';

interface LegRig {
  hipPivot: THREE.Group;
  kneePivot: THREE.Group;
  anklePivot: THREE.Group;
  wheels: THREE.Mesh[];
}

interface ArmRig {
  shoulderPivot: THREE.Group;
  elbowPivot: THREE.Group;
}

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function drawStarPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points = 5,
): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (i * Math.PI) / points - Math.PI / 2;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawArchedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  centerY: number,
  radius: number,
  font: string,
  fill: string,
  stroke: string,
  lineWidth: number,
  maxArcRad: number,
): void {
  const upper = text.toUpperCase().slice(0, 18);
  if (!upper) return;
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const chars = Array.from(upper);
  const widths = chars.map((ch) => ctx.measureText(ch).width + 2.5);
  const totalWidth = widths.reduce((sum, w) => sum + w, 0);
  const neededArc = totalWidth / radius;
  const arcScale = neededArc > maxArcRad ? maxArcRad / neededArc : 1;
  const totalArc = neededArc * arcScale;

  let currentAngle = -Math.PI / 2 - totalArc / 2;
  for (let i = 0; i < chars.length; i++) {
    const charArc = (widths[i] / radius) * arcScale;
    const midAngle = currentAngle + charArc / 2;
    ctx.save();
    ctx.translate(
      centerX + Math.cos(midAngle) * radius,
      centerY + Math.sin(midAngle) * radius,
    );
    ctx.rotate(midAngle + Math.PI / 2);
    ctx.scale(arcScale, 1);
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = stroke;
    ctx.strokeText(chars[i], 0, 0);
    ctx.fillStyle = fill;
    ctx.fillText(chars[i], 0, 0);
    ctx.restore();
    currentAngle += charArc;
  }
  ctx.restore();
}

/**
 * Generates a crisp 1024×512 jersey CanvasTexture designed for a cylinder with
 * `thetaStart = Math.PI * 0.5`:
 *   - Back (-Z): centered at x = 256 (u = 0.25), reads L→R from behind!
 *   - Front (+Z): centered at x = 768 (u = 0.75), reads L→R from front!
 */
function createJerseyTexture(
  identity: SkaterIdentity,
  palette: TeamPalette,
): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Base team jersey gradient
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, palette.primary);
  bg.addColorStop(0.75, palette.primary);
  bg.addColorStop(1, '#111827');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Athletic jersey side panels along seams (x=0, x=512, x=1024)
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, 56, h);
  ctx.fillRect(456, 0, 112, h);
  ctx.fillRect(968, 0, 56, h);

  // Accent piping flanking side panels
  ctx.fillStyle = palette.secondary;
  ctx.fillRect(54, 0, 14, h);
  ctx.fillRect(444, 0, 14, h);
  ctx.fillRect(566, 0, 14, h);
  ctx.fillRect(956, 0, 14, h);

  // Diagonal dynamic athletic chevron stripe across chest/back
  ctx.save();
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = palette.accent;
  for (const cx of [256, 768]) {
    ctx.beginPath();
    ctx.moveTo(cx - 210, h * 0.78);
    ctx.lineTo(cx, h * 0.56);
    ctx.lineTo(cx + 210, h * 0.78);
    ctx.lineTo(cx + 210, h * 0.92);
    ctx.lineTo(cx, h * 0.7);
    ctx.lineTo(cx - 210, h * 0.92);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Bottom hem band
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, h - 38, w, 38);
  ctx.fillStyle = palette.secondary;
  ctx.fillRect(0, h - 46, w, 10);

  // Neckline collar band
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, 28);
  ctx.fillStyle = palette.secondary;
  ctx.fillRect(0, 26, w, 8);

  // Subtle mesh fabric grain for realism
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  for (let y = 36; y < h - 46; y += 8) {
    for (let x = 0; x < w; x += 8) {
      if (((x + y) & 8) === 0) ctx.fillRect(x, y, 3, 3);
    }
  }

  // --- BACK (x = 256): Arched derby name + giant bold number ---
  const backX = 256;
  const numStr = identity.number.slice(0, 4);
  const numFontSize = numStr.length >= 3 ? 132 : 168;

  // Arched skater derby name across upper back
  drawArchedText(
    ctx,
    identity.name,
    backX,
    295,
    182,
    '900 42px "Arial Black", "Impact", sans-serif',
    '#ffffff',
    'rgba(15, 23, 42, 0.95)',
    9,
    1.78,
  );

  // Giant bold jersey number on back (jammer star is rendered as a toggleable 3D badge for Star Pass)
  ctx.save();
  ctx.font = `900 ${numFontSize}px "Arial Black", "Impact", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 18;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.95)';
  ctx.strokeText(numStr, backX, 296);
  ctx.fillStyle = palette.text;
  ctx.fillText(numStr, backX, 296);
  // Subtle inner secondary accent line
  ctx.lineWidth = 4;
  ctx.strokeStyle = palette.secondary;
  ctx.strokeText(numStr, backX, 296);
  ctx.fillText(numStr, backX, 296);
  ctx.restore();

  // --- FRONT (x = 768): Team badge bar + big crisp front number ---
  const frontX = 768;
  ctx.save();
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(frontX - 135, 92, 270, 44);
  ctx.strokeStyle = palette.secondary;
  ctx.lineWidth = 4;
  ctx.strokeRect(frontX - 135, 92, 270, 44);
  ctx.font = '900 24px "Arial Black", sans-serif';
  ctx.fillStyle = palette.secondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(identity.team === 'home' ? 'HOME' : 'AWAY', frontX, 114);
  ctx.restore();

  ctx.save();
  ctx.font = `900 ${numFontSize - 10}px "Arial Black", "Impact", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 16;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.95)';
  ctx.strokeText(numStr, frontX, 292);
  ctx.fillStyle = palette.text;
  ctx.fillText(numStr, frontX, 292);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = palette.secondary;
  ctx.strokeText(numStr, frontX, 292);
  ctx.fillText(numStr, frontX, 292);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createZebraTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, w, h);

  // Crisp vertical black-and-white zebra stripes
  const stripeW = 24;
  ctx.fillStyle = '#0f172a';
  for (let x = 0; x < w; x += stripeW * 2) {
    ctx.fillRect(x, 0, stripeW, h);
  }

  // Collar + hem trim
  ctx.fillStyle = '#020617';
  ctx.fillRect(0, 0, w, 18);
  ctx.fillRect(0, h - 20, w, 20);

  // Subtle vertical zipper seam down front (u = 0.75 -> x = 384)
  ctx.fillStyle = '#475569';
  ctx.fillRect(381, 18, 6, h - 38);

  // Bold "REF" badge on back (u = 0.25 -> x = 128)
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(68, 72, 120, 48);
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 4;
  ctx.strokeRect(68, 72, 120, 48);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 32px "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('REF', 128, 97);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createSockTexture(primary: string, secondary: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#18181b';
  ctx.fillRect(0, 0, 128, 128);

  // Bold athletic tube sock stripes near top
  ctx.fillStyle = primary;
  ctx.fillRect(0, 14, 128, 16);
  ctx.fillStyle = secondary;
  ctx.fillRect(0, 34, 128, 12);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 50, 128, 8);
  ctx.fillStyle = primary;
  ctx.fillRect(0, 62, 128, 12);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createStarCoverTexture(bgHex: string, starHex: string, outlineHex: string): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, w, h);

  // Subtle fabric sheen stripe
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(255,255,255,0.22)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Stars evenly placed on left, right, and rear/front bands
  const starPositions = [
    { x: 128, y: 126, r: 58 },
    { x: 384, y: 126, r: 58 },
    { x: 256, y: 42, r: 40 },
    { x: 256, y: 140, r: 42 },
  ];
  for (const s of starPositions) {
    drawStarPath(ctx, s.x, s.y, s.r, s.r * 0.43);
    ctx.fillStyle = starHex;
    ctx.fill();
    ctx.lineWidth = 7;
    ctx.strokeStyle = outlineHex;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createJammerBadgeTexture(
  number: string,
  team: 'home' | 'away',
): THREE.CanvasTexture {
  const w = 384;
  const h = 192;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  const borderColor = team === 'away' ? '#38bdf8' : '#fbbf24';
  const glowColor = team === 'away' ? 'rgba(56, 189, 248, 0.42)' : 'rgba(251, 191, 36, 0.52)';

  // Rounded dark-navy pill with soft glow
  const px = 18;
  const py = 38;
  const pw = w - px * 2;
  const ph = h - py * 2;
  const r = ph * 0.5;

  const tracePill = () => {
    ctx.beginPath();
    ctx.moveTo(px + r, py);
    ctx.lineTo(px + pw - r, py);
    ctx.arcTo(px + pw, py, px + pw, py + r, r);
    ctx.arcTo(px + pw, py + ph, px + pw - r, py + ph, r);
    ctx.lineTo(px + r, py + ph);
    ctx.arcTo(px, py + ph, px, py + r, r);
    ctx.arcTo(px, py, px + r, py, r);
    ctx.closePath();
  };

  ctx.save();
  ctx.shadowColor = glowColor;
  ctx.shadowBlur = 10;
  tracePill();
  ctx.fillStyle = 'rgba(2, 6, 23, 0.86)';
  ctx.fill();
  ctx.restore();

  tracePill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = borderColor;
  ctx.stroke();

  // Inner subtle highlight rim
  ctx.save();
  ctx.globalAlpha = 0.25;
  tracePill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.restore();

  // Small downward pointer triangle at bottom center of pill
  ctx.beginPath();
  ctx.moveTo(w * 0.5 - 16, py + ph - 2);
  ctx.lineTo(w * 0.5, py + ph + 24);
  ctx.lineTo(w * 0.5 + 16, py + ph - 2);
  ctx.closePath();
  ctx.fillStyle = borderColor;
  ctx.fill();

  // Bright gold star on left inside pill
  const starX = px + 54;
  const starY = py + ph * 0.5;
  drawStarPath(ctx, starX, starY, 31, 13);
  ctx.fillStyle = '#facc15';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  // Crisp JAMMER #XX label
  const label = `JAMMER #${number}`;
  ctx.save();
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const fontSize = label.length > 10 ? 34 : 38;
  ctx.font = `900 ${fontSize}px "Arial Black", "Impact", sans-serif`;
  ctx.fillText(label, px + 96, starY + 2);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createStarDecalGeometry(outerR = 0.068, innerR = 0.029, depth = 0.012): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / 5 + Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelSegments: 2,
    bevelSize: 0.004,
    bevelThickness: 0.004,
  });
  geo.center();
  return geo;
}

function createThighGeometry(): THREE.LatheGeometry {
  const profile = [
    new THREE.Vector2(0.0, -0.40),
    new THREE.Vector2(0.052, -0.39),
    new THREE.Vector2(0.059, -0.32),
    new THREE.Vector2(0.072, -0.20),
    new THREE.Vector2(0.084, -0.09),
    new THREE.Vector2(0.088, -0.01),
    new THREE.Vector2(0.068, 0.03),
    new THREE.Vector2(0.0, 0.045),
  ];
  return new THREE.LatheGeometry(profile, 14);
}

function createShinGeometry(): THREE.LatheGeometry {
  const profile = [
    new THREE.Vector2(0.0, -0.31),
    new THREE.Vector2(0.039, -0.305),
    new THREE.Vector2(0.042, -0.23),
    new THREE.Vector2(0.052, -0.11),
    new THREE.Vector2(0.054, -0.03),
    new THREE.Vector2(0.046, 0.01),
    new THREE.Vector2(0.0, 0.02),
  ];
  return new THREE.LatheGeometry(profile, 14);
}

function createQuadSkate(
  bootMat: THREE.Material,
  soleMat: THREE.Material,
  plateMat: THREE.Material,
  wheelMat: THREE.Material,
  hubMat: THREE.Material,
  toeStopMat: THREE.Material,
  stripeMat: THREE.Material,
  shadowify: (m: THREE.Mesh, cast?: boolean, receive?: boolean) => THREE.Mesh,
): { group: THREE.Group; wheels: THREE.Mesh[] } {
  const skate = new THREE.Group();

  // Four spinning urethane quad wheels resting cleanly on y = 0 (radius = 0.031, center y = 0.031)
  const wheelGeo = new THREE.CylinderGeometry(0.031, 0.031, 0.029, 14);
  wheelGeo.rotateZ(Math.PI * 0.5);
  const hubGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.032, 10);
  hubGeo.rotateZ(Math.PI * 0.5);

  const wheelPositions: Array<[number, number, number]> = [
    [-0.046, 0.031, 0.068],
    [0.046, 0.031, 0.068],
    [-0.046, 0.031, -0.058],
    [0.046, 0.031, -0.058],
  ];
  const wheels: THREE.Mesh[] = [];
  for (const [wx, wy, wz] of wheelPositions) {
    const wheel = shadowify(new THREE.Mesh(wheelGeo, wheelMat));
    wheel.position.set(wx, wy, wz);
    const hub = new THREE.Mesh(hubGeo, hubMat);
    wheel.add(hub);
    skate.add(wheel);
    wheels.push(wheel);
  }

  // Axles & metallic chassis plate
  const axleGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.098, 8);
  axleGeo.rotateZ(Math.PI * 0.5);
  const frontAxle = new THREE.Mesh(axleGeo, plateMat);
  frontAxle.position.set(0, 0.031, 0.068);
  const rearAxle = new THREE.Mesh(axleGeo, plateMat);
  rearAxle.position.set(0, 0.031, -0.058);
  skate.add(frontAxle, rearAxle);

  const plate = shadowify(new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.014, 0.195), plateMat));
  plate.position.set(0, 0.052, 0.008);
  skate.add(plate);

  // Rubber front toe stop angled forward
  const toeStop = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.029, 0.034, 12), toeStopMat));
  toeStop.rotation.x = 0.35;
  toeStop.position.set(0, 0.038, 0.128);
  skate.add(toeStop);

  // Contoured boot sole
  const sole = shadowify(new THREE.Mesh(new THREE.BoxGeometry(0.094, 0.02, 0.235), soleMat));
  sole.position.set(0, 0.068, 0.012);
  skate.add(sole);

  // Athletic leather derby boot body
  const bootMain = shadowify(new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.085, 0.165), bootMat));
  bootMain.position.set(0, 0.114, -0.012);
  skate.add(bootMain);

  // Rounded front toe box
  const toeBox = shadowify(new THREE.Mesh(new THREE.SphereGeometry(0.046, 12, 10), bootMat));
  toeBox.scale.set(0.98, 0.78, 1.38);
  toeBox.position.set(0, 0.096, 0.074);
  skate.add(toeBox);

  // High-top ankle collar + tongue
  const cuff = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.049, 0.052, 0.085, 12), bootMat));
  cuff.position.set(0, 0.168, -0.042);
  skate.add(cuff);

  // Sporty racing stripe accent on side of boot
  for (const side of [-1, 1] as const) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.026, 0.11), stripeMat);
    stripe.position.set(side * 0.045, 0.106, 0.008);
    stripe.rotation.x = -0.18;
    skate.add(stripe);
  }

  return { group: skate, wheels };
}

function createKneePad(
  shellMat: THREE.Material,
  foamMat: THREE.Material,
  shadowify: (m: THREE.Mesh, cast?: boolean, receive?: boolean) => THREE.Mesh,
): THREE.Group {
  const pad = new THREE.Group();
  const sleeve = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.061, 0.056, 0.145, 12), foamMat));
  pad.add(sleeve);

  const shell = shadowify(new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), shellMat));
  shell.scale.set(0.96, 1.18, 0.62);
  shell.position.set(0, 0.0, 0.044);
  pad.add(shell);
  return pad;
}

function createHairStyle(
  styleIndex: number,
  hairMat: THREE.Material,
  tieMat: THREE.Material,
  shadowify: (m: THREE.Mesh, cast?: boolean, receive?: boolean) => THREE.Mesh,
): THREE.Group {
  const hairGroup = new THREE.Group();

  // Base hair fringe peaking under back/sides of helmet
  const baseCap = shadowify(new THREE.Mesh(new THREE.SphereGeometry(0.112, 14, 12), hairMat));
  baseCap.scale.set(1.0, 0.92, 1.04);
  baseCap.position.set(0, 0.01, -0.022);
  hairGroup.add(baseCap);

  if (styleIndex === 0) {
    // Dynamic flowing ponytail swinging out the back (-Z)
    const tie = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.009, 8, 12), tieMat);
    tie.position.set(0, -0.015, -0.125);
    tie.rotation.x = 0.4;
    hairGroup.add(tie);

    const pony = shadowify(new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.15, 8, 10), hairMat));
    pony.position.set(0, -0.088, -0.165);
    pony.rotation.x = 0.55;
    hairGroup.add(pony);

    const tip = shadowify(new THREE.Mesh(new THREE.ConeGeometry(0.034, 0.09, 10), hairMat));
    tip.position.set(0, -0.18, -0.215);
    tip.rotation.x = -2.45;
    hairGroup.add(tip);
  } else if (styleIndex === 1) {
    // Sporty low bun
    const bun = shadowify(new THREE.Mesh(new THREE.SphereGeometry(0.056, 12, 10), hairMat));
    bun.position.set(0, -0.032, -0.145);
    hairGroup.add(bun);

    const wrap = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.009, 8, 12), tieMat);
    wrap.position.set(0, -0.028, -0.125);
    hairGroup.add(wrap);
  } else {
    // Sleek athletic bob flaring slightly at nape
    for (const side of [-1, 1] as const) {
      const tuft = shadowify(new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.085, 8, 8), hairMat));
      tuft.position.set(side * 0.072, -0.068, -0.058);
      tuft.rotation.z = side * -0.18;
      tuft.rotation.x = 0.25;
      hairGroup.add(tuft);
    }
    const backBob = shadowify(new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.085, 0.06), hairMat));
    backBob.position.set(0, -0.065, -0.098);
    backBob.rotation.x = 0.2;
    hairGroup.add(backBob);
  }

  return hairGroup;
}

function buildHumanFrame(opts: {
  jerseyTex: THREE.CanvasTexture;
  sockTex: THREE.CanvasTexture;
  shortsColor: number;
  padShellColor: number;
  bootColor: number;
  wheelColor: number;
  wheelHubColor: number;
  accentColor: string;
  hairColor: string;
  skinTone: string;
  helmetPrimary: string;
  helmetSecondary: string;
  styleIndex: number;
  isReferee?: boolean;
  isPlayer?: boolean;
}) {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(d: T): T => {
    disposables.push(d);
    return d;
  };

  const makeMat = (params: THREE.MeshStandardMaterialParameters) =>
    track(new THREE.MeshStandardMaterial(params));

  const shadowify = (mesh: THREE.Mesh, cast = true, receive = true): THREE.Mesh => {
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    return mesh;
  };

  const root = new THREE.Group();
  const rigBody = new THREE.Group();
  root.add(rigBody);

  // Materials
  const jerseyMat = makeMat({ map: opts.jerseyTex, roughness: 0.68, metalness: 0.04 });
  const shortsMat = makeMat({ color: opts.shortsColor, roughness: 0.78, metalness: 0.04 });
  const skinMat = makeMat({ color: opts.skinTone, roughness: 0.66, metalness: 0.0 });
  const sockMat = makeMat({ map: opts.sockTex, roughness: 0.85, metalness: 0.0 });
  const padFoamMat = makeMat({ color: 0x18181b, roughness: 0.88, metalness: 0.05 });
  const padShellMat = makeMat({ color: opts.padShellColor, roughness: 0.34, metalness: 0.12 });
  const bootMat = makeMat({ color: opts.bootColor, roughness: 0.42, metalness: 0.08 });
  const soleMat = makeMat({ color: 0x0f172a, roughness: 0.72, metalness: 0.05 });
  const plateMat = makeMat({ color: 0xcbd5e1, roughness: 0.25, metalness: 0.85 });
  const wheelMat = makeMat({ color: opts.wheelColor, roughness: 0.4, metalness: 0.05 });
  const wheelHubMat = makeMat({ color: opts.wheelHubColor, roughness: 0.3, metalness: 0.45 });
  const toeStopMat = makeMat({ color: 0x334155, roughness: 0.88, metalness: 0.0 });
  const stripeMat = makeMat({ color: opts.accentColor, roughness: 0.4, metalness: 0.12 });
  const kneeMat = opts.isPlayer ? makeMat({ color: 0xf5f2ed, roughness: 0.4 }) : padShellMat;

  // Pelvis pivot sits at y = 0.90 m (upper thigh 0.40 + lower shin 0.31 + skate ankle cuff 0.19 = 0.90!)
  const pelvis = new THREE.Group();
  pelvis.position.set(0, 0.90, 0);
  rigBody.add(pelvis);

  // Sculpted athletic derby shorts & hip silhouette
  const hipMesh = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.172, 0.18, 16), shortsMat));
  hipMesh.scale.set(1.06, 1.0, 0.82);
  hipMesh.position.set(0, 0.03, 0);
  pelvis.add(hipMesh);

  // Team waist stripe belt
  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.158, 0.158, 0.03, 16), stripeMat);
  belt.scale.set(1.06, 1.0, 0.83);
  belt.position.set(0, 0.115, 0);
  pelvis.add(belt);

  // Shared leg geometries
  const thighGeo = track(createThighGeometry());
  const shinGeo = track(createShinGeometry());

  const buildLeg = (side: -1 | 1): LegRig => {
    const hipPivot = new THREE.Group();
    hipPivot.position.set(side * 0.106, -0.01, 0);
    pelvis.add(hipPivot);

    const thigh = shadowify(new THREE.Mesh(thighGeo, skinMat));
    thigh.scale.set(1.02, 1.0, 1.08);
    hipPivot.add(thigh);

    // Shorts leg cuff covering top of thigh
    const shortsLeg = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.094, 0.084, 0.15, 14), shortsMat));
    shortsLeg.position.set(0, -0.055, 0);
    hipPivot.add(shortsLeg);

    // Knee pivot at -0.40 -> world y = 0.50
    const kneePivot = new THREE.Group();
    kneePivot.position.set(0, -0.40, 0);
    hipPivot.add(kneePivot);

    const kneePad = createKneePad(kneeMat, padFoamMat, shadowify);
    if (opts.isPlayer) {
      thigh.scale.set(1.16, 1, 1.21);
      shortsLeg.scale.set(1.19, 1.12, 1.26);
      kneePad.scale.set(1.18, 1.12, 1.14);
    }
    kneePivot.add(kneePad);

    const shin = shadowify(new THREE.Mesh(shinGeo, sockMat));
    kneePivot.add(shin);

    // Ankle pivot at -0.31 -> world y = 0.19 (skate bottom rests exactly at y = 0!)
    const anklePivot = new THREE.Group();
    anklePivot.position.set(0, -0.31, 0);
    kneePivot.add(anklePivot);

    const skate = createQuadSkate(
      bootMat,
      soleMat,
      plateMat,
      wheelMat,
      wheelHubMat,
      toeStopMat,
      stripeMat,
      shadowify,
    );
    skate.group.position.set(0, -0.19, 0.01);
    anklePivot.add(skate.group);

    return { hipPivot, kneePivot, anklePivot, wheels: skate.wheels };
  };

  const leftLeg = buildLeg(1);
  const rightLeg = buildLeg(-1);

  // Torso pivot (hinges forward from waist y = 0.99 world -> 0.09 local in pelvis)
  const torsoPivot = new THREE.Group();
  torsoPivot.position.set(0, 0.09, 0);
  pelvis.add(torsoPivot);

  // Sculpted tapered jersey cylinder with `thetaStart = Math.PI * 0.5`!
  // This puts BACK (-Z) cleanly at u=0.25 and FRONT (+Z) cleanly at u=0.75, zero seam splits!
  // The player's tank curves into the shoulders; keep the jersey UV seam at the side.
  const torsoGeo = track(opts.isPlayer
    ? new THREE.LatheGeometry([
        [0.158, -0.215], [0.16, -0.155], [0.16, -0.097], [0.164, -0.04],
        [0.177, 0.023], [0.184, 0.081], [0.182, 0.146], [0.166, 0.206], [0.104, 0.246],
      ].map(([r, y]) => new THREE.Vector2(r, y)), 32, Math.PI * 0.5)
    : new THREE.CylinderGeometry(0.186, 0.148, 0.43, 24, 1, false, Math.PI * 0.5));
  const torsoMesh = shadowify(new THREE.Mesh(torsoGeo, jerseyMat));
  torsoMesh.scale.set(1.06, 1.0, 0.72);
  if (opts.isPlayer) {
    hipMesh.scale.set(1.2, 1, 0.98);
    belt.scale.set(1.2, 1, 0.98);
    torsoMesh.scale.set(1.16, 1, 0.88);
  }
  torsoMesh.position.set(0, 0.23, 0);
  torsoPivot.add(torsoMesh);

  // Smooth rounded shoulder bridge / trapezius cap so torso merges cleanly into neck & arms
  const shoulderCapMat = makeMat({
    color: opts.isReferee ? 0x0f172a : opts.helmetPrimary,
    roughness: 0.62,
    metalness: 0.06,
  });
  const shoulderBridge = shadowify(new THREE.Mesh(new THREE.CapsuleGeometry(0.088, 0.28, 8, 12), shoulderCapMat));
  shoulderBridge.rotation.z = Math.PI * 0.5;
  shoulderBridge.scale.set(1.0, 1.0, 1.12);
  shoulderBridge.position.set(0, 0.415, 0);
  torsoPivot.add(shoulderBridge);

  // Referee lanyard + shiny metal whistle hanging on chest (+Z)
  if (opts.isReferee) {
    const lanyardMat = makeMat({ color: 0x0f172a, roughness: 0.6 });
    const whistleMat = makeMat({ color: 0xe2e8f0, roughness: 0.18, metalness: 0.9 });
    const lanyard = new THREE.Mesh(new THREE.TorusGeometry(0.078, 0.008, 6, 16, Math.PI), lanyardMat);
    lanyard.position.set(0, 0.39, 0.095);
    lanyard.rotation.x = 0.55;
    lanyard.rotation.z = Math.PI;
    torsoPivot.add(lanyard);
    const whistle = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.022, 0.036), whistleMat);
    whistle.position.set(0, 0.305, 0.135);
    torsoPivot.add(whistle);
  }

  // Arms (shoulder width ~0.46 m -> pivots at x = ±0.23)
  const buildArm = (side: -1 | 1): ArmRig => {
    const shoulderPivot = new THREE.Group();
    shoulderPivot.position.set(side * 0.228, 0.40, 0);
    torsoPivot.add(shoulderPivot);

    // Rounded shoulder deltoid
    const deltoid = shadowify(new THREE.Mesh(new THREE.SphereGeometry(0.056, 12, 10), opts.isPlayer ? skinMat : shoulderCapMat));
    shoulderPivot.add(deltoid);

    // Upper arm
    const upperArm = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.038, 0.24, 10), skinMat));
    upperArm.position.set(0, -0.12, 0);
    shoulderPivot.add(upperArm);

    // Jersey sleeve trim band
    const sleeveBand = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.046, 0.065, 10), opts.isPlayer ? padFoamMat : stripeMat);
    sleeveBand.position.set(0, opts.isPlayer ? -0.135 : -0.04, 0);
    if (opts.isPlayer) {
      shoulderPivot.position.x = side * 0.242;
      shoulderPivot.scale.set(1.25, 1, 1.25);
      deltoid.scale.y = 1.22;
    }
    shoulderPivot.add(sleeveBand);

    // Elbow pivot
    const elbowPivot = new THREE.Group();
    elbowPivot.position.set(0, -0.245, 0);
    shoulderPivot.add(elbowPivot);

    // Protective elbow pad with molded shell
    const ePad = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.04, 0.088, 10), padFoamMat));
    elbowPivot.add(ePad);
    const eShell = shadowify(new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 8), padShellMat));
    eShell.scale.set(0.95, 1.08, 0.65);
    eShell.position.set(0, 0, -0.029);
    elbowPivot.add(eShell);

    // Forearm
    const forearm = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.029, 0.22, 10), skinMat));
    forearm.position.set(0, -0.115, 0);
    elbowPivot.add(forearm);

    // Protective wrist guard
    const wristGuard = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.033, 0.082, 10), padFoamMat));
    wristGuard.position.set(0, -0.185, 0);
    elbowPivot.add(wristGuard);

    // Gloved hand
    const hand = shadowify(new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), padFoamMat));
    hand.scale.set(0.86, 1.08, 0.96);
    hand.position.set(0, -0.245, 0.004);
    elbowPivot.add(hand);

    return { shoulderPivot, elbowPivot };
  };

  const leftArm = buildArm(1);
  const rightArm = buildArm(-1);

  // Neck + Head + Derby Helmet (head center at y = 0.60 local in torso -> ~1.59 m world; top of helmet ~1.77 m)
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.47, 0);
  torsoPivot.add(headPivot);

  const neck = shadowify(new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.056, 0.11, 10), skinMat));
  neck.position.set(0, 0.04, 0);
  headPivot.add(neck);

  const headCenter = new THREE.Group();
  headCenter.position.set(0, 0.155, 0.012);
  headPivot.add(headCenter);

  const frame = {
    root, rigBody, pelvis, torsoPivot, headPivot, headCenter,
    leftLeg, rightLeg, leftArm, rightArm, track, disposables, shadowify,
  };
  if (opts.isPlayer) {
    addPlayerHead(headCenter, skinMat, track);
    return frame;
  }

  const hairMat = makeMat({ color: opts.hairColor, roughness: 0.78, metalness: 0.05 });
  const tieMat = makeMat({ color: opts.helmetSecondary, roughness: 0.4, metalness: 0.15 });
  const helmetBaseMat = makeMat({ color: opts.helmetPrimary, roughness: 0.26, metalness: 0.2 });
  const visorMat = makeMat({ color: 0x0f172a, roughness: 0.32, metalness: 0.25 });
  const cranium = shadowify(new THREE.Mesh(new THREE.SphereGeometry(0.108, 16, 14), skinMat));
  cranium.scale.set(0.95, 1.06, 1.0);
  headCenter.add(cranium);

  // Expressive face details (+Z front)
  const eyeWhiteMat = track(new THREE.MeshBasicMaterial({ color: 0xf8fafc }));
  const irisMat = track(new THREE.MeshBasicMaterial({ color: 0x334155 }));
  const mouthMat = track(new THREE.MeshBasicMaterial({ color: 0x7c2d12 }));
  const browMat = track(new THREE.MeshStandardMaterial({ color: opts.hairColor, roughness: 0.9 }));

  for (const side of [-1, 1] as const) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.015, 8, 8), eyeWhiteMat);
    eye.scale.set(1.0, 0.88, 0.6);
    eye.position.set(side * 0.036, 0.008, 0.098);
    headCenter.add(eye);

    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.0085, 8, 8), irisMat);
    pupil.position.set(side * 0.036, 0.008, 0.106);
    headCenter.add(pupil);

    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.006, 0.008), browMat);
    brow.position.set(side * 0.037, 0.028, 0.099);
    brow.rotation.z = side * -0.1;
    headCenter.add(brow);
  }

  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.011, 0.028, 6), skinMat);
  nose.rotation.x = Math.PI * 0.5;
  nose.position.set(0, -0.012, 0.11);
  headCenter.add(nose);

  const smile = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.0038, 6, 10, Math.PI), mouthMat);
  smile.position.set(0, -0.038, 0.096);
  smile.rotation.z = Math.PI;
  headCenter.add(smile);

  // Expressive hair style peeking from under helmet
  const hair = createHairStyle(opts.styleIndex % 3, hairMat, tieMat, shadowify);
  headCenter.add(hair);

  // Protective glossy Derby Helmet Shell
  const helmetShell = shadowify(
    new THREE.Mesh(
      new THREE.SphereGeometry(0.128, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.62),
      helmetBaseMat,
    ),
  );
  helmetShell.scale.set(1.02, 1.04, 1.1);
  helmetShell.position.set(0, 0.018, -0.008);
  headCenter.add(helmetShell);

  // Rear protective skirt / ear-drop rim
  const rearRim = shadowify(
    new THREE.Mesh(new THREE.TorusGeometry(0.118, 0.015, 8, 20, Math.PI * 1.35), helmetBaseMat),
  );
  rearRim.rotation.x = Math.PI * 0.5;
  rearRim.rotation.z = Math.PI * 0.825;
  rearRim.position.set(0, -0.02, -0.018);
  headCenter.add(rearRim);

  // Small protective visor brim on front
  const visor = shadowify(new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.012, 0.045), visorMat));
  visor.position.set(0, 0.056, 0.118);
  visor.rotation.x = 0.24;
  headCenter.add(visor);

  // Chin straps
  for (const side of [-1, 1] as const) {
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.115, 0.012), padFoamMat);
    strap.position.set(side * 0.088, -0.055, 0.032);
    strap.rotation.z = side * 0.34;
    strap.rotation.x = -0.18;
    headCenter.add(strap);
  }

  return frame;
}

export function createSkaterRig(identity: SkaterIdentity, palette: TeamPalette): SkaterRig {
  // Capture the starting player, not the changing controller or star-pass recipient.
  const isPlayer = identity.isUser;
  const hash = hashString(identity.id + identity.number);
  const jerseyTex = createJerseyTexture(identity, palette);
  const sockTex = createSockTexture(palette.primary, palette.secondary);

  const frame = buildHumanFrame({
    jerseyTex,
    sockTex,
    shortsColor: 0x18181b,
    padShellColor: identity.team === 'home' ? 0x27272a : 0x0f172a,
    bootColor: 0x111827,
    wheelColor: new THREE.Color(palette.secondary).getHex(),
    wheelHubColor: new THREE.Color(palette.primary).getHex(),
    accentColor: palette.secondary,
    hairColor: identity.hairColor,
    skinTone: isPlayer ? '#e2a477' : identity.skinTone,
    isPlayer,
    helmetPrimary: palette.primary,
    helmetSecondary: palette.secondary,
    styleIndex: hash % 3,
  });

  frame.track(jerseyTex);
  frame.track(sockTex);

  // Scale realistically by skater heightScale
  frame.rigBody.scale.setScalar(identity.heightScale);

  // --- DYNAMIC SWAPPABLE HELMET COVERS (Star for Jammer, Stripe for Pivot!) ---
  const isAway = identity.team === 'away';
  const starDecalMat = frame.track(
    new THREE.MeshStandardMaterial({
      color: isAway ? 0xfacc15 : 0xffffff,
      roughness: 0.2,
      metalness: 0.35,
      emissive: new THREE.Color(isAway ? 0xf59e0b : palette.secondary),
      emissiveIntensity: isAway ? 0.44 : 0.3,
    }),
  );
  const starGeo = frame.track(createStarDecalGeometry(0.062, 0.027, 0.01));

  const jammerCoverGroup = new THREE.Group();
  // The player's stars attach directly to the black shell, leaving the artwork exposed.
  if (!isPlayer) {
    const starCoverTex = frame.track(
      isAway
        ? createStarCoverTexture('#f8fafc', '#0284c7', '#0f172a')
        : createStarCoverTexture(palette.secondary, '#ffffff', '#0f172a'),
    );
    const starCoverMat = frame.track(
      new THREE.MeshStandardMaterial({
        map: starCoverTex,
        roughness: isAway ? 0.22 : 0.32,
        metalness: isAway ? 0.16 : 0.25,
        emissive: new THREE.Color(isAway ? '#e0f2fe' : palette.secondary),
        emissiveIntensity: isAway ? 0.28 : 0.14,
      }),
    );
    const coverShell = new THREE.Mesh(
      frame.track(new THREE.SphereGeometry(0.133, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.63)),
      starCoverMat,
    );
    coverShell.scale.set(1.025, 1.045, 1.105);
    coverShell.position.set(0, 0.018, -0.008);
    jammerCoverGroup.add(coverShell);
  }

  // Crisp raised 3D stars on BOTH sides and TOP of helmet so Jammer reads unmistakably from any angle!
  const leftStar = new THREE.Mesh(starGeo, starDecalMat);
  leftStar.position.set(0.128, 0.055, -0.005);
  leftStar.rotation.set(0, Math.PI * 0.5, 0.26);

  const rightStar = new THREE.Mesh(starGeo, starDecalMat);
  rightStar.position.set(-0.128, 0.055, -0.005);
  rightStar.rotation.set(0, -Math.PI * 0.5, -0.26);

  const topStar = new THREE.Mesh(starGeo, starDecalMat);
  topStar.position.set(0, 0.156, -0.008);
  topStar.rotation.x = -Math.PI * 0.5;

  const backStar = new THREE.Mesh(starGeo, starDecalMat);
  backStar.scale.setScalar(0.85);
  backStar.position.set(0, 0.065, -0.141);
  backStar.rotation.set(0.28, Math.PI, 0);

  if (isPlayer) {
    for (const star of [leftStar, rightStar]) {
      star.scale.setScalar(0.67);
      const side = Math.sign(star.position.x);
      star.position.set(side * 0.117, 0.079, -0.004);
      star.rotation.set(-0.46, side * Math.PI * 0.5, 0, 'YXZ');
    }
    backStar.position.set(0, 0.032, -0.149);
    backStar.rotation.x = 0.1;
    topStar.position.y = 0.151;
    topStar.scale.setScalar(0.7);
  }
  jammerCoverGroup.add(leftStar, rightStar, topStar, backStar);
  frame.headCenter.add(jammerCoverGroup);

  // Toggleable 3D jersey stars (front chest corner + back collar) so only the active Jammer wears them after a Star Pass
  const jammerJerseyStars = new THREE.Group();
  const frontJerseyStar = new THREE.Mesh(starGeo, starDecalMat);
  frontJerseyStar.scale.setScalar(0.42);
  frontJerseyStar.position.set(0.09, 0.105, 0.097);
  frontJerseyStar.rotation.set(-0.06, 0.41, 0);

  const backJerseyStar = new THREE.Mesh(starGeo, starDecalMat);
  backJerseyStar.scale.setScalar(0.46);
  backJerseyStar.position.set(0, 0.388, -0.132);
  backJerseyStar.rotation.set(0.06, Math.PI, 0);
  if (isPlayer) {
    frontJerseyStar.position.z = 0.124;
    backJerseyStar.position.set(0, 0.431, -0.148);
    backJerseyStar.scale.setScalar(0.35);
    backJerseyStar.rotation.x = 0.43;
  }

  jammerJerseyStars.add(frontJerseyStar, backJerseyStar);
  frame.torsoPivot.add(jammerJerseyStars);

  // Pivot racing stripe cover
  const pivotCoverGroup = new THREE.Group();
  const pivotStripeMat = frame.track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.1,
      emissive: new THREE.Color(palette.accent),
      emissiveIntensity: 0.18,
    }),
  );
  const pivotStripe = new THREE.Mesh(
    frame.track(new THREE.TorusGeometry(0.131, 0.025, 8, 20, Math.PI * 1.05)),
    pivotStripeMat,
  );
  pivotStripe.rotation.y = Math.PI * 0.5;
  pivotStripe.rotation.z = -Math.PI * 0.025;
  pivotStripe.scale.set(1.11, 1.06, 1.25);
  pivotStripe.position.set(0, 0.018, -0.008);
  pivotCoverGroup.add(pivotStripe);
  frame.headCenter.add(pivotCoverGroup);

  // --- GROUND RINGS: User indicator & Lead Jammer Golden Aura ---
  const userRingMat = frame.track(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  const userRing = new THREE.Mesh(frame.track(new THREE.RingGeometry(0.46, 0.56, 32)), userRingMat);
  userRing.rotation.x = -Math.PI * 0.5;
  userRing.position.set(0, 0.022, 0);
  userRing.visible = identity.isUser;
  frame.root.add(userRing);

  const userArrowMat = frame.track(
    new THREE.MeshBasicMaterial({
      color: palette.secondary,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    }),
  );
  const userArrowShape = new THREE.Shape();
  userArrowShape.moveTo(0, 0.14);
  userArrowShape.lineTo(0.11, 0);
  userArrowShape.lineTo(-0.11, 0);
  userArrowShape.closePath();
  const userArrow = new THREE.Mesh(frame.track(new THREE.ShapeGeometry(userArrowShape)), userArrowMat);
  userArrow.rotation.x = -Math.PI * 0.5;
  userArrow.position.set(0, 0.025, 0.58);
  userArrow.rotation.z = Math.PI; // points +Z
  userArrow.visible = identity.isUser;
  frame.root.add(userArrow);

  const leadAuraGroup = new THREE.Group();
  const leadRingMat = frame.track(
    new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  const leadRing = new THREE.Mesh(frame.track(new THREE.RingGeometry(0.58, 0.72, 36)), leadRingMat);
  leadRing.rotation.x = -Math.PI * 0.5;
  leadRing.position.set(0, 0.028, 0);
  leadAuraGroup.add(leadRing);

  const leadInnerMat = frame.track(
    new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  const leadHalo = new THREE.Mesh(frame.track(new THREE.RingGeometry(0.32, 0.37, 24)), leadInnerMat);
  leadHalo.rotation.x = -Math.PI * 0.5;
  leadHalo.position.set(0, 1.92 * identity.heightScale, 0);
  leadAuraGroup.add(leadHalo);
  leadAuraGroup.visible = false;
  frame.root.add(leadAuraGroup);

  // --- OPPOSING / NON-USER JAMMER SUBTLE MARKERS (User remains primary focus) ---
  const awayJammerRingGroup = new THREE.Group();
  const awayRingColor = isAway ? 0x38bdf8 : 0xfbbf24;

  const awayJammerRingMat = frame.track(
    new THREE.MeshBasicMaterial({
      color: awayRingColor,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  const awayJammerRing = new THREE.Mesh(
    frame.track(new THREE.RingGeometry(0.42, 0.47, 32)),
    awayJammerRingMat,
  );
  awayJammerRing.rotation.x = -Math.PI * 0.5;
  awayJammerRing.position.set(0, 0.022, 0);
  awayJammerRingGroup.add(awayJammerRing);
  awayJammerRingGroup.visible = false;
  frame.root.add(awayJammerRingGroup);

  // Compact floating overhead ★ JAMMER #<number> sprite badge
  const jammerBadgeBaseY = 2.02 * identity.heightScale;
  const jammerBadgeTex = frame.track(createJammerBadgeTexture(identity.number, identity.team));
  const jammerBadgeMat = frame.track(
    new THREE.SpriteMaterial({
      map: jammerBadgeTex,
      transparent: true,
      opacity: 0.84,
      depthWrite: false,
      depthTest: true,
    }),
  );
  const jammerBadgeSprite = new THREE.Sprite(jammerBadgeMat);
  jammerBadgeSprite.scale.set(0.68, 0.34, 1);
  jammerBadgeSprite.position.set(0, jammerBadgeBaseY, 0);
  jammerBadgeSprite.renderOrder = 16;
  jammerBadgeSprite.visible = false;
  frame.root.add(jammerBadgeSprite);

  // Live state
  let currentRole: SkaterRole = identity.role;
  let userRingActive = identity.isUser;
  let leadActive = false;
  let recoilPitch = 0;
  let recoilRoll = 0;
  let wheelSpeed = 0;
  let targetTurnLean = 0;
  let animTime = (hash % 100) * 0.0628;
  let stridePhase = (hash % 64) * 0.1;
  let wheelAngle = 0;

  const syncJammerIndicators = (): void => {
    const showMarker = currentRole === 'jammer' && !userRingActive;
    awayJammerRingGroup.visible = showMarker;
    jammerBadgeSprite.visible = showMarker;
  };

  const setHelmetCover = (role: SkaterRole): void => {
    currentRole = role;
    const isJammer = role === 'jammer';
    jammerCoverGroup.visible = isJammer;
    jammerJerseyStars.visible = isJammer;
    pivotCoverGroup.visible = role === 'pivot';
    syncJammerIndicators();
  };
  setHelmetCover(currentRole);

  const setLeadGlow = (active: boolean): void => {
    leadActive = active;
    leadAuraGroup.visible = active;
  };

  const setUserRing = (active: boolean): void => {
    userRingActive = active;
    userRing.visible = active;
    userArrow.visible = active;
    syncJammerIndicators();
  };

  // Project the shove onto the skater's forward and sideways axes. Replace,
  // rather than add, so several simultaneous checks can't tip her over.
  const recoil: SkaterRig['recoil'] = (nx, nz, impact) => {
    const strength = impact === 'heavy' ? 0.38 : impact === 'light' ? 0.25 : 0.12;
    const sin = Math.sin(frame.root.rotation.y);
    const cos = Math.cos(frame.root.rotation.y);
    recoilPitch = (nx * sin + nz * cos) * strength;
    recoilRoll = (nz * sin - nx * cos) * strength;
  };

  const setWheelSpeed = (speed: number): void => {
    wheelSpeed = speed;
  };

  const setTurnLean = (leanRad: number): void => {
    targetTurnLean = Math.max(-0.3, Math.min(0.3, leanRad));
  };

  const allWheels = [...frame.leftLeg.wheels, ...frame.rightLeg.wheels];

  // Exact analytical pelvis height so the planted gliding skate rests flush on y = 0:
  // hipPivot sits at -0.01 inside pelvis, thigh = 0.40, shin = 0.31, ankle-to-wheel-bottom = 0.19.
  const floorLockedPelvisY = (plantHipX: number, plantKneeX: number): number =>
    0.20 + 0.31 * Math.cos(plantHipX + plantKneeX) + 0.40 * Math.cos(plantHipX);

  const updateAnimation = (
    pose: SkaterPose,
    dt: number,
    intensity = 1,
    phase?: number,
  ): void => {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    animTime += safeDt;
    const t = phase !== undefined ? phase : animTime;
    const k = Math.max(0, Math.min(1.6, intensity));

    // Spin quad skate wheels proportionally to linear speed (r = 0.031 m)
    const absSpeed = Math.abs(wheelSpeed);
    if (absSpeed > 0.01) {
      wheelAngle += (wheelSpeed / 0.031) * safeDt;
      for (const w of allWheels) {
        w.rotation.x = wheelAngle;
      }
    }

    // Distance-driven stride phase so push-offs match skate speed (no frantic jogging!)
    const strideScale = pose === 'sprint' ? 0.82 : 0.72;
    if (pose === 'skate' || pose === 'sprint') {
      stridePhase += Math.max(0, wheelSpeed) * safeDt * strideScale;
    }

    // Subtle ground ring pulse animations
    if (userRingActive) {
      const pulse = 1.0 + Math.sin(animTime * 4.2) * 0.045;
      userRing.scale.setScalar(pulse);
      userRingMat.opacity = 0.68 + Math.sin(animTime * 4.2) * 0.16;
    }
    if (leadActive) {
      const pulse = 1.0 + Math.sin(animTime * 6.5) * 0.09;
      leadRing.scale.setScalar(pulse);
      leadRingMat.opacity = 0.62 + Math.sin(animTime * 6.5) * 0.25;
      leadHalo.rotation.z = animTime * 2.2;
      leadHalo.scale.setScalar(0.95 + Math.sin(animTime * 7.5) * 0.08);
    }
    if (awayJammerRingGroup.visible) {
      awayJammerRingMat.opacity = 0.38 + Math.sin(animTime * 4.2) * 0.06;
      jammerBadgeSprite.position.y = jammerBadgeBaseY + Math.sin(animTime * 3.2) * 0.03;
    }

    // Reset baseline targets
    let pelvisX = 0;
    let pelvisY = floorLockedPelvisY(-0.14, 0.24);
    let pelvisZ = 0;
    let bodyRotZ = 0;
    let torsoX = 0.12;
    let torsoY = 0;
    let torsoZ = 0;
    let headX = -0.06;
    let lHipX = -0.14;
    let rHipX = -0.14;
    let lHipY = 0;
    let rHipY = 0;
    let lHipZ = 0.03;
    let rHipZ = -0.03;
    let lKneeX = 0.24;
    let rKneeX = 0.24;
    let lAnkleX = -0.10;
    let rAnkleX = -0.10;
    let lArmX = 0.12;
    let rArmX = -0.12;
    let lArmZ = 0.18;
    let rArmZ = -0.18;
    let lElbowX = -1.32;
    let rElbowX = -1.32;

    switch (pose) {
      case 'idle': {
        const breath = Math.sin(t * 2.4);
        lHipX = -0.18;
        rHipX = -0.16;
        lKneeX = 0.30;
        rKneeX = 0.28;
        lAnkleX = -(lHipX + lKneeX);
        rAnkleX = -(rHipX + rKneeX);
        pelvisY = floorLockedPelvisY(lHipX, lKneeX) + breath * 0.005;
        torsoX = 0.16 + breath * 0.018;
        headX = -0.10;
        lArmX = 0.10;
        rArmX = 0.08;
        lArmZ = 0.20;
        rArmZ = -0.20;
        lElbowX = -1.35;
        rElbowX = -1.35;
        break;
      }

      case 'skate':
      case 'sprint': {
        const isSprint = pose === 'sprint';
        // Smooth low derby glide when moving slowly (< 1 m/s), full push-off once rolling
        const speedAmp = Math.max(0, Math.min(1, (absSpeed - 0.35) / 1.4));
        const glideAmp = speedAmp * Math.min(1.15, Math.max(0.65, k));
        const s = Math.sin(stridePhase);
        const lPush = Math.pow(Math.max(0, s), 0.8) * glideAmp;
        const rPush = Math.pow(Math.max(0, -s), 0.8) * glideAmp;

        const baseHip = isSprint ? -0.46 : -0.34;
        const baseKnee = isSprint ? 0.86 : 0.64;
        const pushBack = isSprint ? 0.44 : 0.34;
        const pushOut = isSprint ? 0.36 : 0.28;
        const toeOut = isSprint ? 0.30 : 0.22;

        // Shift pelvis over the planted gliding skate while the opposite leg pushes out-and-back
        pelvisX = -s * (isSprint ? 0.06 : 0.055) * glideAmp;
        pelvisY = floorLockedPelvisY(baseHip, baseKnee);
        bodyRotZ = -s * (isSprint ? 0.065 : 0.048) * glideAmp;
        torsoX = (isSprint ? 0.50 : 0.36) + 0.05 * glideAmp;
        torsoY = -s * (isSprint ? 0.14 : 0.09) * glideAmp;
        headX = -torsoX * 0.78;

        // Left leg (+X side)
        lHipX = baseHip + lPush * pushBack;
        lHipZ = 0.04 + lPush * pushOut;
        lHipY = lPush * toeOut;
        lKneeX = baseKnee - lPush * (isSprint ? 0.28 : 0.22);
        lAnkleX = -(lHipX + lKneeX) + lPush * 0.14;

        // Right leg (-X side)
        rHipX = baseHip + rPush * pushBack;
        rHipZ = -0.04 - rPush * pushOut;
        rHipY = -rPush * toeOut;
        rKneeX = baseKnee - rPush * (isSprint ? 0.28 : 0.22);
        rAnkleX = -(rHipX + rKneeX) + rPush * 0.14;

        // Compact athletic derby arms (~75°–100° bent elbows, opposite balance swing)
        const armSwing = (isSprint ? 0.46 : 0.32) * glideAmp;
        lArmX = -0.10 + s * armSwing;
        rArmX = -0.10 - s * armSwing;
        lArmZ = 0.18 + lPush * 0.06;
        rArmZ = -0.18 - rPush * 0.06;
        lElbowX = -(isSprint ? 1.56 : 1.40) - Math.max(0, -s) * 0.14 * glideAmp;
        rElbowX = -(isSprint ? 1.56 : 1.40) - Math.max(0, s) * 0.14 * glideAmp;
        break;
      }

      case 'juke': {
        const sway = Math.sin(t * 14) * 0.75 + 0.25;
        lHipX = -0.46;
        rHipX = -0.42;
        lKneeX = 0.84;
        rKneeX = 0.76;
        lAnkleX = -(lHipX + lKneeX);
        rAnkleX = -(rHipX + rKneeX);
        pelvisY = floorLockedPelvisY(lHipX, lKneeX);
        pelvisX = sway * 0.065;
        bodyRotZ = sway * 0.22;
        torsoX = 0.44;
        torsoZ = -sway * 0.18;
        torsoY = sway * 0.24;
        headX = -0.34;
        lHipZ = 0.20;
        rHipZ = -0.20;
        lArmX = -0.22;
        rArmX = 0.26;
        lArmZ = 0.42;
        rArmZ = -0.36;
        lElbowX = -1.42;
        rElbowX = -1.52;
        break;
      }

      case 'spin': {
        // Sleek tight athletic tuck silhouette; yaw spin comes solely from controller visualYaw!
        lHipX = -0.32;
        rHipX = -0.32;
        lKneeX = 0.58;
        rKneeX = 0.58;
        lAnkleX = -(lHipX + lKneeX);
        rAnkleX = -(rHipX + rKneeX);
        pelvisY = floorLockedPelvisY(lHipX, lKneeX);
        torsoX = 0.26;
        headX = -0.18;
        lHipZ = 0.05;
        rHipZ = -0.05;
        lArmX = -0.26;
        rArmX = -0.26;
        lArmZ = 0.12;
        rArmZ = -0.12;
        lElbowX = -1.68;
        rElbowX = -1.68;
        break;
      }

      case 'jump': {
        // Athletic tucked Apex Jump silhouette!
        pelvisY = 0.96;
        torsoX = 0.42;
        headX = -0.32;
        lHipX = -0.92;
        rHipX = -0.78;
        lHipZ = 0.12;
        rHipZ = -0.12;
        lKneeX = 1.24;
        rKneeX = 1.05;
        lAnkleX = -0.2;
        rAnkleX = -0.2;
        lArmX = -0.58;
        rArmX = -0.48;
        lArmZ = 0.46;
        rArmZ = -0.46;
        lElbowX = -1.32;
        rElbowX = -1.32;
        break;
      }

      case 'hit': {
        // Explosive legal hip/shoulder check lunge!
        lHipX = -0.48;
        rHipX = -0.26;
        lKneeX = 0.82;
        rKneeX = 0.48;
        lAnkleX = -(lHipX + lKneeX);
        rAnkleX = -(rHipX + rKneeX);
        pelvisY = floorLockedPelvisY(lHipX, lKneeX);
        bodyRotZ = -0.18;
        torsoX = 0.36;
        torsoY = -0.34;
        torsoZ = 0.16;
        headX = -0.24;
        lHipZ = 0.18;
        rHipZ = -0.22;
        lArmX = -0.32;
        rArmX = 0.22;
        lArmZ = 0.12;
        rArmZ = -0.14;
        lElbowX = -1.58;
        rElbowX = -1.62;
        break;
      }

      case 'stumble': {
        const wob = Math.sin(t * 18);
        lHipX = -0.28;
        rHipX = -0.12;
        lKneeX = 0.50;
        rKneeX = 0.26;
        lAnkleX = -(lHipX + lKneeX);
        rAnkleX = -(rHipX + rKneeX);
        pelvisY = floorLockedPelvisY(lHipX, lKneeX);
        bodyRotZ = wob * 0.20;
        torsoX = -0.16 + wob * 0.12;
        torsoZ = wob * 0.16;
        headX = 0.12;
        lArmX = -0.75 + wob * 0.22;
        rArmX = -0.68 - wob * 0.22;
        lArmZ = 0.68;
        rArmZ = -0.68;
        lElbowX = -0.85;
        rElbowX = -0.85;
        break;
      }

      case 'calloff': {
        // Authentic WFTDA Lead Jammer Call-Off: repeated hands-on-hips tap!
        const tap = Math.abs(Math.sin(t * 14));
        lHipX = -0.20;
        rHipX = -0.20;
        lKneeX = 0.34;
        rKneeX = 0.34;
        lAnkleX = -(lHipX + lKneeX);
        rAnkleX = -(rHipX + rKneeX);
        pelvisY = floorLockedPelvisY(lHipX, lKneeX);
        torsoX = 0.20;
        headX = -0.12;
        lArmX = 0.12;
        rArmX = 0.12;
        lArmZ = 0.54 + tap * 0.22;
        rArmZ = -0.54 - tap * 0.22;
        lElbowX = -1.55;
        rElbowX = -1.55;
        break;
      }

      case 'box': {
        // Sit back onto the chair: the old squat left the skates in front of the seat.
        pelvisY = isPlayer ? 0.49 : 0.50;
        pelvisZ = -0.04;
        torsoX = 0.04;
        headX = 0.02;
        lHipX = -1.52;
        rHipX = -1.52;
        lHipZ = 0.08;
        rHipZ = -0.08;
        lKneeX = 1.58;
        rKneeX = 1.58;
        lAnkleX = -0.06;
        rAnkleX = -0.06;
        lArmX = -0.18;
        rArmX = -0.18;
        lArmZ = 0.28;
        rArmZ = -0.28;
        lElbowX = -1.05;
        rElbowX = -1.05;
        break;
      }
    }

    // Only the upper body reacts; the skates and team markers stay anchored.
    torsoX += recoilPitch;
    torsoZ += recoilRoll;
    const decay = Math.exp(-12 * safeDt);
    recoilPitch *= decay;
    recoilRoll *= decay;

    // Smooth exponential blending for fluid motion
    const blend = Math.min(1, safeDt * 14);
    const lerp = (cur: number, target: number) => cur + (target - cur) * blend;

    frame.pelvis.position.x = lerp(frame.pelvis.position.x, pelvisX);
    frame.pelvis.position.y = lerp(frame.pelvis.position.y, pelvisY);
    frame.pelvis.position.z = lerp(frame.pelvis.position.z, pelvisZ);

    // Smooth banking into turns / lateral cuts + head counter-roll so gaze stays level!
    const nextLean = lerp(frame.rigBody.rotation.z, targetTurnLean);
    frame.rigBody.rotation.z = nextLean;
    frame.headPivot.rotation.z = -nextLean * 0.45;

    // Never double-spin rigBody.rotation.y inside skaterModel (controller applies Mohawk visualYaw)
    frame.rigBody.rotation.y = lerp(frame.rigBody.rotation.y, 0);

    frame.pelvis.rotation.z = lerp(frame.pelvis.rotation.z, bodyRotZ);
    frame.torsoPivot.rotation.x = lerp(frame.torsoPivot.rotation.x, torsoX);
    frame.torsoPivot.rotation.y = lerp(frame.torsoPivot.rotation.y, torsoY);
    frame.torsoPivot.rotation.z = lerp(frame.torsoPivot.rotation.z, torsoZ);
    frame.headPivot.rotation.x = lerp(frame.headPivot.rotation.x, headX);

    frame.leftLeg.hipPivot.rotation.x = lerp(frame.leftLeg.hipPivot.rotation.x, lHipX);
    frame.rightLeg.hipPivot.rotation.x = lerp(frame.rightLeg.hipPivot.rotation.x, rHipX);
    frame.leftLeg.hipPivot.rotation.y = lerp(frame.leftLeg.hipPivot.rotation.y, lHipY);
    frame.rightLeg.hipPivot.rotation.y = lerp(frame.rightLeg.hipPivot.rotation.y, rHipY);
    frame.leftLeg.hipPivot.rotation.z = lerp(frame.leftLeg.hipPivot.rotation.z, lHipZ);
    frame.rightLeg.hipPivot.rotation.z = lerp(frame.rightLeg.hipPivot.rotation.z, rHipZ);
    frame.leftLeg.kneePivot.rotation.x = lerp(frame.leftLeg.kneePivot.rotation.x, lKneeX);
    frame.rightLeg.kneePivot.rotation.x = lerp(frame.rightLeg.kneePivot.rotation.x, rKneeX);
    frame.leftLeg.anklePivot.rotation.x = lerp(frame.leftLeg.anklePivot.rotation.x, lAnkleX);
    frame.rightLeg.anklePivot.rotation.x = lerp(frame.rightLeg.anklePivot.rotation.x, rAnkleX);

    frame.leftArm.shoulderPivot.rotation.x = lerp(frame.leftArm.shoulderPivot.rotation.x, lArmX);
    frame.rightArm.shoulderPivot.rotation.x = lerp(frame.rightArm.shoulderPivot.rotation.x, rArmX);
    frame.leftArm.shoulderPivot.rotation.z = lerp(frame.leftArm.shoulderPivot.rotation.z, lArmZ);
    frame.rightArm.shoulderPivot.rotation.z = lerp(frame.rightArm.shoulderPivot.rotation.z, rArmZ);
    frame.leftArm.elbowPivot.rotation.x = lerp(frame.leftArm.elbowPivot.rotation.x, lElbowX);
    frame.rightArm.elbowPivot.rotation.x = lerp(frame.rightArm.elbowPivot.rotation.x, rElbowX);
  };

  const dispose = (): void => {
    for (const d of frame.disposables) {
      d.dispose();
    }
  };

  return {
    group: frame.root,
    setHelmetCover,
    setLeadGlow,
    setUserRing,
    recoil,
    setWheelSpeed,
    setTurnLean,
    updateAnimation,
    dispose,
  };
}

const REF_VARIANTS = [
  { hairColor: '#1e293b', skinTone: '#e0a880', styleIndex: 1, scale: 1.01 },
  { hairColor: '#5c3a21', skinTone: '#8d5524', styleIndex: 0, scale: 1.03 },
  { hairColor: '#a16207', skinTone: '#f1c27d', styleIndex: 2, scale: 0.99 },
  { hairColor: '#0f172a', skinTone: '#c68642', styleIndex: 1, scale: 1.02 },
  { hairColor: '#7c2d12', skinTone: '#ffdbac', styleIndex: 0, scale: 1.0 },
];

export function createRefereeRig(variantIndex = 0): RefereeRig {
  const variant = REF_VARIANTS[Math.abs(Math.floor(variantIndex)) % REF_VARIANTS.length];
  const zebraTex = createZebraTexture();
  const sockTex = createSockTexture('#0f172a', '#f8fafc');

  const frame = buildHumanFrame({
    jerseyTex: zebraTex,
    sockTex,
    shortsColor: 0x0f172a,
    padShellColor: 0x0f172a,
    bootColor: 0x0f172a,
    wheelColor: 0xf8fafc,
    wheelHubColor: 0xef4444,
    accentColor: '#f8fafc',
    hairColor: variant.hairColor,
    skinTone: variant.skinTone,
    helmetPrimary: '#0f172a',
    helmetSecondary: '#f8fafc',
    styleIndex: variant.styleIndex,
    isReferee: true,
  });

  frame.track(zebraTex);
  frame.track(sockTex);
  frame.rigBody.scale.setScalar(variant.scale);

  const allWheels = [...frame.leftLeg.wheels, ...frame.rightLeg.wheels];
  let animTime = 0;
  let wheelAngle = 0;

  const updateAnimation = (
    speed: number,
    dt: number,
    signaling: RefereeSignal = 'none',
  ): void => {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    animTime += safeDt;

    if (Math.abs(speed) > 0.01) {
      wheelAngle += (speed / 0.031) * safeDt;
      for (const w of allWheels) {
        w.rotation.x = wheelAngle;
      }
    }

    const skating = Math.min(1, Math.abs(speed) / 5.5);
    const freq = 4.6 + skating * 3.0;
    const s = Math.sin(animTime * freq) * skating;
    const c = Math.cos(animTime * freq) * skating;

    const blend = Math.min(1, safeDt * 14);
    const lerp = (cur: number, target: number) => cur + (target - cur) * blend;

    frame.pelvis.position.y = lerp(frame.pelvis.position.y, 0.86 + Math.abs(c) * 0.025);
    frame.torsoPivot.rotation.x = lerp(frame.torsoPivot.rotation.x, 0.14 + skating * 0.22);
    frame.pelvis.rotation.z = lerp(frame.pelvis.rotation.z, s * 0.06);

    frame.leftLeg.hipPivot.rotation.x = lerp(frame.leftLeg.hipPivot.rotation.x, -0.18 - s * 0.36);
    frame.rightLeg.hipPivot.rotation.x = lerp(frame.rightLeg.hipPivot.rotation.x, -0.18 + s * 0.36);
    frame.leftLeg.kneePivot.rotation.x = lerp(frame.leftLeg.kneePivot.rotation.x, 0.28 + Math.max(0, -s) * 0.35);
    frame.rightLeg.kneePivot.rotation.x = lerp(frame.rightLeg.kneePivot.rotation.x, 0.28 + Math.max(0, s) * 0.35);

    // Distinct official referee arm signals!
    let lArmX = s * 0.42;
    let rArmX = -s * 0.42;
    let lArmZ = 0.2;
    let rArmZ = -0.2;
    let lElbowX = -0.6;
    let rElbowX = -0.6;

    if (signaling === 'lead') {
      // Point cleanly toward Lead Jammer
      rArmX = -1.45;
      rArmZ = -0.2;
      rElbowX = -0.08;
      lArmX = 0.1;
      lArmZ = 0.24;
    } else if (signaling === 'penalty') {
      // Authoritative raised penalty signal arm
      rArmX = -2.8;
      rArmZ = -0.25;
      rElbowX = -0.12;
      lArmX = -0.6;
      lArmZ = 0.3;
    } else if (signaling === 'jam_end') {
      // WFTDA 4-whistle stop: arms crossing rhythmically overhead!
      const wave = Math.sin(animTime * 11) * 0.32;
      lArmX = -2.55;
      rArmX = -2.55;
      lArmZ = -0.35 + wave;
      rArmZ = 0.35 - wave;
      lElbowX = -0.3;
      rElbowX = -0.3;
    }

    frame.leftArm.shoulderPivot.rotation.x = lerp(frame.leftArm.shoulderPivot.rotation.x, lArmX);
    frame.rightArm.shoulderPivot.rotation.x = lerp(frame.rightArm.shoulderPivot.rotation.x, rArmX);
    frame.leftArm.shoulderPivot.rotation.z = lerp(frame.leftArm.shoulderPivot.rotation.z, lArmZ);
    frame.rightArm.shoulderPivot.rotation.z = lerp(frame.rightArm.shoulderPivot.rotation.z, rArmZ);
    frame.leftArm.elbowPivot.rotation.x = lerp(frame.leftArm.elbowPivot.rotation.x, lElbowX);
    frame.rightArm.elbowPivot.rotation.x = lerp(frame.rightArm.elbowPivot.rotation.x, rElbowX);
  };

  const dispose = (): void => {
    for (const d of frame.disposables) {
      d.dispose();
    }
  };

  return {
    group: frame.root,
    updateAnimation,
    dispose,
  };
}
