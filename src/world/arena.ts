import * as THREE from 'three';
import ffByWarmerSunUrl from '../assets/brand/ff-by-warmersun-banner.png';
import ffLockupUrl from '../assets/brand/ff-lockup-horizontal-banner.png';
import ffMarkUrl from '../assets/brand/ff-mark-footer.png';
import ffWordmarkUrl from '../assets/brand/ff-wordmark-banner.png';
import warmerSunHorizonUrl from '../assets/brand/warmersun-horizon-banner.jpg';
import warmerSunTextUrl from '../assets/brand/warmersun-text.png';
import {
  getInnerBoundaryPoints,
  getOuterBoundaryPoints,
  getPenaltyBoxSeats,
  getTrackBoundsAt,
  TRACK_CONSTANTS,
  TRACK_LENGTH,
} from '../track/geometry';
import type { JumbotronState } from '../types';

export interface ArenaHandle {
  update(dt: number, elapsed: number, jumbotronState: JumbotronState): void;
  triggerCrowdCheer(intensity?: number): void;
  setTeamNames(home: string, away: string, homeColor?: string, awayColor?: string): void;
  setJumbotronVisible(visible: boolean): void;
  envRT: THREE.WebGLRenderTarget;
  dispose(): void;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function hash2(x: number, y: number, seed: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return s - Math.floor(s);
}

function smoothNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Procedural 512x512 varnished maple hardwood floor albedo + bump + roughness maps */
function createMapleFloorTextures(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const aCtx = albedoCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;
  const bImg = bCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const plankRows = 16; // 32 px per plank strip
  const rowH = size / plankRows;

  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / rowH);
    const localY = y - row * rowH;
    const rowOffset = Math.floor(hash2(row, 1.3, 9.1) * size);
    const segLen = 170 + Math.floor(hash2(row, 2.7, 4.4) * 140);

    // Distance to horizontal plank seam
    const seamY = Math.min(localY, rowH - localY);
    const hSeam = seamY < 1.2 ? 1.0 - seamY / 1.2 : 0.0;

    for (let x = 0; x < size; x++) {
      const shiftedX = (x + rowOffset) % size;
      const seg = Math.floor(shiftedX / segLen);
      const localX = shiftedX - seg * segLen;
      const seamX = Math.min(localX, segLen - localX);
      const vSeam = seamX < 1.1 ? 1.0 - seamX / 1.1 : 0.0;
      const seam = Math.max(hSeam, vSeam * 0.85);

      const plankSeed = hash2(row * 13.7, seg * 29.1, 3.3);
      const toneShift = (plankSeed - 0.5) * 34; // realistic maple board variation
      const warmShift = (hash2(row * 7.1, seg * 17.9, 12.6) - 0.5) * 14;

      // Fine elongated wood grain along X
      const u = x / size;
      const v = y / size;
      const warp = smoothNoise(u * 6, v * 12, plankSeed * 40) * 1.4;
      const grainA = Math.sin((localY * 0.55 + warp * 4.5 + plankSeed * 15) * 1.4) * 0.5 + 0.5;
      const grainB = smoothNoise(u * 26 + plankSeed * 11, v * 6, 21.4);
      const grain = grainA * 0.45 + grainB * 0.55;

      // Subtle dark skate-wheel scuff streaks
      const scuffNoise = smoothNoise(u * 14, v * 14, 71.2);
      const scuffLine = smoothNoise(u * 3 + v * 2.2, v * 18 - u * 1.5, 99.7);
      const scuff = scuffNoise > 0.72 && scuffLine > 0.74 ? (scuffLine - 0.74) * 1.4 : 0;

      // Honey-maple warm base color
      const baseR = 204 + toneShift + warmShift + (grain - 0.5) * 20;
      const baseG = 158 + toneShift * 0.82 + warmShift * 0.3 + (grain - 0.5) * 16;
      const baseB = 104 + toneShift * 0.58 - warmShift * 0.35 + (grain - 0.5) * 12;

      const idx = (y * size + x) * 4;
      aImg.data[idx] = clamp(Math.round(baseR * (1 - seam * 0.38) - scuff * 32), 40, 248);
      aImg.data[idx + 1] = clamp(Math.round(baseG * (1 - seam * 0.4) - scuff * 30), 32, 232);
      aImg.data[idx + 2] = clamp(Math.round(baseB * (1 - seam * 0.44) - scuff * 24), 24, 196);
      aImg.data[idx + 3] = 255;

      // Bump height: bevel at seams, subtle wood pore modulation
      const bv = clamp(Math.round(168 + (grain - 0.5) * 26 - seam * 115 - scuff * 14), 16, 248);
      bImg.data[idx] = bv;
      bImg.data[idx + 1] = bv;
      bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;

      // Roughness: varnished maple is satin-gloss (~0.30-0.44), scuffs slightly rougher, seams matte
      const rv = clamp(
        Math.round(78 + (1 - grain) * 24 + (plankSeed - 0.5) * 18 + seam * 110 + scuff * 58),
        52,
        235,
      );
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.repeat.set(7, 5);
  map.anisotropy = Math.min(8, maxAnisotropy);

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(7, 5);
  bumpMap.anisotropy = Math.min(8, maxAnisotropy);

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(7, 5);
  roughnessMap.anisotropy = Math.min(8, maxAnisotropy);

  return { map, bumpMap, roughnessMap };
}

/** Build a closed flat ribbon BufferGeometry from an ordered loop of XZ points */
function buildClosedRibbonGeometry(
  loopPoints: THREE.Vector3[],
  halfWidth: number,
  y: number,
): THREE.BufferGeometry {
  const n = loopPoints.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const pPrev = loopPoints[(i - 1 + n) % n];
    const pCurr = loopPoints[i % n];
    const pNext = loopPoints[(i + 1) % n];

    const tx = pNext.x - pPrev.x;
    const tz = pNext.z - pPrev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    // Outward normal for CCW loop viewed from +Y
    const nx = -tz / tLen;
    const nz = tx / tLen;

    positions.push(pCurr.x - nx * halfWidth, y, pCurr.z - nz * halfWidth);
    positions.push(pCurr.x + nx * halfWidth, y, pCurr.z + nz * halfWidth);
    const u = i / n;
    uvs.push(u * 20, 0, u * 20, 1);

    if (i < n) {
      const a = i * 2;
      const b = i * 2 + 1;
      const c = i * 2 + 2;
      const d = i * 2 + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Build a closed painted track surface strip between inner and outer loops */
function buildTrackSurfaceGeometry(
  innerPts: THREE.Vector3[],
  outerPts: THREE.Vector3[],
  y: number,
): THREE.BufferGeometry {
  const n = innerPts.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const pIn = innerPts[i % n];
    const pOut = outerPts[i % n];
    positions.push(pIn.x, y, pIn.z);
    positions.push(pOut.x, y, pOut.z);
    const u = i / n;
    uvs.push(u * 12, 0, u * 12, 1);

    if (i < n) {
      const a = i * 2;
      const b = i * 2 + 1;
      const c = i * 2 + 2;
      const d = i * 2 + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Procedural braided rope texture for the WFTDA boundary ropes */
function createRopeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 128, 64);

  // Diagonal high-vis orange/slate braided strands
  ctx.lineWidth = 10;
  for (let x = -64; x < 192; x += 24) {
    ctx.strokeStyle = '#f97316';
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 42, 64);
    ctx.stroke();

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x + 12, 0);
    ctx.lineTo(x + 54, 64);
    ctx.stroke();
    ctx.lineWidth = 10;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.repeat.set(95, 1);
  return tex;
}

/** Procedural center infield derby crest decal (transparent PNG-style canvas) */
function createInfieldCrestTexture(
  homeColor = '#e11d48',
  awayColor = '#0284c7',
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 1024, 512);

  const cx = 512;
  const cy = 256;

  // Outer painted emblem oval (subtle distressed arena print opacity)
  ctx.save();
  ctx.globalAlpha = 0.88;

  // Deep navy outer ring
  ctx.beginPath();
  ctx.ellipse(cx, cy, 440, 195, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.lineWidth = 14;
  ctx.strokeStyle = '#f8fafc';
  ctx.stroke();

  // Inner accent rings (Home & Away split)
  ctx.beginPath();
  ctx.ellipse(cx, cy, 408, 168, 0, Math.PI * 0.5, Math.PI * 1.5);
  ctx.lineWidth = 8;
  ctx.strokeStyle = homeColor;
  ctx.stroke();

  ctx.beginPath();
  ctx.ellipse(cx, cy, 408, 168, 0, -Math.PI * 0.5, Math.PI * 0.5);
  ctx.lineWidth = 8;
  ctx.strokeStyle = awayColor;
  ctx.stroke();

  // Stylized radial speed rays
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, 396, 158, 0, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#1e293b';
  ctx.globalAlpha = 0.5;
  for (let i = 0; i < 16; i++) {
    const a0 = (i / 16) * Math.PI * 2;
    const a1 = a0 + Math.PI / 16;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a0) * 520, cy + Math.sin(a0) * 260);
    ctx.lineTo(cx + Math.cos(a1) * 520, cy + Math.sin(a1) * 260);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Winged star emblem
  ctx.fillStyle = '#facc15';
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 5;
  ctx.beginPath();
  const spikes = 5;
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? 74 : 30;
    const angle = (i * Math.PI) / spikes - Math.PI / 2;
    const px = cx + Math.cos(angle) * r;
    const py = cy - 64 + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Wing chevrons flanking star
  for (const side of [-1, 1]) {
    for (let w = 0; w < 3; w++) {
      ctx.fillStyle = side === -1 ? homeColor : awayColor;
      const wx = cx + side * (98 + w * 26);
      const wy = cy - 78 + w * 16;
      ctx.beginPath();
      ctx.moveTo(wx, wy);
      ctx.lineTo(wx + side * (110 - w * 22), wy - 14);
      ctx.lineTo(wx + side * (90 - w * 20), wy + 12);
      ctx.lineTo(wx, wy + 10);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Bold typography
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 84px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#0b1220';
  ctx.fillText('FLAT TRACK', cx + 4, cy + 44);
  ctx.fillStyle = '#f8fafc';
  ctx.fillText('FLAT TRACK', cx, cy + 40);

  ctx.font = '800 44px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#facc15';
  ctx.fillText('ROLLER DERBY • ARENA', cx, cy + 108);

  // Small quad-skate wheel pair dots at bottom
  for (const dx of [-285, 285]) {
    ctx.beginPath();
    ctx.arc(cx + dx, cy + 104, 14, 0, Math.PI * 2);
    ctx.fillStyle = dx < 0 ? homeColor : awayColor;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#f8fafc';
    ctx.stroke();
  }

  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Colorful dasher board league banner CanvasTexture */
function createBannerTexture(
  title: string,
  subtitle: string,
  bgA: string,
  bgB: string,
  accent: string,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 512, 128);
  grad.addColorStop(0, bgA);
  grad.addColorStop(1, bgB);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 128);

  // Dynamic diagonal stripes
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.22;
  for (let x = -40; x < 560; x += 96) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 36, 0);
    ctx.lineTo(x - 16, 128);
    ctx.lineTo(x - 52, 128);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Top & bottom trim bars
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 512, 8);
  ctx.fillRect(0, 120, 512, 8);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 46px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillText(title, 258, 56);
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(title, 256, 54);

