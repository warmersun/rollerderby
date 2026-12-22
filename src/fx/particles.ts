import * as THREE from 'three';
import type { ParticleSystem } from '../types';

type TexKind = 'spark' | 'star' | 'dust' | 'streak' | 'confetti';

interface SpriteSlot {
  active: boolean;
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  velocity: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  startOpacity: number;
  gravity: number;
  drag: number;
  rotSpeed: number;
  swayFreq: number;
  swayAmp: number;
  swayPhase: number;
  twinkle: boolean;
  stretchZ: boolean;
  additive: boolean;
}

interface RingSlot {
  active: boolean;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  startOpacity: number;
}

const SPRITE_POOL_SIZE = 320;
const RING_POOL_SIZE = 18;

function makeCanvasTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, s: number) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function buildSparkTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(64, (ctx, s) => {
    const c = s / 2;
    const grad = ctx.createRadialGradient(c, c, 0, c, c, c * 0.94);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.28, 'rgba(255,244,200,0.92)');
    grad.addColorStop(0.65, 'rgba(255,190,70,0.4)');
    grad.addColorStop(1, 'rgba(255,140,20,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(c, c, c * 0.94, 0, Math.PI * 2);
    ctx.fill();
  });
}

function buildStarTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(64, (ctx, s) => {
    const c = s / 2;
    const glow = ctx.createRadialGradient(c, c, 0, c, c, c * 0.9);
    glow.addColorStop(0, 'rgba(255,255,255,1)');
    glow.addColorStop(0.32, 'rgba(255,245,195,0.75)');
    glow.addColorStop(1, 'rgba(255,215,90,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(c, c, c * 0.9, 0, Math.PI * 2);
    ctx.fill();

    // 5-point crisp derby star
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    const outer = s * 0.44;
    const inner = s * 0.19;
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outer : inner;
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      const x = c + Math.cos(a) * r;
      const y = c + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
  });
}

function buildDustTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(64, (ctx, s) => {
    const c = s / 2;
    const grad = ctx.createRadialGradient(c, c, c * 0.08, c, c, c * 0.92);
    grad.addColorStop(0, 'rgba(255,255,255,0.72)');
    grad.addColorStop(0.45, 'rgba(240,235,225,0.44)');
    grad.addColorStop(1, 'rgba(220,215,205,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(c, c, c * 0.92, 0, Math.PI * 2);
    ctx.fill();
  });
}

function buildStreakTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(64, (ctx, s) => {
    const c = s / 2;
    ctx.clearRect(0, 0, s, s);
    const grad = ctx.createRadialGradient(c, c, 0, c, c, c * 0.8);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.8)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.save();
    ctx.translate(c, c);
    ctx.scale(1.0, 0.28);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, c * 0.88, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });
}

function buildConfettiTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(32, (ctx, s) => {
    ctx.clearRect(0, 0, s, s);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(s * 0.14, s * 0.26, s * 0.72, s * 0.48);
  });
}

function parseColor(color: string | number, out: THREE.Color): THREE.Color {
  if (typeof color === 'number') {
    out.setHex(color);
  } else {
    out.set(color);
  }
  return out;
}

export class ParticleSystemImpl implements ParticleSystem {
  private readonly scene: THREE.Scene;
  private readonly group = new THREE.Group();
  private readonly textures: Record<TexKind, THREE.CanvasTexture>;
  private readonly ringGeometry: THREE.RingGeometry;
  private readonly spritePool: SpriteSlot[] = [];
  private readonly ringPool: RingSlot[] = [];
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly normalQuat = new THREE.Quaternion();
  private spriteCursor = 0;
  private ringCursor = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group.name = 'DerbyParticlePool';
    this.scene.add(this.group);

    this.textures = {
      spark: buildSparkTexture(),
      star: buildStarTexture(),
      dust: buildDustTexture(),
      streak: buildStreakTexture(),
      confetti: buildConfettiTexture(),
    };

    this.ringGeometry = new THREE.RingGeometry(0.68, 1.0, 32);

