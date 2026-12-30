import type { InputManager } from './InputManager';
import {
  PLAYER_RADIUS,
  checkJumpPads,
  circleIntersectsOBBXZ,
  raycastWorld,
  resolvePlayerMovement,
  type MoveResult,
} from './Physics';
import type {
  ColliderBox,
  ColliderOBB,
  ColliderRamp,
  GameMode,
  HitResult,
  IAudioEngine,
  JumpPad,
  Vec3Like,
} from './types';

export interface PlayerCameraBasis {
  forward: Vec3Like;
  right: Vec3Like;
  up: Vec3Like;
}

export interface PlayerLevelColliders {
  boxes: readonly ColliderBox[];
  ramps: readonly ColliderRamp[];
  obbs?: readonly ColliderOBB[];
  jumpPads: readonly JumpPad[];
}

export interface PlayerUpdateOptions {
  isAds?: boolean;
  movementLocked?: boolean;
  lookSensitivityScale?: number;
}

interface MovementProfile {
  walkSpeed: number;
  sprintSpeed: number;
  crouchSpeed: number;
  adsMultiplier: number;
  standEyeHeight: number;
  crouchEyeHeight: number;
  slideEyeHeight: number;
  standHeight: number;
  crouchHeight: number;
  jumpSpeed: number;
  gravity: number;
  groundAccel: number;
  airAccel: number;
  groundFriction: number;
  leanEnabled: boolean;
  maxLeanOffset: number;
  maxLeanRollRad: number;
  slideEnabled: boolean;
  slideLaunchSpeed: number;
  slideDuration: number;
  slideMinSpeed: number;
  slideTiltRad: number;
  slideFovKick: number;
  sprintFovKick: number;
}

const DEG_TO_RAD = Math.PI / 180;
const MAX_PITCH = Math.PI * 0.485;
const MOUSE_SENS_RAD = 0.0022;
const LEAN_WALL_MARGIN = 0.16;
const POST_HIT_INVULN_SEC = 0.35;

const KILLHOUSE_PROFILE: MovementProfile = {
  walkSpeed: 5.2,
  sprintSpeed: 7.4,
  crouchSpeed: 3.1,
  adsMultiplier: 0.62,
  standEyeHeight: 1.65,
  crouchEyeHeight: 1.05,
  slideEyeHeight: 1.05,
  standHeight: 1.8,
  crouchHeight: 1.18,
  jumpSpeed: 6.8,
  gravity: 21.0,
  groundAccel: 52.0,
  airAccel: 14.0,
  groundFriction: 11.5,
  leanEnabled: true,
  maxLeanOffset: 0.48,
  maxLeanRollRad: 11 * DEG_TO_RAD,
  slideEnabled: false,
  slideLaunchSpeed: 0,
  slideDuration: 0,
  slideMinSpeed: 0,
  slideTiltRad: 0,
  slideFovKick: 0,
  sprintFovKick: 2.5,
};