  ctx.font = '700 21px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = accent;
  ctx.fillText(subtitle, 256, 94);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawImageContain(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  maxW: number,
  maxH: number,
  align: 'left' | 'center' | 'right' = 'center',
): { dx: number; dy: number; dw: number; dh: number } {
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  if (nw <= 0 || nh <= 0) return { dx: x, dy: y, dw: 0, dh: 0 };
  const scale = Math.min(maxW / nw, maxH / nh);
  const dw = nw * scale;
  const dh = nh * scale;
  const dx = align === 'left' ? x : align === 'right' ? x + maxW - dw : x + (maxW - dw) * 0.5;
  const dy = y + (maxH - dh) * 0.5;
  ctx.drawImage(img, dx, dy, dw, dh);
  return { dx, dy, dw, dh };
}

function loadBrandImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}

function paintGoldAdRails(ctx: CanvasRenderingContext2D, w: number, h: number, color = '#d4a259'): void {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, 7);
  ctx.fillRect(0, h - 7, w, 7);
  ctx.fillStyle = 'rgba(255, 244, 214, 0.25)';
  ctx.fillRect(0, 7, w, 1.5);
  ctx.fillRect(0, h - 8.5, w, 1.5);
}

function paintAdSheen(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.032)';
  for (let x = -80; x < w + 120; x += 220) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 68, 0);
    ctx.lineTo(x - 24, h);
    ctx.lineTo(x - 92, h);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function createBrandAdTexture(
  maxAnisotropy: number,
  isDisposed: () => boolean,
  imageUrls: readonly string[],
  paint: (ctx: CanvasRenderingContext2D, w: number, h: number, imgs: HTMLImageElement[] | null) => void,
): THREE.CanvasTexture {
  const w = 1024;
  const h = 200;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Immediate styled stadium ad so frame 0 is never blank.
  paint(ctx, w, h, null);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;

  if (imageUrls.length > 0 && typeof Image !== 'undefined') {
    Promise.all(imageUrls.map(loadBrandImage))
      .then((imgs) => {
        if (isDisposed()) return;
        paint(ctx, w, h, imgs);
        tex.needsUpdate = true;
      })
      .catch(() => {
        // Keep fallback stadium paint if image loading fails.
      });
  }

  return tex;
}

/** Procedural penalty box hazard stripe floor texture */
function createHazardFloorTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, 512, 128);

  // Diagonal amber hazard border strips along edges
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, 512, 18);
  ctx.rect(0, 110, 512, 18);
  ctx.clip();
  ctx.fillStyle = '#f59e0b';
  for (let x = -40; x < 560; x += 36) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 18, 0);
    ctx.lineTo(x - 6, 128);
    ctx.lineTo(x - 24, 128);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Center divider line
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(253, 18, 6, 92);

  // Subtle floor labels
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 28px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(248,250,252,0.72)';
  ctx.fillText('HOME BOX', 128, 66);
  ctx.fillText('AWAY BOX', 384, 66);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Procedural lit sign texture (Penalty Box placard, Championship pennants) */
function createSignTexture(
  line1: string,
  line2: string,
  bg: string,
  borderColor: string,
  textColor = '#f8fafc',
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 160);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 502, 150);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 54px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = textColor;
  ctx.fillText(line1, 256, 62);
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = borderColor;
  ctx.fillText(line2, 256, 118);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function formatClock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

function formatJamClock(seconds: number): string {
  const clamped = Math.max(0, seconds);
  if (clamped < 10 && clamped > 0) {
    return clamped.toFixed(1);
  }
  return formatClock(clamped);
}

/** Build procedural indoor arena environment map via PMREMGenerator */
function createArenaEnvMap(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x0f172a);

  // Warm maple floor bounce disc
  const floorMat = new THREE.MeshBasicMaterial({ color: 0xa67642, side: THREE.DoubleSide });
  const floorDisc = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), floorMat);
  floorDisc.rotation.x = -Math.PI / 2;
  floorDisc.position.y = -6;
  envScene.add(floorDisc);

  // Bright overhead arena floodlight panels for crisp glossy helmet/floor reflections
  const panelGeo = new THREE.PlaneGeometry(14, 3.2);
  const warmLightMat = new THREE.MeshBasicMaterial({ color: 0xfff3d8, side: THREE.DoubleSide });
  const coolLightMat = new THREE.MeshBasicMaterial({ color: 0xdbeafe, side: THREE.DoubleSide });
  const positions: Array<[number, number, number, THREE.MeshBasicMaterial]> = [
    [0, 11, 7, warmLightMat],
    [0, 11, -7, warmLightMat],
    [-12, 10, 0, coolLightMat],
    [12, 10, 0, coolLightMat],
  ];
  for (const [x, y, z, mat] of positions) {
    const p = new THREE.Mesh(panelGeo, mat);
    p.position.set(x, y, z);
    p.lookAt(0, 0, 0);
    envScene.add(p);
  }

  // Subtle Home (crimson) & Away (cobalt) rim glow strips
  const homeStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 1.8),
    new THREE.MeshBasicMaterial({ color: 0xe11d48, side: THREE.DoubleSide }),
  );
  homeStrip.position.set(-22, 3, 0);
  homeStrip.lookAt(0, 2, 0);
  envScene.add(homeStrip);

  const awayStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 1.8),
    new THREE.MeshBasicMaterial({ color: 0x0284c7, side: THREE.DoubleSide }),
  );
  awayStrip.position.set(22, 3, 0);
  awayStrip.lookAt(0, 2, 0);
  envScene.add(awayStrip);

  const envRT = pmrem.fromScene(envScene, 0.035);

  // Cleanup temp env scene resources
  floorDisc.geometry.dispose();
  floorMat.dispose();
  panelGeo.dispose();
  warmLightMat.dispose();
  coolLightMat.dispose();
  homeStrip.geometry.dispose();
  (homeStrip.material as THREE.Material).dispose();
  awayStrip.geometry.dispose();
  (awayStrip.material as THREE.Material).dispose();
  pmrem.dispose();

  return envRT;
}

interface SpectatorDatum {
  baseX: number;
  baseY: number;
  baseZ: number;
  yaw: number;
  phase: number;
  scaleY: number;
  cheerAmp: number;
  isHomeFan: boolean;
}