    // Pre-allocate pooled sprites (zero GC during gameplay!)
    for (let i = 0; i < SPRITE_POOL_SIZE; i++) {
      const material = new THREE.SpriteMaterial({
        map: this.textures.spark,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.NormalBlending,
      });
      const sprite = new THREE.Sprite(material);
      sprite.visible = false;
      sprite.frustumCulled = false;
      this.group.add(sprite);
      this.spritePool.push({
        active: false,
        sprite,
        material,
        velocity: new THREE.Vector3(),
        age: 0,
        maxAge: 1,
        startScale: 0.2,
        endScale: 0.05,
        startOpacity: 1,
        gravity: 0,
        drag: 1.5,
        rotSpeed: 0,
        swayFreq: 0,
        swayAmp: 0,
        swayPhase: 0,
        twinkle: false,
        stretchZ: false,
        additive: false,
      });
    }

    // Pre-allocate pooled shockwave rings
    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(this.ringGeometry, material);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.ringPool.push({
        active: false,
        mesh,
        material,
        age: 0,
        maxAge: 0.4,
        startScale: 0.2,
        endScale: 2.0,
        startOpacity: 0.85,
      });
    }
  }

  private acquireSprite(): SpriteSlot {
    for (let i = 0; i < SPRITE_POOL_SIZE; i++) {
      const idx = (this.spriteCursor + i) % SPRITE_POOL_SIZE;
      const slot = this.spritePool[idx];
      if (!slot.active) {
        this.spriteCursor = (idx + 1) % SPRITE_POOL_SIZE;
        return slot;
      }
    }
    // Recycle round-robin oldest
    const slot = this.spritePool[this.spriteCursor];
    this.spriteCursor = (this.spriteCursor + 1) % SPRITE_POOL_SIZE;
    return slot;
  }

  private acquireRing(): RingSlot {
    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const idx = (this.ringCursor + i) % RING_POOL_SIZE;
      const slot = this.ringPool[idx];
      if (!slot.active) {
        this.ringCursor = (idx + 1) % RING_POOL_SIZE;
        return slot;
      }
    }
    const slot = this.ringPool[this.ringCursor];
    this.ringCursor = (this.ringCursor + 1) % RING_POOL_SIZE;
    return slot;
  }

  private spawnSprite(opts: {
    tex: TexKind;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    color: string | number;
    maxAge: number;
    startScale: number;
    endScale: number;
    gravity: number;
    drag?: number;
    opacity?: number;
    rotSpeed?: number;
    swayFreq?: number;
    swayAmp?: number;
    additive?: boolean;
    twinkle?: boolean;
    stretchZ?: boolean;
  }): void {
    const slot = this.acquireSprite();
    slot.active = true;
    slot.age = 0;
    slot.maxAge = Math.max(0.08, opts.maxAge);
    slot.startScale = opts.startScale;
    slot.endScale = opts.endScale;
    slot.startOpacity = opts.opacity ?? 1;
    slot.gravity = opts.gravity;
    slot.drag = opts.drag ?? 1.8;
    slot.rotSpeed = opts.rotSpeed ?? 0;
    slot.swayFreq = opts.swayFreq ?? 0;
    slot.swayAmp = opts.swayAmp ?? 0;
    slot.swayPhase = Math.random() * Math.PI * 2;
    slot.twinkle = Boolean(opts.twinkle);
    slot.stretchZ = Boolean(opts.stretchZ);

    const nextAdditive = Boolean(opts.additive);
    if (slot.additive !== nextAdditive) {
      slot.additive = nextAdditive;
      slot.material.blending = nextAdditive ? THREE.AdditiveBlending : THREE.NormalBlending;
      slot.material.needsUpdate = true;
    }

    slot.material.map = this.textures[opts.tex];
    parseColor(opts.color, slot.material.color);
    slot.material.opacity = slot.startOpacity;
    slot.material.rotation = Math.random() * Math.PI * 2;

    slot.sprite.position.set(opts.x, opts.y, opts.z);
    if (slot.stretchZ) {
      slot.sprite.scale.set(opts.startScale * 1.9, opts.startScale * 0.55, 1);
    } else {
      slot.sprite.scale.set(opts.startScale, opts.startScale, 1);
    }
    slot.sprite.visible = true;
    slot.velocity.set(opts.vx, opts.vy, opts.vz);
  }

  private spawnRing(opts: {
    x: number;
    y: number;
    z: number;
    color: string | number;
    maxAge: number;
    startScale: number;
    endScale: number;
    opacity?: number;
    normal?: THREE.Vector3;
  }): void {
    const slot = this.acquireRing();
    slot.active = true;
    slot.age = 0;
    slot.maxAge = Math.max(0.1, opts.maxAge);
    slot.startScale = opts.startScale;
    slot.endScale = opts.endScale;
    slot.startOpacity = opts.opacity ?? 0.88;

    parseColor(opts.color, slot.material.color);
    slot.material.opacity = slot.startOpacity;
    slot.mesh.position.set(opts.x, opts.y, opts.z);
    slot.mesh.scale.setScalar(opts.startScale);

    if (opts.normal && opts.normal.lengthSq() > 0.001) {
      const n = opts.normal.clone().normalize();
      this.normalQuat.setFromUnitVectors(this.upVec, n);
      slot.mesh.quaternion.copy(this.normalQuat);
      slot.mesh.rotateX(Math.PI * 0.5);
    } else {
      slot.mesh.rotation.set(-Math.PI * 0.5, 0, 0);
    }
    slot.mesh.visible = true;
  }

  public emitBurst(
    position: THREE.Vector3,
    color: string | number,
    count: number,
    speed = 3.2,
    spread = 0.35,
    size = 0.22,
    life = 0.48,
  ): void {
    const safeCount = Math.max(1, Math.min(48, Math.round(count)));
    for (let i = 0; i < safeCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const elev = (Math.random() - 0.15) * Math.PI * 0.55;
      const spd = speed * (0.55 + Math.random() * 0.75);
      this.spawnSprite({
        tex: i % 3 === 0 ? 'star' : 'spark',
        x: position.x + (Math.random() - 0.5) * spread,
        y: position.y + (Math.random() - 0.5) * spread * 0.7,
        z: position.z + (Math.random() - 0.5) * spread,
        vx: Math.cos(theta) * Math.cos(elev) * spd,
        vy: Math.abs(Math.sin(elev)) * spd + 0.9,
        vz: Math.sin(theta) * Math.cos(elev) * spd,
        color,
        maxAge: life * (0.75 + Math.random() * 0.5),
        startScale: size * (0.8 + Math.random() * 0.45),
        endScale: size * 0.15,
        gravity: 5.5,
        drag: 2.3,
        rotSpeed: (Math.random() - 0.5) * 6,
        additive: true,
        twinkle: i % 2 === 0,
      });
    }
  }

  public emitImpactSparks(
    position: THREE.Vector3,
    normal?: THREE.Vector3,
    intensity = 1,
  ): void {
    const k = Math.max(0.4, Math.min(2.0, intensity));
    // Shockwave ring on impact plane
    this.spawnRing({
      x: position.x,
      y: Math.max(0.08, position.y),
      z: position.z,
      color: k > 1.1 ? 0xfbbf24 : 0xffffff,
      maxAge: 0.34,
      startScale: 0.22,
      endScale: 1.8 + k * 0.95,
      opacity: Math.min(0.95, 0.75 + k * 0.15),
      normal,
    });

    if (k > 1.05) {
      this.spawnRing({
        x: position.x,
        y: 0.05,
        z: position.z,
        color: 0xf43f5e,
        maxAge: 0.38,
        startScale: 0.3,
        endScale: 2.3 * k,
        opacity: 0.65,
      });
    }

    const sparkColors = [0xffffff, 0xfef08a, 0xfbbf24, 0xfb7185, 0x38bdf8];
    const count = Math.round(10 + k * 10);
    const nx = normal ? normal.x * 2.2 : 0;
    const ny = normal ? Math.abs(normal.y) * 1.4 : 0.8;
    const nz = normal ? normal.z * 2.2 : 0;

    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const spd = (2.8 + Math.random() * 4.2) * (0.75 + k * 0.35);
      this.spawnSprite({
        tex: i % 4 === 0 ? 'star' : i % 2 === 0 ? 'streak' : 'spark',
        x: position.x + (Math.random() - 0.5) * 0.2,
        y: position.y + (Math.random() - 0.5) * 0.2,
        z: position.z + (Math.random() - 0.5) * 0.2,
        vx: Math.cos(theta) * spd + nx,
        vy: 1.4 + Math.random() * 3.1 * k + ny,
        vz: Math.sin(theta) * spd + nz,
        color: sparkColors[Math.floor(Math.random() * sparkColors.length)],
        maxAge: 0.24 + Math.random() * 0.24,
        startScale: 0.24 + Math.random() * 0.16 * k,
        endScale: 0.03,
        gravity: 9.8,
        drag: 3.0,
        additive: true,
        stretchZ: i % 2 === 0,
      });
    }
  }

  public emitSkateDust(
    position: THREE.Vector3,
    velocity: THREE.Vector3,
    intensity = 1,
  ): void {
    const k = Math.max(0.2, Math.min(2.0, intensity));
    const count = k > 1.2 ? 3 : k > 0.65 ? 2 : 1;
    const dustPalette = [0xf5efe6, 0xe7dfd2, 0xfde68a];
    for (let i = 0; i < count; i++) {
      const isSpark = k > 1.0 && Math.random() < 0.4;
      this.spawnSprite({
        tex: isSpark ? 'streak' : 'dust',
        x: position.x + (Math.random() - 0.5) * 0.34,
        y: Math.max(0.05, position.y + 0.05),
        z: position.z + (Math.random() - 0.5) * 0.34,
        vx: -velocity.x * 0.18 + (Math.random() - 0.5) * 0.85,
        vy: 0.35 + Math.random() * 0.75 * k,
        vz: -velocity.z * 0.18 + (Math.random() - 0.5) * 0.85,
        color: isSpark ? 0xfbbf24 : dustPalette[Math.floor(Math.random() * dustPalette.length)],
        maxAge: isSpark ? 0.22 + Math.random() * 0.14 : 0.38 + Math.random() * 0.28,
        startScale: isSpark ? 0.14 + Math.random() * 0.1 : 0.18 + Math.random() * 0.14,
        endScale: isSpark ? 0.03 : 0.52 + Math.random() * 0.24,
        gravity: isSpark ? 5.5 : -0.4,
        drag: 2.6,
        opacity: isSpark ? 0.92 : 0.42 * Math.min(1.2, k),
        rotSpeed: (Math.random() - 0.5) * 2.2,
        additive: isSpark,
        stretchZ: isSpark,
      });
    }
  }

  public emitApexBurst(position: THREE.Vector3, color: string | number = 0xfbbf24): void {
    // Golden horizontal launch ring + angled halo ring
    this.spawnRing({
      x: position.x,
      y: Math.max(0.06, position.y),
      z: position.z,
      color: 0xfbbf24,
      maxAge: 0.58,
      startScale: 0.35,
      endScale: 3.1,
      opacity: 0.92,
    });
    this.spawnRing({
      x: position.x,
      y: Math.max(0.18, position.y + 0.18),
      z: position.z,
      color,
      maxAge: 0.48,
      startScale: 0.25,
      endScale: 2.4,
      opacity: 0.8,
    });

    const palette = [0xfef08a, 0xfbbf24, 0xffffff, color];
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const spd = 2.1 + Math.random() * 3.4;
      this.spawnSprite({
        tex: i % 2 === 0 ? 'star' : 'spark',
        x: position.x + Math.cos(a) * 0.25,
        y: position.y + 0.25 + Math.random() * 0.4,
        z: position.z + Math.sin(a) * 0.25,
        vx: Math.cos(a) * spd,
        vy: 1.8 + Math.random() * 2.9,
        vz: Math.sin(a) * spd,
        color: palette[i % palette.length],
        maxAge: 0.58 + Math.random() * 0.38,
        startScale: 0.32 + Math.random() * 0.18,
        endScale: 0.04,
        gravity: 2.6,
        drag: 1.8,
        rotSpeed: (Math.random() - 0.5) * 7,
        additive: true,
        twinkle: true,
      });
    }
  }

  public emitScoreConfetti(
    position: THREE.Vector3,
    primaryColor: string | number,
    accentColor: string | number,
  ): void {
    // Score ring + rising starburst confetti
    this.spawnRing({
      x: position.x,
      y: Math.max(0.12, position.y + 0.1),
      z: position.z,
      color: primaryColor,
      maxAge: 0.52,
      startScale: 0.3,
      endScale: 2.5,
      opacity: 0.88,
    });

    const colors = [primaryColor, accentColor, 0xfbbf24, 0xffffff];
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * 3.2;
      const isStar = i % 3 === 0;
      this.spawnSprite({
        tex: isStar ? 'star' : 'confetti',
        x: position.x + (Math.random() - 0.5) * 0.4,
        y: position.y + 1.0 + Math.random() * 0.5,
        z: position.z + (Math.random() - 0.5) * 0.4,
        vx: Math.cos(a) * spd,
        vy: 3.1 + Math.random() * 2.9,
        vz: Math.sin(a) * spd,
        color: colors[i % colors.length],
        maxAge: isStar ? 0.65 + Math.random() * 0.3 : 1.25 + Math.random() * 0.65,
        startScale: isStar ? 0.28 + Math.random() * 0.16 : 0.2 + Math.random() * 0.1,
        endScale: isStar ? 0.05 : 0.18,
        gravity: isStar ? 3.5 : 2.9,
        drag: isStar ? 2.0 : 1.9,
        rotSpeed: (Math.random() - 0.5) * 11,
        swayFreq: isStar ? 0 : 4.2 + Math.random() * 2.6,
        swayAmp: isStar ? 0 : 1.15 + Math.random() * 0.65,
        additive: isStar,
        twinkle: isStar,
      });
    }
  }

  public emitStarPassGlint(position: THREE.Vector3): void {
    this.spawnRing({
      x: position.x,
      y: position.y + 1.45,
      z: position.z,
      color: 0xfef08a,
      maxAge: 0.46,
      startScale: 0.2,
      endScale: 1.9,
      opacity: 0.95,
    });

    const palette = [0xffffff, 0xfef08a, 0xfbbf24, 0xfda4af, 0x38bdf8];
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      const spd = 1.6 + Math.random() * 2.4;
      this.spawnSprite({
        tex: 'star',
        x: position.x + Math.cos(a) * 0.22,
        y: position.y + 1.35 + (Math.random() - 0.5) * 0.45,
        z: position.z + Math.sin(a) * 0.22,
        vx: Math.cos(a) * spd,
        vy: 0.9 + Math.random() * 2.1,
        vz: Math.sin(a) * spd,
        color: palette[i % palette.length],
        maxAge: 0.55 + Math.random() * 0.35,
        startScale: 0.28 + Math.random() * 0.18,
        endScale: 0.03,
        gravity: 1.1,
        drag: 2.0,
        rotSpeed: (Math.random() - 0.5) * 8,
        additive: true,
        twinkle: true,
      });
    }
  }

  public update(dt: number): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    if (safeDt === 0) return;

    for (let i = 0; i < SPRITE_POOL_SIZE; i++) {
      const p = this.spritePool[i];
      if (!p.active) continue;

      p.age += safeDt;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }

      const t = p.age / p.maxAge;
      const damp = Math.exp(-p.drag * safeDt);
      p.velocity.multiplyScalar(damp);
      p.velocity.y -= p.gravity * safeDt;

      p.sprite.position.addScaledVector(p.velocity, safeDt);
      if (p.sprite.position.y < 0.03) {
        p.sprite.position.y = 0.03;
        if (p.velocity.y < 0) p.velocity.y *= -0.25;
      }

      if (p.swayAmp > 0) {
        p.sprite.position.x += Math.sin(p.age * p.swayFreq + p.swayPhase) * p.swayAmp * safeDt;
        p.sprite.position.z +=
          Math.cos(p.age * p.swayFreq * 0.72 + p.swayPhase) * p.swayAmp * 0.45 * safeDt;
      }

      let scale = p.startScale + (p.endScale - p.startScale) * (1 - (1 - t) * (1 - t));
      if (p.twinkle) {
        scale *= 0.72 + 0.46 * Math.sin(p.age * 24 + p.swayPhase);
      }
      const s = Math.max(0.01, scale);
      if (p.stretchZ) {
        p.sprite.scale.set(s * 1.9, s * 0.55, 1);
      } else {
        p.sprite.scale.set(s, s, 1);
      }

      p.material.rotation += p.rotSpeed * safeDt;

      const fadeStart = 0.42;
      if (t > fadeStart) {
        const a = 1 - (t - fadeStart) / (1 - fadeStart);
        p.material.opacity = Math.max(0, a * p.startOpacity);
      }
    }

    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const r = this.ringPool[i];
      if (!r.active) continue;

      r.age += safeDt;
      if (r.age >= r.maxAge) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }

      const t = r.age / r.maxAge;
      const eased = 1 - Math.pow(1 - t, 3);
      r.mesh.scale.setScalar(r.startScale + (r.endScale - r.startScale) * eased);
      r.material.opacity = Math.max(0, (1 - t) * (1 - t) * r.startOpacity);
    }
  }

  public dispose(): void {
    for (const slot of this.spritePool) {
      this.group.remove(slot.sprite);
      slot.material.dispose();
    }
    this.spritePool.length = 0;

    for (const slot of this.ringPool) {
      this.group.remove(slot.mesh);
      slot.material.dispose();
    }
    this.ringPool.length = 0;

    this.ringGeometry.dispose();
    for (const tex of Object.values(this.textures)) {
      tex.dispose();
    }
    this.scene.remove(this.group);
  }
}
