import * as THREE from 'three';
import {
  TRACK_CONSTANTS,
  getTrackTangent,
  worldToTrackCoords,
  wrapS,
} from '../track/geometry';

export type CameraPreset = 'chase' | 'broadcast' | 'apex' | 'overhead';

const MIN_DISTANCE = 5.0;
const MAX_DISTANCE = 19.0;
const DEFAULT_DISTANCE = 8.4;
const MIN_PITCH = 0.09;
const MAX_PITCH = 1.24;
const DEFAULT_PITCH = 0.36;
const FLOOR_CLEARANCE = 1.15;
const TARGET_HEIGHT_OFFSET = 1.32;
const BASE_FOV = 56;
const SPRINT_FOV_KICK = 9.5;
const AIR_FOV_KICK = 5.0;

// Arena wall limits slightly outside the 32.92m × 22.86m floor safety lane
const CAM_LIMIT_X = TRACK_CONSTANTS.FLOOR_HALF_X + 2.2;
const CAM_LIMIT_Z = TRACK_CONSTANTS.FLOOR_HALF_Z + 2.2;

function normalizeAngleDiff(a: number, b: number): number {
  let diff = a - b;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/**
 * Smooth third-person follow camera orbiting behind the User's Jammer.
 * Forward convention matches skater meshes: forward = (Math.sin(yaw), 0, Math.cos(yaw)).
 */
export class CameraRig {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;

  private yaw = Math.PI * 0.5;
  private targetYaw = Math.PI * 0.5;
  private pitch = DEFAULT_PITCH;
  private targetPitch = DEFAULT_PITCH;
  private distance = DEFAULT_DISTANCE;
  private targetDistance = DEFAULT_DISTANCE;
  private currentFov = BASE_FOV;

  private dragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private userOrbitCooldown = 0;

  private shakeIntensity = 0;
  private shakeTime = 0;
  private titleAngle = 0.45;
  private preset: CameraPreset = 'chase';

  private readonly keys = new Set<string>();
  private readonly smoothFocus = new THREE.Vector3();
  private readonly desiredCamPos = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private readonly tempTangent = new THREE.Vector3();
  private initialized = false;

  private readonly onPointerDown: (e: PointerEvent) => void;
  private readonly onPointerMove: (e: PointerEvent) => void;
  private readonly onPointerUp: () => void;
  private readonly onWheel: (e: WheelEvent) => void;
  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onKeyUp: (e: KeyboardEvent) => void;
  private readonly onBlur: () => void;

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
    this.camera = camera;
    this.domElement = domElement;

    this.onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    };

    this.onPointerMove = (e: PointerEvent) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      // Drag right rotates view right (decreases yaw in +Z forward, +X left frame)
      this.targetYaw -= dx * 0.0056;
      this.targetPitch = Math.max(
        MIN_PITCH,
        Math.min(MAX_PITCH, this.targetPitch + dy * 0.0045),
      );
      this.userOrbitCooldown = 1.1;
      this.preset = 'chase';
    };

    this.onPointerUp = () => {
      this.dragging = false;
    };

    this.onWheel = (e: WheelEvent) => {
      if (isEditableElement(e.target)) return;
      e.preventDefault();
      this.targetDistance = Math.max(
        MIN_DISTANCE,
        Math.min(MAX_DISTANCE, this.targetDistance + e.deltaY * 0.0085),
      );
    };

    this.onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target)) return;
      if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
      }
      this.keys.add(e.code);
    };

    this.onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };

    this.onBlur = () => {
      this.dragging = false;
      this.keys.clear();
    };

    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  getYaw(): number {
    return this.yaw;
  }

  isManualOrbitActive(): boolean {
    return this.dragging || this.userOrbitCooldown > 0.15;
  }

  getPreset(): CameraPreset {
    return this.preset;
  }

  getLabel(): string {
    switch (this.preset) {
      case 'broadcast':
        return 'Broadcast';
      case 'apex':
        return 'Apex Cam';
      case 'overhead':
        return 'Overhead';
      default:
        return 'Chase';
    }
  }

  setPreset(preset: CameraPreset): void {
    this.preset = preset;
    this.userOrbitCooldown = 0;
  }

  addShake(intensity: number): void {
    this.shakeIntensity = Math.min(1.5, Math.max(this.shakeIntensity, intensity));
  }

  recenter(targetPos: THREE.Vector3, forwardYaw: number): void {
    this.preset = 'chase';
    this.targetYaw = forwardYaw;
    this.targetPitch = DEFAULT_PITCH;
    this.targetDistance = DEFAULT_DISTANCE;
    this.userOrbitCooldown = 0;
    if (!this.initialized) {
      this.reset(targetPos, forwardYaw);
    }
  }

  reset(targetPos: THREE.Vector3, initialYaw: number): void {
    this.preset = 'chase';
    this.yaw = initialYaw;
    this.targetYaw = initialYaw;
    this.pitch = DEFAULT_PITCH;
    this.targetPitch = DEFAULT_PITCH;
    this.distance = DEFAULT_DISTANCE;
    this.targetDistance = DEFAULT_DISTANCE;
    this.currentFov = BASE_FOV;
    this.shakeIntensity = 0;
    this.userOrbitCooldown = 0;
    this.dragging = false;

    this.smoothFocus.set(targetPos.x, targetPos.y + TARGET_HEIGHT_OFFSET, targetPos.z);
    this.initialized = true;
    this.applyChaseTransform();
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();
  }

  /** Slow scenic indoor arena orbit for the title / pre-bout screen. */
  updateTitleOrbit(dt: number): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    this.titleAngle += safeDt * 0.14;
    const rx = 15.2;
    const rz = 12.6;
    const camX = Math.sin(this.titleAngle) * rx;
    const camZ = Math.cos(this.titleAngle) * rz;
    const camY = 5.9 + Math.sin(this.titleAngle * 1.4) * 0.8;

    this.desiredCamPos.set(
      Math.max(-CAM_LIMIT_X, Math.min(CAM_LIMIT_X, camX)),
      camY,
      Math.max(-CAM_LIMIT_Z, Math.min(CAM_LIMIT_Z, camZ)),
    );
    this.camera.position.lerp(this.desiredCamPos, 1 - Math.exp(-3.5 * safeDt));
    this.lookTarget.set(0, 1.35, 1.2);
    this.camera.lookAt(this.lookTarget);

    this.currentFov += (54 - this.currentFov) * (1 - Math.exp(-4 * safeDt));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Track the jammer from the infield so the back rail never hides her chair. */
  followToBox(dt: number, pos: THREE.Vector3): void {
    this.lookTarget.set(pos.x, pos.y + 1.05, pos.z);
    this.smoothFocus.lerp(this.lookTarget, 1 - Math.exp(-15 * dt));
    this.desiredCamPos.set(pos.x - 1.8, pos.y + 4.2, Math.min(CAM_LIMIT_Z, pos.z + 6));
    this.camera.position.lerp(this.desiredCamPos, 1 - Math.exp(-6 * dt));
    this.camera.lookAt(this.smoothFocus);
    this.yaw = this.targetYaw = Math.atan2(
      this.smoothFocus.x - this.camera.position.x,
      this.smoothFocus.z - this.camera.position.z,
    );
    this.applyShake(dt);
    this.updateFov(dt, false, false);
  }

  update(
    dt: number,
    targetPos: THREE.Vector3,
    targetYawHeading: number,
    speed: number,
    isSprinting: boolean,
    isAirborne: boolean,
    isInBox = false,
  ): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);

    if (this.preset !== 'chase') {
      this.updateFixedPreset(safeDt, targetPos);
      this.applyShake(safeDt);
      this.updateFov(safeDt, isSprinting, isAirborne);
      return;
    }

    // Keyboard orbit (Arrow Left / Right)
    const keyTurnSpeed = 2.15;
    if (this.keys.has('ArrowLeft')) {
      this.targetYaw += keyTurnSpeed * safeDt;
      this.userOrbitCooldown = 1.1;
    }
    if (this.keys.has('ArrowRight')) {
      this.targetYaw -= keyTurnSpeed * safeDt;
      this.userOrbitCooldown = 1.1;
    }

    this.userOrbitCooldown = Math.max(0, this.userOrbitCooldown - safeDt);

    // Responsive look-ahead CCW track-tangent auto-follow so turns anticipate smoothly
    if (!this.dragging && this.userOrbitCooldown <= 0 && !isInBox) {
      const coords = worldToTrackCoords(targetPos.x, targetPos.z);
      const lookAhead = (coords.isTurn ? 2.6 : 1.6) + Math.min(1.0, speed * 0.08);
      const tangent = getTrackTangent(wrapS(coords.s + lookAhead), this.tempTangent);
      const trackYaw = Math.atan2(tangent.x, tangent.z);
      const headingDelta = normalizeAngleDiff(targetYawHeading, trackYaw);
      const goingBackwards = speed > 1.2 && Math.abs(headingDelta) > 2.35;

      const diff = normalizeAngleDiff(trackYaw, this.targetYaw);
      let autoStrength: number;
      if (goingBackwards) {
        autoStrength = 1.0;
      } else if (speed > 0.6) {
        autoStrength = coords.isTurn ? 9.5 : 5.5;
      } else {
        autoStrength = coords.isTurn ? 3.2 : 1.6;
      }
      this.targetYaw += diff * (1 - Math.exp(-autoStrength * safeDt));
    } else if (!this.dragging && this.userOrbitCooldown <= 0 && isInBox) {
      if (speed <= 0.6 && targetPos.z < -8.6) {
        // Unobstructed inside-rail Penalty Box overlook: stays strictly in front of the
        // back rail (z=-10.85) and signboard (z=-11.18) while framing both the seated
        // skater and the live pack on the back straightaway.
        const sideSign = targetPos.x <= 0 ? -1 : 1;
        const desiredX = Math.max(
          -CAM_LIMIT_X,
          Math.min(CAM_LIMIT_X, targetPos.x + sideSign * 2.15),
        );
        this.desiredCamPos.set(desiredX, 3.55, -10.48);
        this.lookTarget.set(targetPos.x * 0.45, 1.15, -3.2);

        const blend = 1 - Math.exp(-4.5 * safeDt);
        this.camera.position.lerp(this.desiredCamPos, blend);
        this.smoothFocus.lerp(this.lookTarget, blend);
        this.camera.lookAt(this.smoothFocus);

        const syncedYaw = Math.atan2(
          this.lookTarget.x - this.camera.position.x,
          this.lookTarget.z - this.camera.position.z,
        );
        this.yaw = syncedYaw;
        this.targetYaw = syncedYaw;

        this.applyShake(safeDt);
        this.updateFov(safeDt, false, false);
        return;
      }

      // Watch the skater skate briskly off the track into the Penalty Box
      const diff = normalizeAngleDiff(targetYawHeading, this.targetYaw);
      this.targetYaw += diff * (1 - Math.exp(-5.0 * safeDt));
    }

    const desiredDist = isInBox
      ? speed > 0.6
        ? Math.min(this.targetDistance, 8.2)
        : 6.2
      : isAirborne
        ? Math.min(MAX_DISTANCE, this.targetDistance + 0.9)
        : isSprinting
          ? Math.min(MAX_DISTANCE, this.targetDistance + 0.45)
          : this.targetDistance;

    const orbitBlend = 1 - Math.exp(-15.5 * safeDt);
    this.yaw += normalizeAngleDiff(this.targetYaw, this.yaw) * orbitBlend;
    this.pitch += (this.targetPitch - this.pitch) * orbitBlend;
    this.distance += (desiredDist - this.distance) * (1 - Math.exp(-6.5 * safeDt));

    const focusY = targetPos.y + TARGET_HEIGHT_OFFSET;
    if (!this.initialized) {
      this.smoothFocus.set(targetPos.x, focusY, targetPos.z);
      this.initialized = true;
    } else {
      const followBlend = 1 - Math.exp(-11.5 * safeDt);
      this.smoothFocus.x += (targetPos.x - this.smoothFocus.x) * followBlend;
      this.smoothFocus.y += (focusY - this.smoothFocus.y) * followBlend;
      this.smoothFocus.z += (targetPos.z - this.smoothFocus.z) * followBlend;
    }

    this.applyChaseTransform(isInBox);
    this.applyShake(safeDt);
    this.updateFov(safeDt, isSprinting, isAirborne);
  }

  private updateFixedPreset(dt: number, targetPos: THREE.Vector3): void {
    if (this.preset === 'broadcast') {
      this.desiredCamPos.set(targetPos.x * 0.45, 7.6, 13.0);
      this.lookTarget.set(targetPos.x * 0.65, 1.15, targetPos.z * 0.55);
    } else if (this.preset === 'apex') {
      this.desiredCamPos.set(12.8, 3.6, 6.2);
      this.lookTarget.set(targetPos.x * 0.5 + 4.0, 1.25, targetPos.z * 0.5);
    } else {
      // overhead — elevated above arena walls so the entire oval track + penalty box frame cleanly
      this.desiredCamPos.set(0, 22.0, 2.0);
      this.lookTarget.set(0, 0.0, -1.1);
    }

    this.desiredCamPos.x = Math.max(-CAM_LIMIT_X, Math.min(CAM_LIMIT_X, this.desiredCamPos.x));
    this.desiredCamPos.z = Math.max(-CAM_LIMIT_Z, Math.min(CAM_LIMIT_Z, this.desiredCamPos.z));

    const blend = 1 - Math.exp(-5.0 * dt);
    this.camera.position.lerp(this.desiredCamPos, blend);
    this.smoothFocus.lerp(this.lookTarget, blend);
    this.camera.lookAt(this.smoothFocus);
  }

  private applyChaseTransform(clampInBox = false): void {
    const horizDist = Math.cos(this.pitch) * this.distance;
    const vertOffset = Math.sin(this.pitch) * this.distance;

    // Camera sits behind heading: forward = (sin(yaw), 0, cos(yaw))
    let camX = this.smoothFocus.x - Math.sin(this.yaw) * horizDist;
    let camZ = this.smoothFocus.z - Math.cos(this.yaw) * horizDist;
    let camY = this.smoothFocus.y + vertOffset;

    // Clamp inside arena walls and above hardwood floor (and in front of penalty box sign when in box)
    camX = Math.max(-CAM_LIMIT_X, Math.min(CAM_LIMIT_X, camX));
    camZ = Math.max(clampInBox ? -10.5 : -CAM_LIMIT_Z, Math.min(CAM_LIMIT_Z, camZ));
    camY = Math.max(FLOOR_CLEARANCE, Math.min(18.5, camY));

    this.camera.position.set(camX, camY, camZ);
    this.lookTarget.set(
      this.smoothFocus.x + Math.sin(this.yaw) * 1.9,
      this.smoothFocus.y + 0.08,
      this.smoothFocus.z + Math.cos(this.yaw) * 1.9,
    );
    this.camera.lookAt(this.lookTarget);
  }

  private applyShake(dt: number): void {
    if (this.shakeIntensity > 0.002) {
      this.shakeTime += dt * 44;
      const s = this.shakeIntensity * 0.22;
      this.camera.position.x += Math.sin(this.shakeTime * 1.3) * s;
      this.camera.position.y += Math.cos(this.shakeTime * 1.7) * s * 0.85;
      this.camera.position.z += Math.sin(this.shakeTime * 1.1 + 1.2) * s * 0.6;
      this.shakeIntensity *= Math.exp(-9.0 * dt);
    } else {
      this.shakeIntensity = 0;
    }
  }

  private updateFov(dt: number, isSprinting: boolean, isAirborne: boolean): void {
    const targetFov =
      BASE_FOV + (isSprinting ? SPRINT_FOV_KICK : 0) + (isAirborne ? AIR_FOV_KICK : 0);
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-6.5 * dt));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }

  dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.domElement.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.keys.clear();
  }
}
