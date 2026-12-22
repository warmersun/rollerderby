import {
  getInnerBoundaryPoints,
  getOuterBoundaryPoints,
  getPenaltyBoxSeats,
  getTrackBoundsAt,
  TRACK_CONSTANTS,
  TRACK_LENGTH,
  wrapS,
} from '../track/geometry';
import type { PenaltyBoxSeat, RadarBlip, TeamPalette } from '../types';

export interface RadarRefereeBlip {
  id: string;
  role: 'jam_ref' | 'pack_ref';
  x: number;
  z: number;
  yaw: number;
}

export interface RadarRenderParams {
  blips: RadarBlip[];
  referees?: RadarRefereeBlip[];
  homePalette: TeamPalette;
  awayPalette: TeamPalette;
  packFrontS: number;
  packRearS: number;
  packValid: boolean;
  homeShort: string;
  awayShort: string;
  time: number;
}

interface Pt2 {
  x: number;
  y: number;
}

interface Segment2 {
  a: Pt2;
  b: Pt2;
}

const DEFAULT_WIDTH = 290;
const DEFAULT_HEIGHT = 192;

export class RadarRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly width: number;
  private readonly height: number;
  private readonly dpr: number;

  // World -> Canvas linear transform
  private readonly scale: number;
  private readonly offsetX: number;
  private readonly offsetY: number;

  // Precomputed static WFTDA track geometry in canvas CSS coordinates
  private readonly innerPoly: Pt2[];
  private readonly outerPoly: Pt2[];
  private readonly hashTicks: Segment2[];
  private readonly pivotLine: Segment2;
  private readonly jammerLine: Segment2;
  private readonly penaltySeats: PenaltyBoxSeat[];
  private readonly floorRect: { x: number; y: number; w: number; h: number };

  constructor(canvas: HTMLCanvasElement, width = DEFAULT_WIDTH, height = DEFAULT_HEIGHT) {
    this.canvas = canvas;
    this.width = width;
    this.height = height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.round(width * this.dpr);
    this.canvas.height = Math.round(height * this.dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.ctx = this.canvas.getContext('2d');

    // Fit full arena floor (32.92 m x 22.86 m) with clean breathing margin
    const padX = 10;
    const padY = 9;
    const worldW = TRACK_CONSTANTS.FLOOR_WIDTH;
    const worldH = TRACK_CONSTANTS.FLOOR_DEPTH;
    const sx = (width - padX * 2) / worldW;
    const sy = (height - padY * 2) / worldH;
    this.scale = Math.min(sx, sy);
    this.offsetX = width * 0.5;
    this.offsetY = height * 0.5 + 2; // tiny downward bias gives Penalty Box crisp headroom

    this.floorRect = {
      x: this.toCanvasX(-TRACK_CONSTANTS.FLOOR_HALF_X),
      y: this.toCanvasY(-TRACK_CONSTANTS.FLOOR_HALF_Z),
      w: worldW * this.scale,
      h: worldH * this.scale,
    };

    const innerWorld = getInnerBoundaryPoints(160);
    const outerWorld = getOuterBoundaryPoints(160);
    this.innerPoly = innerWorld.map((p) => this.project(p.x, p.z));
    this.outerPoly = outerWorld.map((p) => this.project(p.x, p.z));

    // 10 ft hash ticks around the full track
    this.hashTicks = [];
    const hashStep = TRACK_CONSTANTS.HASH_INTERVAL;
    const tickCount = Math.floor(TRACK_LENGTH / hashStep);
    for (let i = 0; i < tickCount; i++) {
      const s = i * hashStep;
      const sample = getTrackBoundsAt(s);
      const a = this.project(sample.inner.x, sample.inner.z);
      const b = this.project(
        sample.inner.x + sample.normal.x * 0.48,
        sample.inner.z + sample.normal.z * 0.48,
      );
      this.hashTicks.push({ a, b });

      const c = this.project(sample.outer.x, sample.outer.z);
      const d = this.project(
        sample.outer.x - sample.normal.x * 0.48,
        sample.outer.z - sample.normal.z * 0.48,
      );
      this.hashTicks.push({ a: c, b: d });
    }

    const pivot = getTrackBoundsAt(TRACK_CONSTANTS.PIVOT_LINE_S);
    this.pivotLine = {
      a: this.project(pivot.inner.x, pivot.inner.z),
      b: this.project(pivot.outer.x, pivot.outer.z),
    };

    const jammer = getTrackBoundsAt(TRACK_CONSTANTS.JAMMER_LINE_S);
    this.jammerLine = {
      a: this.project(jammer.inner.x, jammer.inner.z),
      b: this.project(jammer.outer.x, jammer.outer.z),
    };

    this.penaltySeats = getPenaltyBoxSeats();
  }

  private toCanvasX(wx: number): number {
    return this.offsetX + wx * this.scale;
  }

  private toCanvasY(wz: number): number {
    return this.offsetY + wz * this.scale;
  }

  private project(wx: number, wz: number): Pt2 {
    return {
      x: this.toCanvasX(wx),
      y: this.toCanvasY(wz),
    };
  }

  update(params: RadarRenderParams): void {
    const ctx = this.ctx;
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.drawBackdrop(ctx);
    this.drawPenaltyBox(ctx, params.homePalette, params.awayPalette);
    this.drawTrackSurface(ctx);

    if (params.packValid) {
      this.drawTrackArc(
        ctx,
        params.packRearS - TRACK_CONSTANTS.ENGAGEMENT_ZONE_BACK_M,
        params.packFrontS + TRACK_CONSTANTS.ENGAGEMENT_ZONE_FRONT_M,
        'rgba(250, 204, 21, 0.22)',
        'rgba(253, 224, 71, 0.65)',
        true,
      );
      this.drawTrackArc(
        ctx,
        params.packRearS,
        params.packFrontS,
        'rgba(56, 189, 248, 0.16)',
        'rgba(125, 211, 252, 0.45)',
        false,
      );
    }

    this.drawTrackLinesAndMarkers(ctx, params.homeShort, params.awayShort);
    this.drawDirectionArrows(ctx);
    if (params.referees && params.referees.length > 0) {
      this.drawReferees(ctx, params.referees);
    }
    this.drawBlips(ctx, params.blips, params.homePalette, params.awayPalette, params.time);

    ctx.restore();
  }

  private drawBackdrop(ctx: CanvasRenderingContext2D): void {
    const { width, height, floorRect } = this;

    // Deep arena slate background with subtle spotlight gradient
    const bg = ctx.createRadialGradient(
      width * 0.5,
      height * 0.5,
      10,
      width * 0.5,
      height * 0.5,
      width * 0.62,
    );
    bg.addColorStop(0, '#0f1d32');
    bg.addColorStop(1, '#050b16');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Subtle safety zone / arena floor boundary
    ctx.fillStyle = 'rgba(15, 28, 46, 0.55)';
    this.roundRect(ctx, floorRect.x, floorRect.y, floorRect.w, floorRect.h, 8);
    ctx.fill();

    ctx.strokeStyle = 'rgba(148, 197, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Faint radar grid lines inside arena floor
    ctx.save();
    ctx.beginPath();
    this.roundRect(ctx, floorRect.x, floorRect.y, floorRect.w, floorRect.h, 8);
    ctx.clip();
    ctx.strokeStyle = 'rgba(148, 197, 255, 0.05)';
    ctx.lineWidth = 0.75;
    const step = 4 * this.scale;
    for (let x = this.offsetX % step; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = this.offsetY % step; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawPenaltyBox(
    ctx: CanvasRenderingContext2D,
    homePalette: TeamPalette,
    awayPalette: TeamPalette,
  ): void {
    // Enclosing penalty box zone outside top straightaway (-Z)
    const bx = this.toCanvasX(-3.75);
    const by = this.toCanvasY(-10.85);
    const bw = 7.5 * this.scale;
    const bh = 1.85 * this.scale;

    ctx.fillStyle = 'rgba(30, 41, 59, 0.85)';
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
    ctx.lineWidth = 1;
    this.roundRect(ctx, bx, by, bw, bh, 4);
    ctx.fill();
    ctx.stroke();

    // Center divider between home & away stalls
    ctx.beginPath();
    ctx.moveTo(this.toCanvasX(0), by + 1.5);
    ctx.lineTo(this.toCanvasX(0), by + bh - 1.5);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.stroke();

    // Individual seat stalls
    const stallSize = Math.max(4.5, 0.72 * this.scale);
    for (const seat of this.penaltySeats) {
      const p = this.project(seat.position.x, seat.position.z);
      const pal = seat.team === 'home' ? homePalette : awayPalette;
      ctx.fillStyle = pal.primary;
      ctx.globalAlpha = 0.28;
      ctx.fillRect(p.x - stallSize * 0.5, p.y - stallSize * 0.5, stallSize, stallSize);
      ctx.globalAlpha = 0.72;
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 0.8;
      ctx.strokeRect(p.x - stallSize * 0.5, p.y - stallSize * 0.5, stallSize, stallSize);
    }
    ctx.globalAlpha = 1;

    ctx.fillStyle = 'rgba(253, 224, 71, 0.78)';
    ctx.font = '700 9px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('PENALTY BOX', this.toCanvasX(0), by - 1.5);
  }

  private drawTrackSurface(ctx: CanvasRenderingContext2D): void {
    // Track oval fill using even-odd winding rule (outer minus inner)
    ctx.save();
    ctx.beginPath();
    this.tracePoly(ctx, this.outerPoly);
    this.tracePoly(ctx, this.innerPoly);
    ctx.fillStyle = '#1f3350';
    ctx.fill('evenodd');

    // Subtle infield surface
    ctx.beginPath();
    this.tracePoly(ctx, this.innerPoly);
    ctx.fillStyle = 'rgba(8, 17, 30, 0.86)';
    ctx.fill();
    ctx.restore();
  }

  private drawTrackArc(
    ctx: CanvasRenderingContext2D,
    sStartRaw: number,
    sEndRaw: number,
    fillStyle: string,
    strokeStyle: string,
    dashed: boolean,
  ): void {
    const sStart = wrapS(sStartRaw);
    const sEnd = wrapS(sEndRaw);
    let arcLen = sEnd - sStart;
    if (arcLen <= 0) arcLen += TRACK_LENGTH;
    // Guard against degenerate full wrap
    if (arcLen > TRACK_LENGTH * 0.96) arcLen = TRACK_LENGTH * 0.96;

    const steps = Math.max(12, Math.ceil(arcLen / 0.8));
    const innerPts: Pt2[] = [];
    const outerPts: Pt2[] = [];

    for (let i = 0; i <= steps; i++) {
      const s = wrapS(sStart + (arcLen * i) / steps);
      const b = getTrackBoundsAt(s);
      innerPts.push(this.project(b.inner.x, b.inner.z));
      outerPts.push(this.project(b.outer.x, b.outer.z));
    }

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(outerPts[0].x, outerPts[0].y);
    for (let i = 1; i < outerPts.length; i++) {
      ctx.lineTo(outerPts[i].x, outerPts[i].y);
    }
    for (let i = innerPts.length - 1; i >= 0; i--) {
      ctx.lineTo(innerPts[i].x, innerPts[i].y);
    }
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();

    // End cap boundary lines (front/back of engagement zone or pack)
    if (dashed) {
      ctx.setLineDash([2.5, 2]);
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = dashed ? 1.25 : 1;
    ctx.beginPath();
    ctx.moveTo(innerPts[0].x, innerPts[0].y);
    ctx.lineTo(outerPts[0].x, outerPts[0].y);
    ctx.moveTo(innerPts[innerPts.length - 1].x, innerPts[innerPts.length - 1].y);
    ctx.lineTo(outerPts[outerPts.length - 1].x, outerPts[outerPts.length - 1].y);
    ctx.stroke();
    ctx.restore();
  }

  private drawTrackLinesAndMarkers(
    ctx: CanvasRenderingContext2D,
    homeShort: string,
    awayShort: string,
  ): void {
    // 10ft hash ticks
    ctx.strokeStyle = 'rgba(226, 240, 255, 0.36)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (const tick of this.hashTicks) {
      ctx.moveTo(tick.a.x, tick.a.y);
      ctx.lineTo(tick.b.x, tick.b.y);
    }
    ctx.stroke();

    // Outer boundary line
    ctx.beginPath();
    this.tracePoly(ctx, this.outerPoly);
    ctx.strokeStyle = '#e2f1ff';
    ctx.lineWidth = 2.1;
    ctx.stroke();

    // Inner boundary line
    ctx.beginPath();
    this.tracePoly(ctx, this.innerPoly);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2.1;
    ctx.stroke();

    // Pivot Line (gold/white)
    ctx.beginPath();
    ctx.moveTo(this.pivotLine.a.x, this.pivotLine.a.y);
    ctx.lineTo(this.pivotLine.b.x, this.pivotLine.b.y);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 3.0;
    ctx.stroke();

    // Jammer Line (cyan/white)
    ctx.beginPath();
    ctx.moveTo(this.jammerLine.a.x, this.jammerLine.a.y);
    ctx.lineTo(this.jammerLine.b.x, this.jammerLine.b.y);
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2.6;
    ctx.stroke();

    // Line labels inside bottom straightaway margin
    ctx.font = '800 9px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#67e8f9';
    ctx.fillText('J', this.jammerLine.b.x, this.jammerLine.b.y + 3);
    ctx.fillStyle = '#fde047';
    ctx.fillText('P', this.pivotLine.b.x, this.pivotLine.b.y + 3);

    // Subtle infield emblem
    ctx.fillStyle = 'rgba(203, 230, 255, 0.28)';
    ctx.font = '900 13px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${homeShort}  vs  ${awayShort}`, this.toCanvasX(0), this.toCanvasY(-0.5));

    ctx.fillStyle = 'rgba(148, 197, 255, 0.34)';
    ctx.font = '700 9px Inter, system-ui, sans-serif';
    ctx.fillText('WFTDA FLAT TRACK · CCW ↺', this.toCanvasX(0), this.toCanvasY(1.35));
  }

  private drawDirectionArrows(ctx: CanvasRenderingContext2D): void {
    // Bottom straightaway travels +X; top straightaway travels -X
    const arrows: Array<{ x: number; y: number; angle: number }> = [
      { x: this.toCanvasX(0.7), y: this.toCanvasY(5.9), angle: 0 },
      { x: this.toCanvasX(-0.7), y: this.toCanvasY(-5.9), angle: Math.PI },
    ];
    ctx.save();
    ctx.strokeStyle = 'rgba(226, 240, 255, 0.26)';
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const ar of arrows) {
      ctx.save();
      ctx.translate(ar.x, ar.y);
      ctx.rotate(ar.angle);
      ctx.beginPath();
      ctx.moveTo(-4, -3);
      ctx.lineTo(2, 0);
      ctx.lineTo(-4, 3);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  private drawReferees(
    ctx: CanvasRenderingContext2D,
    referees: RadarRefereeBlip[],
  ): void {
    for (const ref of referees) {
      const px = this.toCanvasX(ref.x);
      const py = this.toCanvasY(ref.z);
      const r = ref.role === 'jam_ref' ? 5.8 : 5.4;

      ctx.save();
      // Heading indicator tick (Three.js +Z forward => (sin(yaw), cos(yaw)))
      const fx = Math.sin(ref.yaw);
      const fz = Math.cos(ref.yaw);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + fx * (r + 4.2), py + fz * (r + 4.2));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Zebra-striped diamond body
      ctx.beginPath();
      ctx.moveTo(px, py - r);
      ctx.lineTo(px + r, py);
      ctx.lineTo(px, py + r);
      ctx.lineTo(px - r, py);
      ctx.closePath();
      ctx.save();
      ctx.clip();
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
      ctx.fillStyle = '#f8fafc';
      for (let s = -r; s <= r; s += 3.2) {
        ctx.fillRect(px + s, py - r, 1.5, r * 2);
      }
      ctx.restore();

      ctx.strokeStyle = ref.role === 'jam_ref' ? '#fde047' : '#ffffff';
      ctx.lineWidth = 1.35;
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawBlips(
    ctx: CanvasRenderingContext2D,
    blips: RadarBlip[],
    homePalette: TeamPalette,
    awayPalette: TeamPalette,
    time: number,
  ): void {
    // Sort so blockers -> pivots -> jammers -> user jammer on top
    const ordered = [...blips].sort((a, b) => {
      const rank = (bl: RadarBlip): number => {
        if (bl.isUser) return 4;
        if (bl.role === 'jammer') return 3;
        if (bl.role === 'pivot') return 2;
        return 1;
      };
      return rank(a) - rank(b);
    });

    const pulse = 0.5 + 0.5 * Math.sin(time * 7.5);

    for (const blip of ordered) {
      const px = this.toCanvasX(blip.x);
      const py = this.toCanvasY(blip.z);
      const pal = blip.team === 'home' ? homePalette : awayPalette;

      ctx.save();
      if (blip.inBox) {
        ctx.globalAlpha = 0.58;
      }

      // Out-of-bounds amber halo
      if (!blip.inBounds && !blip.inBox) {
        ctx.beginPath();
        ctx.arc(px, py, blip.role === 'jammer' ? 10.8 : 8.8, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // User Jammer pulsing highlight ring + directional heading chevron
      if (blip.isUser) {
        const ringR = 11.5 + pulse * 4.0;
        ctx.beginPath();
        ctx.arc(px, py, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = blip.isLead
          ? `rgba(250, 204, 21, ${0.88 - pulse * 0.35})`
          : `rgba(255, 255, 255, ${0.92 - pulse * 0.35})`;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // Directional chevron (Three.js +Z forward => vector (sin(yaw), cos(yaw)))
        const fx = Math.sin(blip.yaw);
        const fz = Math.cos(blip.yaw);
        const angle = Math.atan2(fz, fx);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(15.5, 0);
        ctx.lineTo(8.2, -5.0);
        ctx.lineTo(9.8, 0);
        ctx.lineTo(8.2, 5.0);
        ctx.closePath();
        ctx.fillStyle = blip.isLead ? '#fde047' : '#ffffff';
        ctx.fill();
        ctx.restore();
      }

      if (blip.role === 'jammer') {
        // Lead jammer golden halo
        if (blip.isLead) {
          ctx.beginPath();
          ctx.arc(px, py, 10.5, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(250, 204, 21, 0.34)';
          ctx.fill();
        }
        // Bold 5-point star marker
        this.drawStar(ctx, px, py, 5, 8.8, 4.0);
        ctx.fillStyle = pal.primary;
        ctx.fill();
        ctx.strokeStyle = blip.isUser ? '#ffffff' : blip.isLead ? '#fde047' : '#f8fafc';
        ctx.lineWidth = blip.isUser ? 1.9 : 1.4;
        ctx.stroke();
      } else if (blip.role === 'pivot') {
        // Pivot: double / striped ring marker
        ctx.beginPath();
        ctx.arc(px, py, 6.8, 0, Math.PI * 2);
        ctx.fillStyle = pal.primary;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Center stripe
        ctx.beginPath();
        ctx.moveTo(px - 5.0, py - 1.3);
        ctx.lineTo(px + 5.0, py - 1.3);
        ctx.moveTo(px - 5.0, py + 1.3);
        ctx.lineTo(px + 5.0, py + 1.3);
        ctx.strokeStyle = pal.accent || '#f8fafc';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        // Blocker: crisp filled circle
        ctx.beginPath();
        ctx.arc(px, py, 5.6, 0, Math.PI * 2);
        ctx.fillStyle = pal.primary;
        ctx.fill();
        ctx.strokeStyle = blip.inBox ? '#fbbf24' : 'rgba(255, 255, 255, 0.9)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      // Subtle penalty box cross indicator
      if (blip.inBox) {
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px - 3.6, py - 3.6);
        ctx.lineTo(px + 3.6, py + 3.6);
        ctx.moveTo(px + 3.6, py - 3.6);
        ctx.lineTo(px - 3.6, py + 3.6);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  private drawStar(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    spikes: number,
    outerR: number,
    innerR: number,
  ): void {
    let rot = (Math.PI / 2) * 3;
    const step = Math.PI / spikes;
    ctx.beginPath();
    ctx.moveTo(cx, cy - outerR);
    for (let i = 0; i < spikes; i++) {
      ctx.lineTo(cx + Math.cos(rot) * outerR, cy + Math.sin(rot) * outerR);
      rot += step;
      ctx.lineTo(cx + Math.cos(rot) * innerR, cy + Math.sin(rot) * innerR);
      rot += step;
    }
    ctx.closePath();
  }

  private tracePoly(ctx: CanvasRenderingContext2D, pts: Pt2[]): void {
    if (pts.length === 0) return;
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.closePath();
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
}