const GAUNTLET_PROFILE: MovementProfile = {
  walkSpeed: 7.5,
  sprintSpeed: 10.8,
  crouchSpeed: 4.5,
  adsMultiplier: 0.72,
  standEyeHeight: 1.65,
  crouchEyeHeight: 1.05,
  slideEyeHeight: 0.85,
  standHeight: 1.8,
  crouchHeight: 1.0,
  jumpSpeed: 8.5,
  gravity: 21.5,
  groundAccel: 60.0,
  airAccel: 18.0,
  groundFriction: 10.0,
  leanEnabled: false,
  maxLeanOffset: 0,
  maxLeanRollRad: 0,
  slideEnabled: true,
  slideLaunchSpeed: 14.8,
  slideDuration: 0.72,
  slideMinSpeed: 5.4,
  slideTiltRad: 6 * DEG_TO_RAD,
  slideFovKick: 8.0,
  sprintFovKick: 4.5,
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

export class PlayerController {
  private readonly maxHealth = 100;
  private audio: IAudioEngine | null;
  private profile: MovementProfile = KILLHOUSE_PROFILE;
  private mode: GameMode = 'killhouse';

  private pos: Vec3Like = { x: 0, y: 0, z: 0 };
  private vel: Vec3Like = { x: 0, y: 0, z: 0 };
  private yaw = 0;
  private pitch = 0;
  private roll = 0;

  private health = 100;
  private grounded = true;
  private crouched = false;
  private sprinting = false;
  private sliding = false;
  private slideTimer = 0;
  private slideCooldown = 0;
  private slideDirX = 0;
  private slideDirZ = -1;
  private slideTiltCurrent = 0;
  private jumpPadCooldown = 0;

  private coyoteTimer = 0;
  private jumpBufferTimer = 0;

  private eyeHeight = 1.65;
  private fovOffset = 0;

  // Leaning damped spring
  private leanToggleState: -1 | 0 | 1 = 0;
  private leanSpringPos = 0;
  private leanSpringVel = 0;
  private leanClampedOffset = 0;
  private leanClampedRoll = 0;

  // Damage, recoil & flinch feedback
  private damageFlashAlpha = 0;
  private damageAngleRad: number | null = null;
  private damageGraceTimer = 0;
  private flinchPitch = 0;
  private flinchRoll = 0;
  private recoilPitch = 0;

  // Footsteps
  private footstepAccum = 0;

  // Pre-allocated scratch buffers to eliminate hot-loop GC allocations
  private readonly leanOrigin: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly leanDir: Vec3Like = { x: 1, y: 0, z: 0 };
  private readonly scratchMouseDelta = { dx: 0, dy: 0 };
  private readonly scratchMoveResult: MoveResult = {
    grounded: true,
    hitCeiling: false,
    onRampSlope: null,
  };
  private readonly scratchRampSlope: Vec3Like = { x: 0, y: 1, z: 0 };
  private readonly scratchLeanHit: HitResult = {
    hit: false,
    point: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    distance: 0,
  };

  constructor(audio?: IAudioEngine | null) {
    this.audio = audio ?? null;
  }

  setAudio(audio: IAudioEngine | null): void {
    this.audio = audio;
  }

  reset(spawn: { position: Vec3Like; yaw: number }, mode: GameMode): void {
    this.mode = mode;
    this.profile = mode === 'gauntlet' ? GAUNTLET_PROFILE : KILLHOUSE_PROFILE;

    this.pos.x = spawn.position.x;
    this.pos.y = spawn.position.y;
    this.pos.z = spawn.position.z;
    this.vel.x = 0;
    this.vel.y = 0;
    this.vel.z = 0;

    this.yaw = spawn.yaw;
    this.pitch = 0;
    this.roll = 0;

    this.health = this.maxHealth;
    this.grounded = true;
    this.crouched = false;
    this.sprinting = false;
    this.sliding = false;
    this.slideTimer = 0;
    this.slideCooldown = 0;
    this.slideDirX = -Math.sin(this.yaw);
    this.slideDirZ = -Math.cos(this.yaw);
    this.slideTiltCurrent = 0;
    this.jumpPadCooldown = 0;

    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;

    this.eyeHeight = this.profile.standEyeHeight;
    this.fovOffset = 0;

    this.leanToggleState = 0;
    this.leanSpringPos = 0;
    this.leanSpringVel = 0;
    this.leanClampedOffset = 0;
    this.leanClampedRoll = 0;

    this.damageFlashAlpha = 0;
    this.damageAngleRad = null;
    this.damageGraceTimer = 0;
    this.flinchPitch = 0;
    this.flinchRoll = 0;
    this.recoilPitch = 0;
    this.footstepAccum = 0;
  }

  update(
    rawDt: number,
    input: InputManager,
    level: PlayerLevelColliders,
    options?: PlayerUpdateOptions,
  ): void {
    const dt = clamp(rawDt, 0, 0.05);
    if (dt <= 0) return;

    const settings = input.getSettingsReadonly();
    const isAds = Boolean(options?.isAds);
    const movementLocked = Boolean(options?.movementLocked);
    const p = this.profile;

    // 1. Decay visual/damage/recoil feedback even when movement locked
    if (this.damageGraceTimer > 0) {
      this.damageGraceTimer = Math.max(0, this.damageGraceTimer - dt);
    }
    if (this.damageFlashAlpha > 0) {
      this.damageFlashAlpha = Math.max(0, this.damageFlashAlpha - dt * 2.2);
      if (this.damageFlashAlpha === 0) {
        this.damageAngleRad = null;
      }
    }
    this.flinchPitch = damp(this.flinchPitch, 0, 14, dt);
    this.flinchRoll = damp(this.flinchRoll, 0, 14, dt);
    this.recoilPitch *= Math.exp(-16 * dt);
    if (this.recoilPitch < 1e-5) {
      this.recoilPitch = 0;
    }

    if (movementLocked) {
      return;
    }

    // 2. Mouse look
    const { dx, dy } = input.consumeMouseDelta(this.scratchMouseDelta);
    if (dx !== 0 || dy !== 0) {
      const lookScale =
        options?.lookSensitivityScale !== undefined
          ? clamp(options.lookSensitivityScale, 0.1, 2.0)
          : 1.0;
      const sens = MOUSE_SENS_RAD * settings.sensitivity * lookScale;
      this.yaw -= dx * sens;
      this.pitch -= (settings.invertY ? -dy : dy) * sens;
      this.pitch = clamp(this.pitch, -MAX_PITCH, MAX_PITCH);
    }

    // 3. Basis vectors from yaw (Three.js -Z forward convention)
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    // 4. Directional inputs (WASD + Arrow fallback)
    const moveFwd =
      (input.isDown('KeyW') || input.isDown('ArrowUp') ? 1 : 0) -
      (input.isDown('KeyS') || input.isDown('ArrowDown') ? 1 : 0);
    const moveStrafe =
      (input.isDown('KeyD') || input.isDown('ArrowRight') ? 1 : 0) -
      (input.isDown('KeyA') || input.isDown('ArrowLeft') ? 1 : 0);

    let wishX = fwdX * moveFwd + rightX * moveStrafe;
    let wishZ = fwdZ * moveFwd + rightZ * moveStrafe;
    const wishLen = Math.sqrt(wishX * wishX + wishZ * wishZ);
    if (wishLen > 1e-5) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }

    const crouchHeld =
      input.isDown('ControlLeft') || input.isDown('ControlRight') || input.isDown('KeyC');
    const crouchPressed =
      input.wasPressed('ControlLeft') ||
      input.wasPressed('ControlRight') ||
      input.wasPressed('KeyC');
    const sprintHeld = input.isDown('ShiftLeft') || input.isDown('ShiftRight');
    const jumpPressed = input.wasPressed('Space');

    if (jumpPressed) {
      this.jumpBufferTimer = 0.1;
    } else if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    if (this.slideCooldown > 0) {
      this.slideCooldown = Math.max(0, this.slideCooldown - dt);
    }
    if (this.jumpPadCooldown > 0) {
      this.jumpPadCooldown = Math.max(0, this.jumpPadCooldown - dt);
    }

    const horizSpeed = Math.sqrt(this.vel.x * this.vel.x + this.vel.z * this.vel.z);

    // 5. Gauntlet momentum-based slide initiation (requires fresh crouch press edge)
    if (
      p.slideEnabled &&
      !this.sliding &&
      this.grounded &&
      this.slideCooldown <= 0 &&
      crouchPressed &&
      sprintHeld &&
      horizSpeed > 6.5
    ) {
      this.sliding = true;
      this.slideTimer = p.slideDuration;
      if (wishLen > 1e-5) {
        this.slideDirX = wishX;
        this.slideDirZ = wishZ;
      } else if (horizSpeed > 0.1) {
        this.slideDirX = this.vel.x / horizSpeed;
        this.slideDirZ = this.vel.z / horizSpeed;
      } else {
        this.slideDirX = fwdX;
        this.slideDirZ = fwdZ;
      }
      const launchSpeed = Math.max(p.slideLaunchSpeed, Math.min(horizSpeed + 2.0, 16.2));
      this.vel.x = this.slideDirX * launchSpeed;
      this.vel.z = this.slideDirZ * launchSpeed;
      this.audio?.playSlideStart();
    }

    // 6. Crouch state (respect ceiling clearance before standing up)
    if (this.sliding) {
      this.crouched = true;
    } else if (crouchHeld) {
      this.crouched = true;
    } else if (this.crouched) {
      // Check if player has headroom to stand back up
      if (this.canStand(level.boxes, level.obbs)) {
        this.crouched = false;
      }
    }

    this.sprinting =
      sprintHeld && !this.crouched && !this.sliding && !isAds && moveFwd > 0 && wishLen > 0;

    // 7. Horizontal movement acceleration & friction
    if (this.sliding) {
      this.slideTimer -= dt;
      // Allow subtle steering while sliding
      if (Math.abs(moveStrafe) > 0) {
        this.vel.x += rightX * moveStrafe * 8.5 * dt;
        this.vel.z += rightZ * moveStrafe * 8.5 * dt;
      }

      // Base slide deceleration (overridden/reduced downhill on ramps after physics pass)
      const curSpeed = Math.sqrt(this.vel.x * this.vel.x + this.vel.z * this.vel.z);
      const slideDecel = this.grounded ? 6.8 : 1.4;
      const nextSpeed = Math.max(0, curSpeed - slideDecel * dt);
      if (curSpeed > 1e-4) {
        const scale = nextSpeed / curSpeed;
        this.vel.x *= scale;
        this.vel.z *= scale;
      }

      if (
        this.slideTimer <= 0 ||
        !crouchHeld ||
        nextSpeed < p.slideMinSpeed
      ) {
        this.sliding = false;
        this.slideCooldown = 0.25;
      }
    } else {
      let targetSpeed = p.walkSpeed;
      if (this.crouched) {
        targetSpeed = p.crouchSpeed;
      } else if (this.sprinting) {
        targetSpeed = p.sprintSpeed;
      }
      if (isAds) {
        targetSpeed *= p.adsMultiplier;
      }

      if (this.grounded) {
        if (wishLen > 1e-5) {
          const targetVx = wishX * targetSpeed;
          const targetVz = wishZ * targetSpeed;
          const blend = 1 - Math.exp(-p.groundAccel * 0.28 * dt);
          this.vel.x += (targetVx - this.vel.x) * blend;
          this.vel.z += (targetVz - this.vel.z) * blend;
        } else {
          const drop = Math.exp(-p.groundFriction * dt);
          this.vel.x *= drop;
          this.vel.z *= drop;
          if (Math.abs(this.vel.x) < 0.02) this.vel.x = 0;
          if (Math.abs(this.vel.z) < 0.02) this.vel.z = 0;
        }
      } else {
        // Responsive air control preserving slide-hop momentum
        const maxAirWish = Math.max(targetSpeed, Math.min(horizSpeed, 15.2));
        if (wishLen > 1e-5) {
          const addX = wishX * p.airAccel * dt;
          const addZ = wishZ * p.airAccel * dt;
          const nextVx = this.vel.x + addX;
          const nextVz = this.vel.z + addZ;
          const nextLen = Math.sqrt(nextVx * nextVx + nextVz * nextVz);
          if (nextLen <= maxAirWish || nextLen < horizSpeed) {
            this.vel.x = nextVx;
            this.vel.z = nextVz;
          } else {
            // Redirect gently without losing speed
            const s = maxAirWish / nextLen;
            this.vel.x = nextVx * s;
            this.vel.z = nextVz * s;
          }
        }
      }
    }

    // 8. Jump (with coyote time, input buffer, and slide-hop jump-cancel)
    if (this.grounded) {
      this.coyoteTimer = 0.09;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (this.jumpBufferTimer > 0 && (this.grounded || this.coyoteTimer > 0)) {
      const wasSliding = this.sliding;
      this.vel.y = p.jumpSpeed;
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;

      if (wasSliding) {
        this.sliding = false;
        this.slideCooldown = 0.2;
        // Reward crisp slide-hop with slight horizontal momentum preserve
        const hs = Math.sqrt(this.vel.x * this.vel.x + this.vel.z * this.vel.z);
        if (hs > 1e-4) {
          const boosted = Math.min(hs * 1.05, 15.4);
          this.vel.x = (this.vel.x / hs) * boosted;
          this.vel.z = (this.vel.z / hs) * boosted;
        }
      }
      this.audio?.playJump();
    }

    // 9. Gravity & position integration
    const prevGrounded = this.grounded;
    const prevVelY = this.vel.y;
    this.vel.y -= p.gravity * dt;

    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;
    this.pos.z += this.vel.z * dt;

    const colliderHeight = this.crouched ? p.crouchHeight : p.standHeight;
    const moveRes = resolvePlayerMovement(
      this.pos,
      this.vel,
      PLAYER_RADIUS,
      colliderHeight,
      level.boxes,
      level.ramps,
      this.scratchMoveResult,
      this.scratchRampSlope,
      level.obbs,
    );
    this.grounded = moveRes.grounded;

    // Downhill ramp momentum bonus while sliding in Gauntlet
    if (this.sliding && moveRes.onRampSlope !== null) {
      const slope = moveRes.onRampSlope;
      const downhillDot = this.vel.x * slope.x + this.vel.z * slope.z;
      if (downhillDot > 0.05) {
        // Accelerate down the slope and refresh slide duration slightly
        const boost = 13.5 * dt;
        this.vel.x += slope.x * boost;
        this.vel.z += slope.z * boost;
        const speed = Math.sqrt(this.vel.x * this.vel.x + this.vel.z * this.vel.z);
        if (speed > 17.5) {
          this.vel.x = (this.vel.x / speed) * 17.5;
          this.vel.z = (this.vel.z / speed) * 17.5;
        }
        this.slideTimer = Math.min(p.slideDuration, this.slideTimer + dt * 0.75);
      }
    }

    // Landing audio cue
    if (!prevGrounded && this.grounded && prevVelY < -3.0) {
      const intensity = clamp((-prevVelY - 3.0) / 13.0, 0.15, 1.0);
      this.audio?.playLand(intensity);
    }

    // 10. Jump pads
    if (this.jumpPadCooldown <= 0 && level.jumpPads.length > 0) {
      const pad = checkJumpPads(this.pos, PLAYER_RADIUS, level.jumpPads);
      if (pad !== null) {
        this.vel.y = pad.launchVelocity.y;
        if (Math.abs(pad.launchVelocity.x) > 0.05 || Math.abs(pad.launchVelocity.z) > 0.05) {
          this.vel.x = pad.launchVelocity.x;
          this.vel.z = pad.launchVelocity.z;
        }
        this.grounded = false;
        this.sliding = false;
        this.coyoteTimer = 0;
        this.jumpPadCooldown = 0.25;
        this.audio?.playJumpPad();
      }
    }

    // 11. Footsteps
    const postSpeed = Math.sqrt(this.vel.x * this.vel.x + this.vel.z * this.vel.z);
    if (this.grounded && !this.sliding && postSpeed > 1.2) {
      const strideLen = this.sprinting ? 2.85 : this.crouched ? 1.6 : 2.25;
      this.footstepAccum += postSpeed * dt;
      if (this.footstepAccum >= strideLen) {
        this.footstepAccum %= strideLen;
        this.audio?.playFootstep(this.sprinting, this.crouched);
      }
    } else if (postSpeed <= 1.2) {
      this.footstepAccum = 0.65;
    }

    // 12. Eye height smoothing
    const targetEye = this.sliding
      ? p.slideEyeHeight
      : this.crouched
        ? p.crouchEyeHeight
        : p.standEyeHeight;
    this.eyeHeight = damp(this.eyeHeight, targetEye, this.sliding ? 18 : 13, dt);

    // 13. Q/E Leaning with damped spring & raycast wall clamping
    this.updateLean(dt, input, settings.leanMode, rightX, rightZ, level);

    // 14. Slide camera tilt & dynamic speed FOV kick
    const targetSlideTilt = this.sliding
      ? (moveStrafe !== 0 ? -moveStrafe : -1) * p.slideTiltRad
      : 0;
    this.slideTiltCurrent = damp(this.slideTiltCurrent, targetSlideTilt, 12, dt);

    this.roll = this.leanClampedRoll + this.slideTiltCurrent + this.flinchRoll;

    let targetFovOffset = 0;
    if (this.sliding) {
      const ratio = clamp(postSpeed / Math.max(1, p.slideLaunchSpeed), 0.35, 1.15);
      targetFovOffset = p.slideFovKick * ratio;
    } else if (this.sprinting && postSpeed > p.walkSpeed) {
      const t = clamp(
        (postSpeed - p.walkSpeed) / Math.max(1, p.sprintSpeed - p.walkSpeed),
        0,
        1,
      );
      targetFovOffset = p.sprintFovKick * t;
    }
    this.fovOffset = damp(this.fovOffset, targetFovOffset, 9, dt);
  }

  private canStand(boxes: readonly ColliderBox[], obbs?: readonly ColliderOBB[]): boolean {
    const standTop = this.pos.y + this.profile.standHeight;
    const checkMin = this.pos.y + this.profile.crouchHeight * 0.5;
    const r = PLAYER_RADIUS * 0.85;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.maxY <= checkMin || b.minY >= standTop) continue;
      const cx = this.pos.x < b.minX ? b.minX : this.pos.x > b.maxX ? b.maxX : this.pos.x;
      const cz = this.pos.z < b.minZ ? b.minZ : this.pos.z > b.maxZ ? b.maxZ : this.pos.z;
      const dx = this.pos.x - cx;
      const dz = this.pos.z - cz;
      if (dx * dx + dz * dz < r * r) {
        return false;
      }
    }
    if (obbs) {
      for (let i = 0; i < obbs.length; i++) {
        const o = obbs[i];
        if (o.maxY <= checkMin || o.minY >= standTop) continue;
        if (circleIntersectsOBBXZ(this.pos.x, this.pos.z, r, o)) {
          return false;
        }
      }
    }
    return true;
  }

  private updateLean(
    dt: number,
    input: InputManager,
    leanMode: 'hold' | 'toggle',
    rightX: number,
    rightZ: number,
    level: PlayerLevelColliders,
  ): void {
    const p = this.profile;
    let targetLean = 0;

    if (p.leanEnabled) {
      if (leanMode === 'toggle') {
        if (input.wasPressed('KeyQ')) {
          this.leanToggleState = this.leanToggleState === -1 ? 0 : -1;
        }
        if (input.wasPressed('KeyE')) {
          this.leanToggleState = this.leanToggleState === 1 ? 0 : 1;
        }
        targetLean = this.leanToggleState;
      } else {
        this.leanToggleState = 0;
        const q = input.isDown('KeyQ');
        const e = input.isDown('KeyE');
        targetLean = (e ? 1 : 0) - (q ? 1 : 0);
      }
    } else {
      this.leanToggleState = 0;
    }

    // Critically damped spring (stiffness ~180, damping ~25)
    const stiffness = 180;
    const damping = 25;
    const accel = stiffness * (targetLean - this.leanSpringPos) - damping * this.leanSpringVel;
    this.leanSpringVel += accel * dt;
    this.leanSpringPos += this.leanSpringVel * dt;

    if (Math.abs(targetLean) < 1e-4 && Math.abs(this.leanSpringPos) < 1e-3 && Math.abs(this.leanSpringVel) < 1e-3) {
      this.leanSpringPos = 0;
      this.leanSpringVel = 0;
    }

    const desiredOffset = this.leanSpringPos * p.maxLeanOffset;
    if (Math.abs(desiredOffset) < 1e-4) {
      this.leanClampedOffset = 0;
      this.leanClampedRoll = 0;
      return;
    }

    const sign = desiredOffset > 0 ? 1 : -1;
    const maxDist = Math.abs(desiredOffset) + LEAN_WALL_MARGIN;

    this.leanOrigin.x = this.pos.x;
    this.leanOrigin.y = this.pos.y + this.eyeHeight;
    this.leanOrigin.z = this.pos.z;
    this.leanDir.x = rightX * sign;
    this.leanDir.y = 0;
    this.leanDir.z = rightZ * sign;

    const hit = raycastWorld(
      this.leanOrigin,
      this.leanDir,
      maxDist,
      level.boxes,
      level.ramps,
      this.scratchLeanHit,
      level.obbs,
    );

    let actualDist = Math.abs(desiredOffset);
    if (hit.hit) {
      actualDist = Math.max(0, Math.min(actualDist, hit.distance - LEAN_WALL_MARGIN));
    }

    this.leanClampedOffset = actualDist * sign;
    const ratio = p.maxLeanOffset > 0 ? this.leanClampedOffset / p.maxLeanOffset : 0;
    // Negative roll tilts clockwise (right lean tilts camera right)
    this.leanClampedRoll = -ratio * p.maxLeanRollRad;
  }

  takeDamage(amount: number, sourcePos?: Vec3Like, graceSec = POST_HIT_INVULN_SEC): void {
    if (amount <= 0 || this.health <= 0 || this.damageGraceTimer > 0) return;

    this.health = Math.max(0, this.health - amount);
    this.damageFlashAlpha = 1.0;
    this.damageGraceTimer = Math.max(0, graceSec);

    if (sourcePos) {
      const dx = sourcePos.x - this.pos.x;
      const dz = sourcePos.z - this.pos.z;
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      const fwdDot = dx * -sinY + dz * -cosY;
      const rightDot = dx * cosY + dz * -sinY;
      this.damageAngleRad = Math.atan2(rightDot, fwdDot);

      // Subtle directional camera flinch
      const flinchSign = rightDot >= 0 ? 1 : -1;
      this.flinchRoll += flinchSign * 0.024;
      this.flinchPitch -= 0.018;
    } else {
      this.damageAngleRad = null;
      this.flinchPitch -= 0.02;
    }

    this.audio?.playPlayerDamage();
  }

  addCameraRecoil(deltaPitch: number, maxPitch = 0.08): void {
    if (deltaPitch <= 0) return;
    this.recoilPitch = Math.min(maxPitch, this.recoilPitch + deltaPitch);
  }

  heal(amount: number): void {
    if (amount <= 0 || this.health <= 0) return;
    this.health = Math.min(this.maxHealth, this.health + amount);
  }

  healFull(): void {
    this.health = this.maxHealth;
    this.damageFlashAlpha = 0;
    this.damageAngleRad = null;
    this.damageGraceTimer = 0;
  }

  isAlive(): boolean {
    return this.health > 0;
  }

  getMode(): GameMode {
    return this.mode;
  }

  getHealth(): number {
    return this.health;
  }

  getMaxHealth(): number {
    return this.maxHealth;
  }

  getDamageFlashAlpha(): number {
    return this.damageFlashAlpha;
  }

  getDamageAngleRad(): number | null {
    return this.damageAngleRad;
  }

  getPosition(out?: Vec3Like): Vec3Like {
    if (out) {
      out.x = this.pos.x;
      out.y = this.pos.y;
      out.z = this.pos.z;
      return out;
    }
    return { x: this.pos.x, y: this.pos.y, z: this.pos.z };
  }

  getVelocity(out?: Vec3Like): Vec3Like {
    if (out) {
      out.x = this.vel.x;
      out.y = this.vel.y;
      out.z = this.vel.z;
      return out;
    }
    return { x: this.vel.x, y: this.vel.y, z: this.vel.z };
  }

  getEyePosition(out?: Vec3Like): Vec3Like {
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const ex = this.pos.x + cosY * this.leanClampedOffset;
    const ey = this.pos.y + this.eyeHeight;
    const ez = this.pos.z - sinY * this.leanClampedOffset;
    if (out) {
      out.x = ex;
      out.y = ey;
      out.z = ez;
      return out;
    }
    return { x: ex, y: ey, z: ez };
  }

  getViewEuler(out?: { pitch: number; yaw: number; roll: number }): {
    pitch: number;
    yaw: number;
    roll: number;
  } {
    const pitch = clamp(this.pitch + this.flinchPitch + this.recoilPitch, -MAX_PITCH, MAX_PITCH);
    if (out) {
      out.pitch = pitch;
      out.yaw = this.yaw;
      out.roll = this.roll;
      return out;
    }
    return {
      pitch,
      yaw: this.yaw,
      roll: this.roll,
    };
  }

  getFovOffset(): number {
    return this.fovOffset;
  }

  getSpeed(): number {
    return Math.sqrt(this.vel.x * this.vel.x + this.vel.z * this.vel.z);
  }

  getLeanOffset(): number {
    return this.leanClampedOffset;
  }

  isSliding(): boolean {
    return this.sliding;
  }

  isGrounded(): boolean {
    return this.grounded;
  }

  isSprinting(): boolean {
    return this.sprinting;
  }

  isCrouched(): boolean {
    return this.crouched;
  }

  getCameraBasis(out?: PlayerCameraBasis): PlayerCameraBasis {
    // Matches THREE.Euler(pitch, yaw, roll, 'YXZ')
    const p = clamp(this.pitch + this.flinchPitch + this.recoilPitch, -MAX_PITCH, MAX_PITCH);
    const y = this.yaw;
    const r = this.roll;

    const cp = Math.cos(p);
    const sp = Math.sin(p);
    const cy = Math.cos(y);
    const sy = Math.sin(y);
    const cr = Math.cos(r);
    const sr = Math.sin(r);

    // Column 0 (Right)
    const rx = cy * cr + sy * sp * sr;
    const ry = cp * sr;
    const rz = -sy * cr + cy * sp * sr;

    // Column 1 (Up)
    const ux = -cy * sr + sy * sp * cr;
    const uy = cp * cr;
    const uz = sy * sr + cy * sp * cr;

    // -Column 2 (Forward = -Z local)
    const fx = -sy * cp;
    const fy = sp;
    const fz = -cy * cp;

    if (out) {
      out.forward.x = fx;
      out.forward.y = fy;
      out.forward.z = fz;
      out.right.x = rx;
      out.right.y = ry;
      out.right.z = rz;
      out.up.x = ux;
      out.up.y = uy;
      out.up.z = uz;
      return out;
    }

    return {
      forward: { x: fx, y: fy, z: fz },
      right: { x: rx, y: ry, z: rz },
      up: { x: ux, y: uy, z: uz },
    };
  }
}