export function buildArena(scene: THREE.Scene, renderer: THREE.WebGLRenderer): ArenaHandle {
  const disposables: Array<{ dispose: () => void }> = [];
  const trackDisposable = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // --- Scene atmosphere & IBL ---
  scene.background = new THREE.Color(0x0b1020);
  scene.fog = new THREE.FogExp2(0x0b1020, 0.0075);

  const envRT = createArenaEnvMap(renderer);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.72;

  const arenaGroup = new THREE.Group();
  arenaGroup.name = 'derby-arena';
  scene.add(arenaGroup);

  // --- Lighting rig ---
  const hemiLight = new THREE.HemisphereLight(0xdceeff, 0x7a5634, 0.95);
  arenaGroup.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfff4e0, 2.15);
  keyLight.position.set(11, 22, 13);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 4;
  keyLight.shadow.camera.far = 56;
  keyLight.shadow.camera.left = -21;
  keyLight.shadow.camera.right = 21;
  keyLight.shadow.camera.top = 16;
  keyLight.shadow.camera.bottom = -16;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.025;
  arenaGroup.add(keyLight);

  const rimHome = new THREE.DirectionalLight(0xe11d48, 0.48);
  rimHome.position.set(-18, 9, -8);
  arenaGroup.add(rimHome);

  const rimAway = new THREE.DirectionalLight(0x0284c7, 0.44);
  rimAway.position.set(18, 8, 9);
  arenaGroup.add(rimAway);

  // --- 1. Hardwood skating floor + outer concrete concourse ---
  const { map: mapleMap, bumpMap: mapleBump, roughnessMap: mapleRough } =
    createMapleFloorTextures(renderer.capabilities.getMaxAnisotropy());
  trackDisposable(mapleMap);
  trackDisposable(mapleBump);
  trackDisposable(mapleRough);

  const floorW = TRACK_CONSTANTS.FLOOR_WIDTH; // 32.92 m
  const floorD = TRACK_CONSTANTS.FLOOR_DEPTH; // 22.86 m

  const floorGeo = trackDisposable(new THREE.PlaneGeometry(floorW, floorD));
  const floorMat = trackDisposable(
    new THREE.MeshStandardMaterial({
      map: mapleMap,
      bumpMap: mapleBump,
      bumpScale: 0.008,
      roughnessMap: mapleRough,
      roughness: 1.0,
      metalness: 0.04,
      color: 0xffffff,
    }),
  );
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.receiveShadow = true;
  floorMesh.name = 'hardwood-floor';
  arenaGroup.add(floorMesh);

  // Outer arena concrete deck beneath bleachers
  const concourseGeo = trackDisposable(new THREE.PlaneGeometry(80, 68));
  const concourseMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.92, metalness: 0.05 }),
  );
  const concourse = new THREE.Mesh(concourseGeo, concourseMat);
  concourse.rotation.x = -Math.PI / 2;
  concourse.position.y = -0.02;
  concourse.receiveShadow = true;
  arenaGroup.add(concourse);

  // --- 2. Exact WFTDA flat track surface tint, boundary tapes, ropes, lines & hashes ---
  const trackSegments = 192;
  const innerPts = getInnerBoundaryPoints(trackSegments);
  const outerPts = getOuterBoundaryPoints(trackSegments);

  // Subtle tinted clearcoat surface distinguishing the skating lane from infield & safety lane
  const trackSurfaceGeo = trackDisposable(buildTrackSurfaceGeometry(innerPts, outerPts, 0.003));
  const trackSurfaceMat = trackDisposable(
    new THREE.MeshStandardMaterial({
      color: 0xffe4b5,
      transparent: true,
      opacity: 0.14,
      roughness: 0.28,
      metalness: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  const trackSurface = new THREE.Mesh(trackSurfaceGeo, trackSurfaceMat);
  trackSurface.receiveShadow = true;
  arenaGroup.add(trackSurface);

  // Dark contrast outer backing tape under the white WFTDA boundary tape
  const backTapeMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.7, metalness: 0.05 }),
  );
  const whiteTapeMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.55, metalness: 0.05 }),
  );

  const innerBackTape = new THREE.Mesh(
    trackDisposable(buildClosedRibbonGeometry(innerPts, 0.085, 0.0045)),
    backTapeMat,
  );
  const outerBackTape = new THREE.Mesh(
    trackDisposable(buildClosedRibbonGeometry(outerPts, 0.085, 0.0045)),
    backTapeMat,
  );
  const innerWhiteTape = new THREE.Mesh(
    trackDisposable(buildClosedRibbonGeometry(innerPts, 0.038, 0.0065)),
    whiteTapeMat,
  );
  const outerWhiteTape = new THREE.Mesh(
    trackDisposable(buildClosedRibbonGeometry(outerPts, 0.038, 0.0065)),
    whiteTapeMat,
  );
  innerBackTape.receiveShadow = true;
  outerBackTape.receiveShadow = true;
  innerWhiteTape.receiveShadow = true;
  outerWhiteTape.receiveShadow = true;
  arenaGroup.add(innerBackTape, outerBackTape, innerWhiteTape, outerWhiteTape);

  // Raised WFTDA braided boundary ropes (inner & outer)
  const ropeTex = trackDisposable(createRopeTexture());
  const ropeMat = trackDisposable(
    new THREE.MeshStandardMaterial({
      map: ropeTex,
      roughness: 0.72,
      metalness: 0.05,
    }),
  );

  const innerCurvePts = innerPts.map((p) => new THREE.Vector3(p.x, 0.02, p.z));
  const outerCurvePts = outerPts.map((p) => new THREE.Vector3(p.x, 0.02, p.z));
  const innerCurve = new THREE.CatmullRomCurve3(innerCurvePts, true, 'centripetal');
  const outerCurve = new THREE.CatmullRomCurve3(outerCurvePts, true, 'centripetal');

  const innerRope = new THREE.Mesh(
    trackDisposable(new THREE.TubeGeometry(innerCurve, 220, 0.02, 8, true)),
    ropeMat,
  );
  const outerRope = new THREE.Mesh(
    trackDisposable(new THREE.TubeGeometry(outerCurve, 240, 0.02, 8, true)),
    ropeMat,
  );
  innerRope.castShadow = true;
  outerRope.castShadow = true;
  innerRope.receiveShadow = true;
  outerRope.receiveShadow = true;
  arenaGroup.add(innerRope, outerRope);

  // Instanced tape anchor strips securing ropes periodically
  const anchorGeo = trackDisposable(new THREE.BoxGeometry(0.11, 0.026, 0.05));
  const anchorMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.8 }),
  );
  const anchorCountPerLoop = 40;
  const anchors = new THREE.InstancedMesh(anchorGeo, anchorMat, anchorCountPerLoop * 2);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < anchorCountPerLoop; i++) {
    const s = (i / anchorCountPerLoop) * TRACK_LENGTH;
    const b = getTrackBoundsAt(s);
    const yaw = Math.atan2(b.tangent.x, b.tangent.z);

    dummy.position.set(b.inner.x, 0.015, b.inner.z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    anchors.setMatrixAt(i, dummy.matrix);

    dummy.position.set(b.outer.x, 0.015, b.outer.z);
    dummy.updateMatrix();
    anchors.setMatrixAt(i + anchorCountPerLoop, dummy.matrix);
  }
  anchors.instanceMatrix.needsUpdate = true;
  arenaGroup.add(anchors);

  // Subtle painted safety lane stripe along the floor perimeter inside dasher boards
  const safetyLineMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.65, metalness: 0.05 }),
  );
  const addFloorLine = (x: number, z: number, w: number, d: number, y = 0.005, mat = safetyLineMat) => {
    const m = new THREE.Mesh(trackDisposable(new THREE.PlaneGeometry(w, d)), mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    m.receiveShadow = true;
    arenaGroup.add(m);
  };
  const sMargin = 0.85;
  addFloorLine(0, floorD * 0.5 - sMargin, floorW - sMargin * 2, 0.08);
  addFloorLine(0, -floorD * 0.5 + sMargin, floorW - sMargin * 2, 0.08);
  addFloorLine(floorW * 0.5 - sMargin, 0, 0.08, floorD - sMargin * 2);
  addFloorLine(-floorW * 0.5 + sMargin, 0, 0.08, floorD - sMargin * 2);

  // Pivot Line (x = +5.334 on bottom straightaway, high-contrast gold + white border)
  const pivotBounds = getTrackBoundsAt(TRACK_CONSTANTS.PIVOT_LINE_S);
  const pivotLen = pivotBounds.width;
  const pivotBack = new THREE.Mesh(
    trackDisposable(new THREE.PlaneGeometry(0.22, pivotLen)),
    backTapeMat,
  );
  pivotBack.rotation.x = -Math.PI / 2;
  pivotBack.position.set(pivotBounds.center.x, 0.006, pivotBounds.center.z);
  arenaGroup.add(pivotBack);

  const pivotLineMat = trackDisposable(
    new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0x713f12,
      emissiveIntensity: 0.25,
      roughness: 0.4,
    }),
  );
  const pivotLine = new THREE.Mesh(
    trackDisposable(new THREE.PlaneGeometry(0.12, pivotLen - 0.04)),
    pivotLineMat,
  );
  pivotLine.rotation.x = -Math.PI / 2;
  pivotLine.position.set(pivotBounds.center.x, 0.008, pivotBounds.center.z);
  arenaGroup.add(pivotLine);

  // Jammer Line (x = -3.810 on bottom straightaway, s = 0, cyan + white)
  const jammerBounds = getTrackBoundsAt(TRACK_CONSTANTS.JAMMER_LINE_S);
  const jammerLen = jammerBounds.width;
  const jammerBack = new THREE.Mesh(
    trackDisposable(new THREE.PlaneGeometry(0.22, jammerLen)),
    backTapeMat,
  );
  jammerBack.rotation.x = -Math.PI / 2;
  jammerBack.position.set(jammerBounds.center.x, 0.006, jammerBounds.center.z);
  arenaGroup.add(jammerBack);

  const jammerLineMat = trackDisposable(
    new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x0e7490,
      emissiveIntensity: 0.3,
      roughness: 0.4,
    }),
  );
  const jammerLine = new THREE.Mesh(
    trackDisposable(new THREE.PlaneGeometry(0.12, jammerLen - 0.04)),
    jammerLineMat,
  );
  jammerLine.rotation.x = -Math.PI / 2;
  jammerLine.position.set(jammerBounds.center.x, 0.008, jammerBounds.center.z);
  arenaGroup.add(jammerLine);

  // Directional CCW chevrons painted lightly just ahead of the Jammer Line
  const chevMat = trackDisposable(
    new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.48,
      roughness: 0.5,
    }),
  );
  const chevShape = new THREE.Shape();
  chevShape.moveTo(-0.3, -0.45);
  chevShape.lineTo(0.32, 0);
  chevShape.lineTo(-0.3, 0.45);
  chevShape.lineTo(-0.1, 0.45);
  chevShape.lineTo(0.52, 0);
  chevShape.lineTo(-0.1, -0.45);
  chevShape.closePath();
  const chevGeo = trackDisposable(new THREE.ShapeGeometry(chevShape));
  for (let i = 0; i < 3; i++) {
    const c = new THREE.Mesh(chevGeo, chevMat);
    c.rotation.x = -Math.PI / 2;
    c.position.set(jammerBounds.center.x + 1.15 + i * 1.15, 0.006, jammerBounds.center.z);
    arenaGroup.add(c);
  }

  // 10ft (3.048m) dashed WFTDA hash marks around the entire track
  const hashInterval = TRACK_CONSTANTS.HASH_INTERVAL;
  const hashCount = Math.floor(TRACK_LENGTH / hashInterval);
  const hashGeo = trackDisposable(new THREE.PlaneGeometry(0.08, 0.65));
  const hashMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.55 }),
  );
  const hashInst = new THREE.InstancedMesh(hashGeo, hashMat, hashCount * 2);
  let hIdx = 0;
  for (let i = 0; i < hashCount; i++) {
    const s = i * hashInterval;
    // Skip right on top of jammer / pivot solid lines
    if (s < 0.7 || Math.abs(s - TRACK_CONSTANTS.PIVOT_LINE_S) < 0.7) continue;
    const b = getTrackBoundsAt(s);
    const angle = Math.atan2(b.tangent.x, b.tangent.z) - Math.PI * 0.5;
    for (const frac of [0.3, 0.7]) {
      const px = b.inner.x + (b.outer.x - b.inner.x) * frac;
      const pz = b.inner.z + (b.outer.z - b.inner.z) * frac;
      dummy.position.set(px, 0.006, pz);
      dummy.rotation.set(-Math.PI / 2, 0, angle);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      hashInst.setMatrixAt(hIdx++, dummy.matrix);
    }
  }
  hashInst.count = hIdx;
  hashInst.instanceMatrix.needsUpdate = true;
  arenaGroup.add(hashInst);

  // Subtle amber inner-turn apex zone markers on infield side
  const apexMat = trackDisposable(
    new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.55,
      roughness: 0.5,
    }),
  );
  for (const turnX of [-TRACK_CONSTANTS.HALF_STRAIGHT, TRACK_CONSTANTS.HALF_STRAIGHT]) {
    const startA = turnX > 0 ? -0.65 : Math.PI - 0.65;
    const arcGeo = trackDisposable(
      new THREE.RingGeometry(TRACK_CONSTANTS.R_IN - 0.42, TRACK_CONSTANTS.R_IN - 0.14, 24, 1, startA, 1.3),
    );
    const arc = new THREE.Mesh(arcGeo, apexMat);
    arc.rotation.x = -Math.PI / 2;
    arc.position.set(turnX, 0.0055, 0);
    arenaGroup.add(arc);
  }

  // Center infield derby crest decal
  let crestTex = createInfieldCrestTexture('#e11d48', '#0284c7');
  const crestGeo = trackDisposable(new THREE.PlaneGeometry(11.6, 5.8));
  const crestMat = trackDisposable(
    new THREE.MeshStandardMaterial({
      map: crestTex,
      transparent: true,
      roughness: 0.42,
      metalness: 0.05,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  const crestMesh = new THREE.Mesh(crestGeo, crestMat);
  crestMesh.rotation.x = -Math.PI / 2;
  crestMesh.position.set(0, 0.005, 0);
  crestMesh.receiveShadow = true;
  arenaGroup.add(crestMesh);

  // --- 3. Padded perimeter dasher boards & colorful derby league banners ---
  const boardH = 1.06;
  const boardT = 0.24;
  const boardBaseMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6, metalness: 0.25 }),
  );
  const topCapMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.48, metalness: 0.2 }),
  );

  const bannerSpecs = [
    ['STAR PASS', 'SPEED • AGILITY • GRIT', '#881337', '#1e1b4b', '#fb7185'],
    ['JAM ON!', '2-MINUTE FULL CONTACT', '#064e3b', '#0f172a', '#34d399'],
    ['LEAD JAMMER', 'CALL IT OFF • WIN THE JAM', '#4c1d95', '#0f172a', '#c084fc'],
    ['FLAT TRACK', 'WORLD CHAMPIONSHIP SERIES', '#0c4a6e', '#0f172a', '#22d3ee'],
  ] as const;

  const bannerMats = bannerSpecs.map(([t, s, a, b, acc]) => {
    const tex = trackDisposable(createBannerTexture(t, s, a, b, acc));
    return trackDisposable(
      new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.42,
        metalness: 0.08,
      }),
    );
  });

  let disposed = false;
  const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
  const makeBrandMat = (tex: THREE.CanvasTexture) =>
    trackDisposable(
      new THREE.MeshStandardMaterial({
        map: tex,
        emissiveMap: tex,
        emissive: 0xffffff,
        emissiveIntensity: 0.22,
        roughness: 0.38,
        metalness: 0.06,
      }),
    );

  // 1. Future Forge by Warmer Sun
  const ffByWarmerSunTex = trackDisposable(
    createBrandAdTexture(maxAnisotropy, () => disposed, [ffByWarmerSunUrl], (ctx, w, h, imgs) => {
      ctx.fillStyle = '#172737';
      ctx.fillRect(0, 0, w, h);
      paintAdSheen(ctx, w, h);
      // Subtle side speed chevrons
      ctx.save();
      ctx.strokeStyle = 'rgba(212, 162, 89, 0.26)';
      ctx.lineWidth = 4;
      for (const offset of [0, 26]) {
        ctx.beginPath();
        ctx.moveTo(46 + offset, 52);
        ctx.lineTo(74 + offset, h * 0.5);
        ctx.lineTo(46 + offset, h - 52);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(w - 46 - offset, 52);
        ctx.lineTo(w - 74 - offset, h * 0.5);
        ctx.lineTo(w - 46 - offset, h - 52);
        ctx.stroke();
      }
      ctx.restore();
      if (imgs && imgs[0]) {
        drawImageContain(ctx, imgs[0], 140, 22, w - 280, h - 44, 'center');
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '800 52px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#d4a259';
        ctx.fillText('FUTURE FORGE', w * 0.5, h * 0.42);
        ctx.font = '600 26px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#ebe4d1';
        ctx.fillText('by Warmer Sun', w * 0.5, h * 0.7);
      }
      paintGoldAdRails(ctx, w, h);
    }),
  );

  // 2. Warmer Sun Hero (full-width orbital sunrise + centered retro wordmark)
  const warmerSunHeroTex = trackDisposable(
    createBrandAdTexture(
      maxAnisotropy,
      () => disposed,
      [warmerSunHorizonUrl, warmerSunTextUrl],
      (ctx, w, h, imgs) => {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, w, h);

        if (imgs && imgs[0]) {
          // Preserve 960:208 horizon aspect ratio spanning full board width.
          const nw = imgs[0].naturalWidth || imgs[0].width;
          const nh = imgs[0].naturalHeight || imgs[0].height;
          if (nw > 0 && nh > 0) {
            const dh = (w * nh) / nw;
            ctx.drawImage(imgs[0], 0, -18, w, dh);
          }
        } else {
          const glow = ctx.createRadialGradient(w * 0.72, h * 0.45, 16, w * 0.72, h * 0.45, 340);
          glow.addColorStop(0, 'rgba(245, 158, 11, 0.42)');
          glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = glow;
          ctx.fillRect(0, 0, w, h);
        }

        // Smooth bottom vignette into space-black so the wordmark pops cleanly.
        const botVig = ctx.createLinearGradient(0, 56, 0, h);
        botVig.addColorStop(0, 'rgba(0, 0, 0, 0)');
        botVig.addColorStop(0.55, 'rgba(0, 0, 0, 0.52)');
        botVig.addColorStop(1, 'rgba(0, 0, 0, 0.88)');
        ctx.fillStyle = botVig;
        ctx.fillRect(0, 0, w, h);

        if (imgs && imgs[1]) {
          drawImageContain(ctx, imgs[1], 192, 68, 640, 108, 'center');
        } else {
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = '900 72px system-ui, -apple-system, sans-serif';
          ctx.fillStyle = '#f59e0b';
          ctx.fillText('WARMER SUN', w * 0.5, 122);
        }
        paintGoldAdRails(ctx, w, h, '#f59e0b');
      },
    ),
  );

  // 3. Warmer Sun Wide (left retro wordmark + blazing sunrise blended on right two-thirds)
  const warmerSunWideTex = trackDisposable(
    createBrandAdTexture(
      maxAnisotropy,
      () => disposed,
      [warmerSunHorizonUrl, warmerSunTextUrl],
      (ctx, w, h, imgs) => {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, w, h);

        if (imgs && imgs[0]) {
          // Preserve exact 960:208 aspect ratio on the right two-thirds.
          const nw = imgs[0].naturalWidth || imgs[0].width;
          const nh = imgs[0].naturalHeight || imgs[0].height;
          if (nw > 0 && nh > 0) {
            const dw = 820;
            const dh = (dw * nh) / nw;
            ctx.drawImage(imgs[0], 250, (h - dh) * 0.5, dw, dh);
          }
        } else {
          const glow = ctx.createRadialGradient(w * 0.82, h * 0.5, 14, w * 0.82, h * 0.5, 290);
          glow.addColorStop(0, 'rgba(245, 158, 11, 0.45)');
          glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = glow;
          ctx.fillRect(0, 0, w, h);
        }

        // Soft left fade into solid #000000 so there is zero hard image edge.
        const leftFade = ctx.createLinearGradient(230, 0, 560, 0);
        leftFade.addColorStop(0, 'rgba(0, 0, 0, 1)');
        leftFade.addColorStop(0.32, 'rgba(0, 0, 0, 0.82)');
        leftFade.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = leftFade;
        ctx.fillRect(0, 0, 560, h);

        if (imgs && imgs[1]) {
          drawImageContain(ctx, imgs[1], 70, 44, 490, 84, 'left');
        } else {
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.font = '900 66px system-ui, -apple-system, sans-serif';
          ctx.fillStyle = '#f59e0b';
          ctx.fillText('WARMER SUN', 72, 86);
        }

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '700 22px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#f59e0b';
        ctx.fillText('W A R M E R S U N . C O M', 76, 152);
        paintGoldAdRails(ctx, w, h, '#f59e0b');
      },
    ),
  );

  // 3. Future Forge horizontal lockup + BY WARMER SUN
  const ffLockupTex = trackDisposable(
    createBrandAdTexture(maxAnisotropy, () => disposed, [ffLockupUrl], (ctx, w, h, imgs) => {
      ctx.fillStyle = '#13253B';
      ctx.fillRect(0, 0, w, h);
      paintAdSheen(ctx, w, h);
      if (imgs && imgs[0]) {
        drawImageContain(ctx, imgs[0], 78, 24, 480, h - 48, 'center');
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '900 54px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#d4a259';
        ctx.fillText('FUTURE FORGE', 318, h * 0.5);
      }

      ctx.fillStyle = 'rgba(212, 162, 89, 0.58)';
      ctx.fillRect(584, 44, 2, h - 88);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '800 30px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#f3ebda';
      ctx.fillText('BY WARMER SUN', 618, 84);
      ctx.font = '700 22px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#d4a259';
      ctx.fillText('WARMERSUN.COM', 618, 126);
      paintGoldAdRails(ctx, w, h);
    }),
  );

  // 4. Future Forge Wordmark
  const ffWordmarkTex = trackDisposable(
    createBrandAdTexture(maxAnisotropy, () => disposed, [ffMarkUrl, ffWordmarkUrl], (ctx, w, h, imgs) => {
      ctx.fillStyle = '#0B1419';
      ctx.fillRect(0, 0, w, h);
      paintAdSheen(ctx, w, h);
      if (imgs && imgs[0]) {
        drawImageContain(ctx, imgs[0], 116, 28, 128, h - 56, 'center');
      }
      if (imgs && imgs[1]) {
        drawImageContain(ctx, imgs[1], 272, 24, 390, h - 48, 'left');
      } else {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '900 58px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#d4a259';
        ctx.fillText('FUTURE FORGE', 278, h * 0.5);
      }

      ctx.fillStyle = 'rgba(212, 162, 89, 0.35)';
      ctx.fillRect(692, 52, 2, h - 104);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '700 22px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#ebe4d1';
      ctx.fillText('WARMER SUN', 724, 88);
      ctx.font = '600 18px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#d4a259';
      ctx.fillText('WARMERSUN.COM', 724, 122);
      paintGoldAdRails(ctx, w, h);
    }),
  );

  const brandAdMats = [
    makeBrandMat(ffByWarmerSunTex),
    makeBrandMat(warmerSunHeroTex),
    makeBrandMat(ffLockupTex),
    makeBrandMat(warmerSunWideTex),
    makeBrandMat(ffWordmarkTex),
  ];

  const addDasherWall = (
    length: number,
    cx: number,
    cz: number,
    rotY: number,
    bannerCount: number,
    seedOffset: number,
    brandSeedOffset: number,
  ) => {
    const wallGrp = new THREE.Group();
    wallGrp.position.set(cx, 0, cz);
    wallGrp.rotation.y = rotY;

    const body = new THREE.Mesh(
      trackDisposable(new THREE.BoxGeometry(length, boardH, boardT)),
      boardBaseMat,
    );
    body.position.y = boardH * 0.5;
    body.castShadow = true;
    body.receiveShadow = true;
    wallGrp.add(body);

    const rail = new THREE.Mesh(
      trackDisposable(new THREE.BoxGeometry(length + 0.12, 0.1, boardT + 0.08)),
      topCapMat,
    );
    rail.position.y = boardH + 0.05;
    rail.castShadow = true;
    wallGrp.add(rail);

    const padW = length / bannerCount;
    for (let i = 0; i < bannerCount; i++) {
      const mat =
        i % 2 === 0
          ? brandAdMats[(Math.floor(i / 2) + brandSeedOffset) % brandAdMats.length]
          : bannerMats[(i + seedOffset) % bannerMats.length];
      const banner = new THREE.Mesh(
        trackDisposable(new THREE.PlaneGeometry(padW - 0.18, boardH - 0.2)),
        mat,
      );
      banner.position.set(-length * 0.5 + (i + 0.5) * padW, boardH * 0.52, boardT * 0.5 + 0.008);
      wallGrp.add(banner);
    }

    arenaGroup.add(wallGrp);
  };

  // North wall (-Z), facing +Z inward
  addDasherWall(floorW, 0, -floorD * 0.5 - boardT * 0.5, 0, 7, 0, 0);
  // South wall (+Z), facing -Z inward
  addDasherWall(floorW, 0, floorD * 0.5 + boardT * 0.5, Math.PI, 7, 2, 2);
  // West wall (-X), facing +X inward
  addDasherWall(floorD, -floorW * 0.5 - boardT * 0.5, 0, Math.PI * 0.5, 5, 1, 1);
  // East wall (+X), facing -X inward
  addDasherWall(floorD, floorW * 0.5 + boardT * 0.5, 0, -Math.PI * 0.5, 5, 4, 3);

  // Corner bumper bollards
  const pillarGeo = trackDisposable(new THREE.CylinderGeometry(0.28, 0.28, boardH + 0.12, 12));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pillar = new THREE.Mesh(pillarGeo, topCapMat);
      pillar.position.set(sx * (floorW * 0.5 + 0.1), (boardH + 0.12) * 0.5, sz * (floorD * 0.5 + 0.1));
      pillar.castShadow = true;
      arenaGroup.add(pillar);
    }
  }

  // --- 4. Penalty Box (exact alignment with getPenaltyBoxSeats) ---
  const penaltyBoxGrp = new THREE.Group();
  penaltyBoxGrp.name = 'penalty-box';
  arenaGroup.add(penaltyBoxGrp);

  const hazardTex = trackDisposable(createHazardFloorTexture());
  const boxFloor = new THREE.Mesh(
    trackDisposable(new THREE.PlaneGeometry(7.8, 1.95)),
    trackDisposable(new THREE.MeshStandardMaterial({ map: hazardTex, roughness: 0.72 })),
  );
  boxFloor.rotation.x = -Math.PI / 2;
  boxFloor.position.set(0, 0.006, -9.92);
  boxFloor.receiveShadow = true;
  penaltyBoxGrp.add(boxFloor);

  // Metal stanchions + waist-high divider rail behind penalty box
  const steelMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.32, metalness: 0.78 }),
  );
  const darkMetalMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.48, metalness: 0.6 }),
  );
  const backRail = new THREE.Mesh(trackDisposable(new THREE.BoxGeometry(7.8, 0.06, 0.06)), steelMat);
  backRail.position.set(0, 0.9, -10.85);
  penaltyBoxGrp.add(backRail);

  for (const px of [-3.85, -1.35, 0, 1.35, 3.85]) {
    const post = new THREE.Mesh(trackDisposable(new THREE.CylinderGeometry(0.03, 0.03, 0.92, 8)), steelMat);
    post.position.set(px, 0.46, -10.85);
    penaltyBoxGrp.add(post);
  }

  // Penalty Box Signboard elevated & set back behind the rail so it stays readable without crossing chase cam foreground
  const signTex = trackDisposable(createSignTexture('PENALTY BOX', '30s SERVE • HOME  |  AWAY', '#0f172a', '#f59e0b', '#fef08a'));
  const signMat = trackDisposable(new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.35, emissive: 0x1f1200, emissiveIntensity: 0.35 }));
  const signBackMat = trackDisposable(new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.6 }));
  const signBoard = new THREE.Mesh(trackDisposable(new THREE.BoxGeometry(3.4, 0.92, 0.08)), [
    signBackMat,
    signBackMat,
    signBackMat,
    signBackMat,
    signMat,
    signMat,
  ]);
  signBoard.position.set(0, 3.15, -11.18);
  signBoard.castShadow = true;
  penaltyBoxGrp.add(signBoard);

  for (const sx of [-1.45, 1.45]) {
    const pole = new THREE.Mesh(trackDisposable(new THREE.CylinderGeometry(0.038, 0.045, 3.15, 8)), darkMetalMat);
    pole.position.set(sx, 1.575, -11.18);
    pole.castShadow = true;
    penaltyBoxGrp.add(pole);
  }

  // Small NSO Penalty Timer table in the middle gap between Home (x=-1) and Away (x=+1)
  const nsoTable = new THREE.Mesh(trackDisposable(new THREE.BoxGeometry(0.92, 0.72, 0.56)), darkMetalMat);
  nsoTable.position.set(0, 0.36, -10.35);
  nsoTable.castShadow = true;
  penaltyBoxGrp.add(nsoTable);

  const laptopBase = new THREE.Mesh(trackDisposable(new THREE.BoxGeometry(0.36, 0.02, 0.24)), steelMat);
  laptopBase.position.set(0, 0.73, -10.34);
  penaltyBoxGrp.add(laptopBase);

  const laptopScreen = new THREE.Mesh(
    trackDisposable(new THREE.BoxGeometry(0.36, 0.24, 0.02)),
    trackDisposable(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.9,
        roughness: 0.2,
      }),
    ),
  );
  laptopScreen.position.set(0, 0.84, -10.45);
  laptopScreen.rotation.x = 0.22;
  penaltyBoxGrp.add(laptopScreen);

  // 6 Chairs matching getPenaltyBoxSeats() exactly! (Home = Crimson, Away = Cobalt)
  const homeChairMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.55 }),
  );
  const awayChairMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.55 }),
  );
  const seatGeo = trackDisposable(new THREE.BoxGeometry(0.46, 0.055, 0.44));
  const backGeo = trackDisposable(new THREE.BoxGeometry(0.46, 0.42, 0.05));
  const legGeo = trackDisposable(new THREE.CylinderGeometry(0.018, 0.018, 0.46, 6));

  for (const seat of getPenaltyBoxSeats()) {
    const chair = new THREE.Group();
    chair.position.set(seat.position.x, 0, seat.position.z);
    chair.rotation.y = seat.yaw;

    const mat = seat.team === 'home' ? homeChairMat : awayChairMat;
    const cushion = new THREE.Mesh(seatGeo, mat);
    cushion.position.y = 0.46;
    cushion.castShadow = true;
    chair.add(cushion);

    const backrest = new THREE.Mesh(backGeo, mat);
    backrest.position.set(0, 0.69, -0.2);
    backrest.rotation.x = -0.12;
    backrest.castShadow = true;
    chair.add(backrest);

    for (const lx of [-0.19, 0.19]) {
      for (const lz of [-0.18, 0.18]) {
        const leg = new THREE.Mesh(legGeo, darkMetalMat);
        leg.position.set(lx, 0.23, lz);
        chair.add(leg);
      }
    }

    penaltyBoxGrp.add(chair);
  }

  // Team bench water coolers flanking the penalty box in safety lane
  for (const bx of [-7.6, 7.6]) {
    const bench = new THREE.Mesh(trackDisposable(new THREE.BoxGeometry(3.2, 0.44, 0.45)), darkMetalMat);
    bench.position.set(bx, 0.22, -10.35);
    bench.castShadow = true;
    arenaGroup.add(bench);

    const cooler = new THREE.Mesh(
      trackDisposable(new THREE.CylinderGeometry(0.18, 0.18, 0.46, 12)),
      bx < 0 ? homeChairMat : awayChairMat,
    );
    cooler.position.set(bx + (bx < 0 ? -1.9 : 1.9), 0.23, -10.35);
    cooler.castShadow = true;
    arenaGroup.add(cooler);
  }

  // --- 5. Tiered bleachers + instanced stylized cheering spectators ---
  const bleacherMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.82, metalness: 0.15 }),
  );
  const riserMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.9, metalness: 0.1 }),
  );
  const handrailMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.4, metalness: 0.35 }),
  );

  const tierCount = 5;
  const tierH = 0.72;
  const tierD = 1.08;
  const spectatorData: SpectatorDatum[] = [];

  const addBleacherBank = (
    length: number,
    innerOffset: number,
    axis: 'north' | 'south' | 'west' | 'east',
  ) => {
    for (let t = 0; t < tierCount; t++) {
      const h = (t + 1) * tierH;
      const dist = innerOffset + (t + 0.5) * tierD;
      const stepW = axis === 'north' || axis === 'south' ? length : tierD;
      const stepD = axis === 'north' || axis === 'south' ? tierD : length;

      const block = new THREE.Mesh(
        trackDisposable(new THREE.BoxGeometry(stepW, h, stepD)),
        t % 2 === 0 ? bleacherMat : riserMat,
      );
      if (axis === 'north') block.position.set(0, h * 0.5, -dist);
      if (axis === 'south') block.position.set(0, h * 0.5, dist);
      if (axis === 'west') block.position.set(-dist, h * 0.5, 0);
      if (axis === 'east') block.position.set(dist, h * 0.5, 0);
      block.receiveShadow = true;
      arenaGroup.add(block);

      // Populate spectators on this tier (skip narrow aisle channels every ~9m)
      const seatCount = Math.floor(length / 0.88);
      for (let i = 0; i < seatCount; i++) {
        const along = -length * 0.5 + (i + 0.5) * (length / seatCount);
        if (Math.abs(along) < 0.7 || Math.abs(Math.abs(along) - 9.0) < 0.65) continue;
        if (hash2(i + t * 37, axis.charCodeAt(0), 5.5) < 0.16) continue; // natural open seats

        const jitter = (hash2(i, t * 11, 2.2) - 0.5) * 0.16;
        let sx = 0;
        let sz = 0;
        let yaw = 0;
        if (axis === 'north') {
          sx = along + jitter;
          sz = -dist;
          yaw = 0;
        } else if (axis === 'south') {
          sx = along + jitter;
          sz = dist;
          yaw = Math.PI;
        } else if (axis === 'west') {
          sx = -dist;
          sz = along + jitter;
          yaw = Math.PI * 0.5;
        } else {
          sx = dist;
          sz = along + jitter;
          yaw = -Math.PI * 0.5;
        }

        const isHomeFan = sx < 0 ? hash2(i, t, 88) > 0.25 : hash2(i, t, 88) > 0.72;
        spectatorData.push({
          baseX: sx,
          baseY: h,
          baseZ: sz,
          yaw,
          phase: hash2(i, t, 14.7) * Math.PI * 2,
          scaleY: 0.88 + hash2(t, i, 33.1) * 0.24,
          cheerAmp: 0.7 + hash2(i, t, 77.3) * 0.55,
          isHomeFan,
        });
      }
    }

    // Yellow aisle safety handrails down the center aisle
    const railLen = Math.hypot(tierCount * tierD, tierCount * tierH);
    const slope = Math.atan2(tierCount * tierH, tierCount * tierD);
    const rail = new THREE.Mesh(
      trackDisposable(new THREE.BoxGeometry(0.06, 0.06, railLen)),
      handrailMat,
    );
    const midDist = innerOffset + tierCount * tierD * 0.5;
    const midH = tierCount * tierH * 0.5 + 0.92;
    if (axis === 'north') {
      rail.position.set(0, midH, -midDist);
      rail.rotation.x = slope;
    } else if (axis === 'south') {
      rail.position.set(0, midH, midDist);
      rail.rotation.x = -slope;
    } else if (axis === 'west') {
      rail.position.set(-midDist, midH, 0);
      rail.rotation.y = Math.PI * 0.5;
      rail.rotation.x = slope;
    } else {
      rail.position.set(midDist, midH, 0);
      rail.rotation.y = -Math.PI * 0.5;
      rail.rotation.x = slope;
    }
    arenaGroup.add(rail);
  };

  addBleacherBank(33.2, floorD * 0.5 + 1.25, 'north');
  addBleacherBank(33.2, floorD * 0.5 + 1.25, 'south');
  addBleacherBank(22.4, floorW * 0.5 + 1.25, 'west');
  addBleacherBank(22.4, floorW * 0.5 + 1.25, 'east');

  // Instanced spectator meshes (torso + head + cheering arms = 3 draw calls for entire arena!)
  const torsoGeo = trackDisposable(new THREE.CylinderGeometry(0.19, 0.23, 0.56, 7));
  const headGeo = trackDisposable(new THREE.SphereGeometry(0.145, 7, 6));
  const armGeo = trackDisposable(new THREE.BoxGeometry(0.11, 0.36, 0.11));

  const torsoMat = trackDisposable(new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.05 }));
  const headMat = trackDisposable(new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.04 }));
  const armMat = trackDisposable(new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.04 }));

  const specCount = spectatorData.length;
  const specTorsos = new THREE.InstancedMesh(torsoGeo, torsoMat, specCount);
  const specHeads = new THREE.InstancedMesh(headGeo, headMat, specCount);
  const specArms = new THREE.InstancedMesh(armGeo, armMat, specCount * 2);

  const skinTones = [0xf5d0b5, 0xe8b892, 0xd19a6c, 0xa86f44, 0x7a4a2b, 0x4f2e18];
  const neutralShirts = [0x334155, 0x475569, 0x64748b, 0xf8fafc, 0xfacc15, 0x6366f1];
  const tmpColor = new THREE.Color();

  let curHomeColor = new THREE.Color('#e11d48');
  let curAwayColor = new THREE.Color('#0284c7');

  const applySpectatorColors = () => {
    for (let i = 0; i < specCount; i++) {
      const d = spectatorData[i];
      const r = hash2(i, 3.3, 19.2);
      if (r < 0.62) {
        tmpColor.copy(d.isHomeFan ? curHomeColor : curAwayColor);
        tmpColor.offsetHSL((hash2(i, 1, 2) - 0.5) * 0.04, -0.05, (hash2(i, 2, 3) - 0.5) * 0.16);
      } else {
        tmpColor.setHex(neutralShirts[i % neutralShirts.length]);
      }
      specTorsos.setColorAt(i, tmpColor);
      specArms.setColorAt(i * 2, tmpColor);
      specArms.setColorAt(i * 2 + 1, tmpColor);

      tmpColor.setHex(skinTones[Math.floor(hash2(i, 5.1, 41.7) * skinTones.length)]);
      specHeads.setColorAt(i, tmpColor);
    }
    if (specTorsos.instanceColor) specTorsos.instanceColor.needsUpdate = true;
    if (specHeads.instanceColor) specHeads.instanceColor.needsUpdate = true;
    if (specArms.instanceColor) specArms.instanceColor.needsUpdate = true;
  };
  applySpectatorColors();
  arenaGroup.add(specTorsos, specHeads, specArms);

  // --- 6. Enclosed arena walls, steel trusses, pennants & stadium spotlights ---
  const wallHalfX = 25.0;
  const wallHalfZ = 20.0;
  const wallH = 14.5;
  const wallMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.9, metalness: 0.15 }),
  );
  const ceilingMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x090e1c, roughness: 0.95, metalness: 0.2 }),
  );

  const addShellWall = (w: number, h: number, x: number, y: number, z: number, ry: number) => {
    const m = new THREE.Mesh(trackDisposable(new THREE.PlaneGeometry(w, h)), wallMat);
    m.position.set(x, y, z);
    m.rotation.y = ry;
    arenaGroup.add(m);
  };
  addShellWall(wallHalfX * 2, wallH, 0, wallH * 0.5, -wallHalfZ, 0);
  addShellWall(wallHalfX * 2, wallH, 0, wallH * 0.5, wallHalfZ, Math.PI);
  addShellWall(wallHalfZ * 2, wallH, -wallHalfX, wallH * 0.5, 0, Math.PI * 0.5);
  addShellWall(wallHalfZ * 2, wallH, wallHalfX, wallH * 0.5, 0, -Math.PI * 0.5);

  const ceiling = new THREE.Mesh(
    trackDisposable(new THREE.PlaneGeometry(wallHalfX * 2, wallHalfZ * 2)),
    ceilingMat,
  );
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.y = wallH;
  arenaGroup.add(ceiling);

  // Vertical structural columns
  const colGeo = trackDisposable(new THREE.BoxGeometry(0.85, wallH, 0.85));
  const colMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65, metalness: 0.45 }),
  );
  for (let x = -wallHalfX + 5; x <= wallHalfX - 5; x += 10) {
    for (const sz of [-1, 1]) {
      const col = new THREE.Mesh(colGeo, colMat);
      col.position.set(x, wallH * 0.5, sz * (wallHalfZ - 0.45));
      arenaGroup.add(col);
    }
  }

  // Overhead rigging group (roof trusses + light bars + lamps + volumetric cones) hidden cleanly in overhead camera
  const overheadRigGrp = new THREE.Group();
  overheadRigGrp.name = 'overhead-rigging';
  arenaGroup.add(overheadRigGrp);

  // Hanging steel roof trusses spanning X across the arena
  const trussMat = trackDisposable(
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.55, metalness: 0.72 }),
  );
  const chordGeo = trackDisposable(new THREE.BoxGeometry(wallHalfX * 2, 0.24, 0.24));
  const strutGeo = trackDisposable(new THREE.BoxGeometry(0.14, 1.8, 0.14));
  for (const tz of [-13, -6.5, 0, 6.5, 13]) {
    const topChord = new THREE.Mesh(chordGeo, trussMat);
    topChord.position.set(0, 13.7, tz);
    overheadRigGrp.add(topChord);
    const botChord = new THREE.Mesh(chordGeo, trussMat);
    botChord.position.set(0, 12.1, tz);
    overheadRigGrp.add(botChord);
    for (let sx = -20; sx <= 20; sx += 4) {
      const strut = new THREE.Mesh(strutGeo, trussMat);
      strut.position.set(sx, 12.9, tz);
      overheadRigGrp.add(strut);
    }
  }

  // Championship hanging pennant banners near the rafters
  const pennantColors = [0xe11d48, 0x0284c7, 0xfacc15, 0x38bdf8, 0xa855f7];
  const pennantGeo = trackDisposable(new THREE.BoxGeometry(1.5, 2.7, 0.05));
  for (let i = 0; i < 6; i++) {
    const px = -14 + i * 5.6;
    const pMat = trackDisposable(
      new THREE.MeshStandardMaterial({
        color: pennantColors[i % pennantColors.length],
        roughness: 0.7,
        emissive: pennantColors[i % pennantColors.length],
        emissiveIntensity: 0.08,
      }),
    );
    const bannerN = new THREE.Mesh(pennantGeo, pMat);
    bannerN.position.set(px, 10.6, -18.5);
    arenaGroup.add(bannerN);

    const bannerS = new THREE.Mesh(pennantGeo, pMat);
    bannerS.position.set(px, 10.6, 18.5);
    arenaGroup.add(bannerS);
  }

  // Overhead stadium spotlight truss rig + glowing lamps + volumetric cones
  const rigY = 10.4;
  const fixtureBodyGeo = trackDisposable(new THREE.BoxGeometry(0.85, 0.28, 0.48));
  const lampGlowGeo = trackDisposable(new THREE.PlaneGeometry(0.74, 0.36));
  const lampGlowMat = trackDisposable(
    new THREE.MeshBasicMaterial({ color: 0xfff8e7, side: THREE.DoubleSide }),
  );
  const coneGeo = trackDisposable(new THREE.ConeGeometry(4.2, 10.2, 18, 1, true));
  const coneMat = trackDisposable(
    new THREE.MeshBasicMaterial({
      color: 0xfff3d1,
      transparent: true,
      opacity: 0.032,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );

  // Horizontal light bars at z = ±7.2
  for (const lz of [-7.2, 7.2]) {
    const bar = new THREE.Mesh(trackDisposable(new THREE.BoxGeometry(24, 0.16, 0.16)), trussMat);
    bar.position.set(0, rigY + 0.18, lz);
    overheadRigGrp.add(bar);

    for (const lx of [-10, -5, 0, 5, 10]) {
      const housing = new THREE.Mesh(fixtureBodyGeo, darkMetalMat);
      housing.position.set(lx, rigY, lz);
      housing.lookAt(lx * 0.65, 0, lz * 0.35);
      overheadRigGrp.add(housing);

      const lens = new THREE.Mesh(lampGlowGeo, lampGlowMat);
      lens.position.set(0, -0.15, 0);
      lens.rotation.x = Math.PI / 2;
      housing.add(lens);

      if (Math.abs(lx) === 5 || lx === 0) {
        const cone = new THREE.Mesh(coneGeo, coneMat);
        cone.position.set(lx, rigY - 5.1, lz);
        cone.rotation.x = lz > 0 ? 0.12 : -0.12;
        overheadRigGrp.add(cone);
      }
    }
  }

  // --- 7. Hanging 3D Jumbotron scoreboard over center infield ---
  const jumbotronGrp = new THREE.Group();
  jumbotronGrp.name = 'jumbotron';
  const jumboY = 7.75;
  jumbotronGrp.position.set(0, jumboY, 0);
  arenaGroup.add(jumbotronGrp);

  const jumboW = 6.2;
  const jumboH = 2.7;
  const jumboD = 4.0;

  const jumboFrame = new THREE.Mesh(
    trackDisposable(new THREE.BoxGeometry(jumboW, jumboH, jumboD)),
    trackDisposable(new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.38, metalness: 0.72 })),
  );
  jumbotronGrp.add(jumboFrame);

  // Subtle glowing accent trim rings top (Home) & bottom (Away)
  const trimHome = trackDisposable(
    new THREE.MeshBasicMaterial({ color: 0xe11d48 }),
  );
  const trimAway = trackDisposable(
    new THREE.MeshBasicMaterial({ color: 0x0284c7 }),
  );
  const topTrim = new THREE.Mesh(
    trackDisposable(new THREE.BoxGeometry(jumboW + 0.14, 0.1, jumboD + 0.14)),
    trimHome,
  );
  topTrim.position.y = jumboH * 0.5 + 0.04;
  jumbotronGrp.add(topTrim);

  const botTrim = new THREE.Mesh(
    trackDisposable(new THREE.BoxGeometry(jumboW + 0.14, 0.1, jumboD + 0.14)),
    trimAway,
  );
  botTrim.position.y = -jumboH * 0.5 - 0.04;
  jumbotronGrp.add(botTrim);

  // Steel suspension cables connecting jumbotron to ceiling trusses
  const cableH = 12.1 - (jumboY + jumboH * 0.5);
  const cableGeo = trackDisposable(new THREE.CylinderGeometry(0.03, 0.03, cableH, 6));
  for (const cx of [-2.4, 2.4]) {
    for (const cz of [-1.4, 1.4]) {
      const cable = new THREE.Mesh(cableGeo, steelMat);
      cable.position.set(cx, jumboH * 0.5 + cableH * 0.5, cz);
      jumbotronGrp.add(cable);
    }
  }

  // Dynamic CanvasTexture for all 4 Jumbotron screens
  const jbCanvas = document.createElement('canvas');
  jbCanvas.width = 1024;
  jbCanvas.height = 448;
  const jbCtx = jbCanvas.getContext('2d')!;
  const jbTex = trackDisposable(new THREE.CanvasTexture(jbCanvas));
  jbTex.colorSpace = THREE.SRGBColorSpace;
  jbTex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());

  const screenMat = trackDisposable(
    new THREE.MeshBasicMaterial({ map: jbTex }),
  );
  const wideScreenGeo = trackDisposable(new THREE.PlaneGeometry(jumboW - 0.34, jumboH - 0.34));
  const sideScreenGeo = trackDisposable(new THREE.PlaneGeometry(jumboD - 0.34, jumboH - 0.34));

  const frontScreen = new THREE.Mesh(wideScreenGeo, screenMat);
  frontScreen.position.set(0, 0, jumboD * 0.5 + 0.015);
  jumbotronGrp.add(frontScreen);

  const backScreen = new THREE.Mesh(wideScreenGeo, screenMat);
  backScreen.position.set(0, 0, -jumboD * 0.5 - 0.015);
  backScreen.rotation.y = Math.PI;
  jumbotronGrp.add(backScreen);

  const leftScreen = new THREE.Mesh(sideScreenGeo, screenMat);
  leftScreen.position.set(-jumboW * 0.5 - 0.015, 0, 0);
  leftScreen.rotation.y = -Math.PI * 0.5;
  jumbotronGrp.add(leftScreen);

  const rightScreen = new THREE.Mesh(sideScreenGeo, screenMat);
  rightScreen.position.set(jumboW * 0.5 + 0.015, 0, 0);
  rightScreen.rotation.y = Math.PI * 0.5;
  jumbotronGrp.add(rightScreen);

  // Team metadata state for jumbotron + crowd
  let teamHomeName = 'HOME';
  let teamAwayName = 'AWAY';
  let teamHomeColor = '#e11d48';
  let teamAwayColor = '#0284c7';
  let lastJumbotronKey = '';

  const renderJumbotron = (state: JumbotronState) => {
    const hName = state.homeName || teamHomeName;
    const aName = state.awayName || teamAwayName;
    const hCol = state.homeColor || teamHomeColor;
    const aCol = state.awayColor || teamAwayColor;
    const jamClockStr = formatJamClock(state.jamClock);
    const boutClockStr = formatJamClock(state.boutClock);

    const status =
      state.bannerText ??
      (state.powerJamTeam
        ? `POWER JAM • ${state.powerJamTeam === 'home' ? hName : aName}`
        : state.leadTeam
          ? `LEAD • ${state.leadTeam === 'home' ? hName : aName}`
          : state.mode === 'pre_jam'
            ? 'LINE UP'
            : state.mode === 'jam_summary'
              ? 'JAM COMPLETE'
              : state.mode === 'bout_over'
                ? 'FINAL SCORE'
                : 'LIVE BOUT');

    const key = `${hName}|${aName}|${hCol}|${aCol}|${state.homeScore}|${state.awayScore}|${state.period}|${state.jamNumber}|${jamClockStr}|${boutClockStr}|${status}`;
    if (key === lastJumbotronKey) return;
    lastJumbotronKey = key;

    const ctx = jbCtx;
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, 1024, 448);

    // Subtle LED scanline backdrop grid
    ctx.fillStyle = 'rgba(255,255,255,0.025)';
    for (let y = 0; y < 448; y += 8) {
      ctx.fillRect(0, y, 1024, 2);
    }

    // Home team panel (left)
    ctx.fillStyle = hCol;
    ctx.fillRect(20, 20, 310, 16);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(20, 36, 310, 318);
    ctx.strokeStyle = hCol;
    ctx.lineWidth = 4;
    ctx.strokeRect(20, 36, 310, 318);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 36px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(hName.slice(0, 10).toUpperCase(), 175, 92);

    ctx.font = '900 154px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = hCol;
    ctx.fillText(String(state.homeScore), 175, 232);

    if (state.leadTeam === 'home') {
      ctx.fillStyle = '#facc15';
      ctx.font = '900 24px system-ui, -apple-system, sans-serif';
      ctx.fillText('★ LEAD JAMMER', 175, 326);
    }

    // Away team panel (right)
    ctx.fillStyle = aCol;
    ctx.fillRect(694, 20, 310, 16);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(694, 36, 310, 318);
    ctx.strokeStyle = aCol;
    ctx.lineWidth = 4;
    ctx.strokeRect(694, 36, 310, 318);

    ctx.font = '800 36px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(aName.slice(0, 10).toUpperCase(), 849, 92);

    ctx.font = '900 154px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = aCol;
    ctx.fillText(String(state.awayScore), 849, 232);

    if (state.leadTeam === 'away') {
      ctx.fillStyle = '#facc15';
      ctx.font = '900 24px system-ui, -apple-system, sans-serif';
      ctx.fillText('★ LEAD JAMMER', 849, 326);
    }

    // Center clock panel
    ctx.fillStyle = '#111827';
    ctx.fillRect(352, 20, 320, 334);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 3;
    ctx.strokeRect(352, 20, 320, 334);

    ctx.font = '800 28px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`P${state.period}   •   JAM ${state.jamNumber}`, 512, 68);

    ctx.font = '900 110px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = state.jamClock < 10 && state.mode === 'playing' ? '#fb7185' : '#f8fafc';
    ctx.fillText(jamClockStr, 512, 178);

    ctx.font = '700 20px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.fillText('JAM CLOCK', 512, 242);

    ctx.font = '800 38px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#facc15';
    ctx.fillText(`BOUT ${boutClockStr}`, 512, 304);

    // Bottom status ticker bar
    const isPower = Boolean(state.powerJamTeam);
    ctx.fillStyle = isPower ? '#b91c1c' : '#1e293b';
    ctx.fillRect(20, 372, 984, 56);
    ctx.strokeStyle = isPower ? '#facc15' : '#38bdf8';
    ctx.lineWidth = 3;
    ctx.strokeRect(20, 372, 984, 56);

    ctx.font = '900 30px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = isPower ? '#fef08a' : '#f8fafc';
    ctx.fillText(status.toUpperCase(), 512, 401);

    jbTex.needsUpdate = true;
  };

  // Seed initial jumbotron render
  renderJumbotron({
    homeName: teamHomeName,
    awayName: teamAwayName,
    homeColor: teamHomeColor,
    awayColor: teamAwayColor,
    homeScore: 0,
    awayScore: 0,
    period: 1,
    jamNumber: 1,
    jamClock: 120,
    boutClock: 600,
    leadTeam: null,
    powerJamTeam: null,
    mode: 'title',
    bannerText: 'FLAT TRACK ROLLER DERBY',
  });

  // --- Animation state ---
  let cheerEnergy = 0;

  const updateSpectators = (elapsed: number) => {
    const cheer = cheerEnergy;
    for (let i = 0; i < specCount; i++) {
      const d = spectatorData[i];
      const idleBob = Math.sin(elapsed * 1.9 + d.phase) * 0.028;
      const cheerHop = cheer > 0.01 ? Math.abs(Math.sin(elapsed * 8.5 + d.phase * 1.7)) * 0.24 * cheer * d.cheerAmp : 0;
      const baseY = d.baseY + idleBob + cheerHop;
      const lean = cheer * Math.sin(elapsed * 9.0 + d.phase) * 0.14;

      // Torso
      dummy.position.set(d.baseX, baseY + 0.29 * d.scaleY, d.baseZ);
      dummy.rotation.set(lean, d.yaw, 0);
      dummy.scale.set(1, d.scaleY, 1);
      dummy.updateMatrix();
      specTorsos.setMatrixAt(i, dummy.matrix);

      // Head
      dummy.position.set(d.baseX, baseY + 0.68 * d.scaleY, d.baseZ);
      dummy.rotation.set(0, d.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      specHeads.setMatrixAt(i, dummy.matrix);

      // Arms (resting down idle, raised high waving when cheering!)
      const cosY = Math.cos(d.yaw);
      const sinY = Math.sin(d.yaw);
      const armRaise = cheer > 0.05 ? Math.min(1, cheer * d.cheerAmp) : 0;
      const armY = baseY + (0.34 + armRaise * 0.36) * d.scaleY;
      const wave = armRaise * Math.sin(elapsed * 12.0 + d.phase) * 0.28;

      for (const side of [-1, 1]) {
        const localX = side * (0.24 + armRaise * 0.05);
        const ax = d.baseX + localX * cosY;
        const az = d.baseZ - localX * sinY;
        dummy.position.set(ax, armY, az);
        dummy.rotation.set(0, d.yaw, side * (-0.12 + armRaise * -2.65) + wave);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        specArms.setMatrixAt(i * 2 + (side === -1 ? 0 : 1), dummy.matrix);
      }
    }
    specTorsos.instanceMatrix.needsUpdate = true;
    specHeads.instanceMatrix.needsUpdate = true;
    specArms.instanceMatrix.needsUpdate = true;
  };

  // Run one initial pose pass so spectators appear immediately on frame 0
  updateSpectators(0);

  return {
    envRT,
    update(dt: number, elapsed: number, jumbotronState: JumbotronState) {
      if (cheerEnergy > 0) {
        cheerEnergy = Math.max(0, cheerEnergy - dt * 0.42);
      }
      updateSpectators(elapsed);
      renderJumbotron(jumbotronState);
    },
    triggerCrowdCheer(intensity = 1.0) {
      cheerEnergy = Math.min(1.35, Math.max(cheerEnergy, clamp(intensity, 0.2, 1.35)));
    },
    setTeamNames(home: string, away: string, homeColor?: string, awayColor?: string) {
      teamHomeName = home;
      teamAwayName = away;
      const nextHome = homeColor ?? teamHomeColor;
      const nextAway = awayColor ?? teamAwayColor;
      const colorsChanged = nextHome !== teamHomeColor || nextAway !== teamAwayColor;
      teamHomeColor = nextHome;
      teamAwayColor = nextAway;
      curHomeColor.set(teamHomeColor);
      curAwayColor.set(teamAwayColor);
      homeChairMat.color.set(teamHomeColor);
      awayChairMat.color.set(teamAwayColor);
      trimHome.color.set(teamHomeColor);
      trimAway.color.set(teamAwayColor);
      rimHome.color.set(teamHomeColor);
      rimAway.color.set(teamAwayColor);
      if (colorsChanged) {
        const oldCrest = crestTex;
        crestTex = createInfieldCrestTexture(teamHomeColor, teamAwayColor);
        crestMat.map = crestTex;
        crestMat.needsUpdate = true;
        oldCrest.dispose();
      }
      applySpectatorColors();
      lastJumbotronKey = '';
    },
    setJumbotronVisible(visible: boolean) {
      jumbotronGrp.visible = visible;
      overheadRigGrp.visible = visible;
    },
    dispose() {
      disposed = true;
      scene.remove(arenaGroup);
      crestTex.dispose();
      for (const d of disposables) {
        d.dispose();
      }
      envRT.dispose();
      if (scene.environment === envRT.texture) {
        scene.environment = null;
      }
    },
  };
}
