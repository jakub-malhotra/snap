import type { ColliderBox, ColliderOBB, ColliderRamp, HitResult, JumpPad, Vec3Like } from './types';

export const PLAYER_RADIUS = 0.38;
export const STEP_HEIGHT = 0.32;

const EPS = 1e-6;
const EMPTY_OBBS: readonly ColliderOBB[] = [];

export interface MoveResult {
  grounded: boolean;
  hitCeiling: boolean;
  onRampSlope: Vec3Like | null;
}

/**
 * Returns the ramp surface Y elevation at world coordinates (x, z),
 * or null if (x, z) is outside the ramp's horizontal footprint.
 */
export function getRampHeight(ramp: ColliderRamp, x: number, z: number): number | null {
  if (x < ramp.minX || x > ramp.maxX || z < ramp.minZ || z > ramp.maxZ) {
    return null;
  }

  let t = 0;
  switch (ramp.direction) {
    case '+x': {
      const span = ramp.maxX - ramp.minX;
      t = span > EPS ? (x - ramp.minX) / span : 0;
      break;
    }
    case '-x': {
      const span = ramp.maxX - ramp.minX;
      t = span > EPS ? (ramp.maxX - x) / span : 0;
      break;
    }
    case '+z': {
      const span = ramp.maxZ - ramp.minZ;
      t = span > EPS ? (z - ramp.minZ) / span : 0;
      break;
    }
    case '-z': {
      const span = ramp.maxZ - ramp.minZ;
      t = span > EPS ? (ramp.maxZ - z) / span : 0;
      break;
    }
  }

  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return ramp.lowY + t * (ramp.highY - ramp.lowY);
}

/**
 * Computes the unit upward surface normal of a ramp.
 * Its horizontal (x, z) components point downhill along the slope.
 */
function getRampNormal(ramp: ColliderRamp, out?: Vec3Like): Vec3Like {
  const rise = ramp.highY - ramp.lowY;
  let nx = 0;
  let nz = 0;

  switch (ramp.direction) {
    case '+x': {
      const run = Math.max(EPS, ramp.maxX - ramp.minX);
      nx = -rise / run;
      break;
    }
    case '-x': {
      const run = Math.max(EPS, ramp.maxX - ramp.minX);
      nx = rise / run;
      break;
    }
    case '+z': {
      const run = Math.max(EPS, ramp.maxZ - ramp.minZ);
      nz = -rise / run;
      break;
    }
    case '-z': {
      const run = Math.max(EPS, ramp.maxZ - ramp.minZ);
      nz = rise / run;
      break;
    }
  }

  const len = Math.sqrt(nx * nx + 1 + nz * nz);
  if (out) {
    out.x = nx / len;
    out.y = 1 / len;
    out.z = nz / len;
    return out;
  }
  return { x: nx / len, y: 1 / len, z: nz / len };
}

function circleIntersectsBoxXZ(
  x: number,
  z: number,
  radius: number,
  box: ColliderBox,
): boolean {
  const cx = x < box.minX ? box.minX : x > box.maxX ? box.maxX : x;
  const cz = z < box.minZ ? box.minZ : z > box.maxZ ? box.maxZ : z;
  const dx = x - cx;
  const dz = z - cz;
  return dx * dx + dz * dz < radius * radius;
}

/**
 * Checks whether a horizontal circle at world (x, z) overlaps a yaw-rotated OBB footprint.
 * Uses right-handed Y-rotation matching Three.js `mesh.rotation.y = obb.yaw`.
 */
export function circleIntersectsOBBXZ(
  x: number,
  z: number,
  radius: number,
  obb: ColliderOBB,
): boolean {
  const cosY = Math.cos(obb.yaw);
  const sinY = Math.sin(obb.yaw);
  const rx = x - obb.x;
  const rz = z - obb.z;
  // World -> OBB local (-yaw)
  const lx = rx * cosY - rz * sinY;
  const lz = rx * sinY + rz * cosY;
  const cx = lx < -obb.halfW ? -obb.halfW : lx > obb.halfW ? obb.halfW : lx;
  const cz = lz < -obb.halfD ? -obb.halfD : lz > obb.halfD ? obb.halfD : lz;
  const dx = lx - cx;
  const dz = lz - cz;
  return dx * dx + dz * dz < radius * radius;
}

function hasCeilingClearance(
  x: number,
  z: number,
  bottomY: number,
  topY: number,
  radius: number,
  boxes: readonly ColliderBox[],
  obbs: readonly ColliderOBB[],
  landingMaxY?: number,
): boolean {
  const r = radius * 0.92;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.maxY <= bottomY + 0.01 || b.minY >= topY - 0.01) continue;
    // Allow flush mezzanine landing slab at top end of ramp without falsely blocking
    if (landingMaxY !== undefined && b.maxY <= landingMaxY + 0.02 && b.maxY <= bottomY + 0.18) {
      continue;
    }
    if (circleIntersectsBoxXZ(x, z, r, b)) {
      return false;
    }
  }
  for (let i = 0; i < obbs.length; i++) {
    const o = obbs[i];
    if (o.maxY <= bottomY + 0.01 || o.minY >= topY - 0.01) continue;
    if (landingMaxY !== undefined && o.maxY <= landingMaxY + 0.02 && o.maxY <= bottomY + 0.18) {
      continue;
    }
    if (circleIntersectsOBBXZ(x, z, r, o)) {
      return false;
    }
  }
  return true;
}

function isLowEndRampEntry(ramp: ColliderRamp, x: number, z: number): boolean {
  switch (ramp.direction) {
    case '+x':
      return x < ramp.minX && z >= ramp.minZ && z <= ramp.maxZ;
    case '-x':
      return x > ramp.maxX && z >= ramp.minZ && z <= ramp.maxZ;
    case '+z':
      return z < ramp.minZ && x >= ramp.minX && x <= ramp.maxX;
    case '-z':
      return z > ramp.maxZ && x >= ramp.minX && x <= ramp.maxX;
  }
}

/**
 * Resolves cylinder/capsule player movement against axis-aligned boxes and ramps.
 * Mutates `pos` and `vel` in-place to apply sliding collisions, 0.32m step-up clearance,
 * solid ramp side/back wedge collision, floor/ceiling clamping, and safe ramp elevation.
 * Optionally writes the result into `out` and slope normal into `slopeOut` for zero-GC updates.
 */
export function resolvePlayerMovement(
  pos: Vec3Like,
  vel: Vec3Like,
  radius: number,
  height: number,
  boxes: readonly ColliderBox[],
  ramps: readonly ColliderRamp[],
  out?: MoveResult,
  slopeOut?: Vec3Like,
  obbs: readonly ColliderOBB[] = EMPTY_OBBS,
): MoveResult {
  let grounded = false;
  let hitCeiling = false;
  let onRampSlope: Vec3Like | null = null;

  // Pass 1: Pre-resolve vertical floor/ceiling if player center is squarely over/under a box
  // (prevents high-speed falls or jumps from being pushed horizontally off thin slabs).
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const insideXZ =
      pos.x >= b.minX - radius * 0.5 &&
      pos.x <= b.maxX + radius * 0.5 &&
      pos.z >= b.minZ - radius * 0.5 &&
      pos.z <= b.maxZ + radius * 0.5;
    if (!insideXZ) continue;

    // Landing on top of box while descending
    if (
      vel.y <= 0 &&
      pos.y < b.maxY &&
      pos.y + height * 0.5 >= b.maxY &&
      pos.x >= b.minX &&
      pos.x <= b.maxX &&
      pos.z >= b.minZ &&
      pos.z <= b.maxZ
    ) {
      pos.y = b.maxY;
      vel.y = 0;
      grounded = true;
    } else if (
      // Hitting underside (ceiling) while ascending
      vel.y > 0 &&
      pos.y + height > b.minY &&
      pos.y < b.minY &&
      pos.y + height - b.minY <= height * 0.5
    ) {
      pos.y = b.minY - height;
      vel.y = 0;
      hitCeiling = true;
    }
  }

  // Pass 1b: Pre-resolve vertical floor/ceiling vs yaw-rotated OBBs
  for (let i = 0; i < obbs.length; i++) {
    const o = obbs[i];
    const cosY = Math.cos(o.yaw);
    const sinY = Math.sin(o.yaw);
    const rx = pos.x - o.x;
    const rz = pos.z - o.z;
    const lx = rx * cosY - rz * sinY;
    const lz = rx * sinY + rz * cosY;
    const insideXZ =
      Math.abs(lx) <= o.halfW + radius * 0.5 && Math.abs(lz) <= o.halfD + radius * 0.5;
    if (!insideXZ) continue;

    if (
      vel.y <= 0 &&
      pos.y < o.maxY &&
      pos.y + height * 0.5 >= o.maxY &&
      Math.abs(lx) <= o.halfW &&
      Math.abs(lz) <= o.halfD
    ) {
      pos.y = o.maxY;
      vel.y = 0;
      grounded = true;
    } else if (
      vel.y > 0 &&
      pos.y + height > o.minY &&
      pos.y < o.minY &&
      pos.y + height - o.minY <= height * 0.5
    ) {
      pos.y = o.minY - height;
      vel.y = 0;
      hitCeiling = true;
    }
  }

  // Pass 2: Horizontal sliding collision vs AABBs with step-up clearance
  for (let iter = 0; iter < 2; iter++) {
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (pos.y + height <= b.minY + 0.005 || pos.y >= b.maxY - 0.005) {
        continue;
      }

      const cx = pos.x < b.minX ? b.minX : pos.x > b.maxX ? b.maxX : pos.x;
      const cz = pos.z < b.minZ ? b.minZ : pos.z > b.maxZ ? b.maxZ : pos.z;
      const dx = pos.x - cx;
      const dz = pos.z - cz;
      const distSq = dx * dx + dz * dz;

      if (distSq >= radius * radius) {
        continue;
      }

      // Check step-up clearance for low obstacles/curbs
      const stepDelta = b.maxY - pos.y;
      if (stepDelta > 0 && stepDelta <= STEP_HEIGHT && vel.y <= 1.0) {
        if (hasCeilingClearance(pos.x, pos.z, b.maxY, b.maxY + height, radius, boxes, obbs)) {
          pos.y = b.maxY;
          if (vel.y < 0) vel.y = 0;
          grounded = true;
          continue;
        }
      }

      // Resolve horizontal push-out
      let nx = 0;
      let nz = 0;
      let pen = 0;

      if (distSq > 1e-10) {
        const dist = Math.sqrt(distSq);
        nx = dx / dist;
        nz = dz / dist;
        pen = radius - dist;
      } else {
        // Player center is inside the box footprint; push along shallowest horizontal axis
        const penMinX = pos.x - b.minX;
        const penMaxX = b.maxX - pos.x;
        const penMinZ = pos.z - b.minZ;
        const penMaxZ = b.maxZ - pos.z;
        const minPen = Math.min(penMinX, penMaxX, penMinZ, penMaxZ);

        if (minPen === penMinX) {
          nx = -1;
          pen = penMinX + radius;
        } else if (minPen === penMaxX) {
          nx = 1;
          pen = penMaxX + radius;
        } else if (minPen === penMinZ) {
          nz = -1;
          pen = penMinZ + radius;
        } else {
          nz = 1;
          pen = penMaxZ + radius;
        }
      }

      pos.x += nx * pen;
      pos.z += nz * pen;

      // Remove velocity component pushing into the wall to preserve smooth sliding
      const vn = vel.x * nx + vel.z * nz;
      if (vn < 0) {
        vel.x -= vn * nx;
        vel.z -= vn * nz;
      }
    }

    // Horizontal sliding collision vs yaw-rotated OBBs (exact local-space push-out)
    for (let i = 0; i < obbs.length; i++) {
      const o = obbs[i];
      if (pos.y + height <= o.minY + 0.005 || pos.y >= o.maxY - 0.005) {
        continue;
      }

      const cosY = Math.cos(o.yaw);
      const sinY = Math.sin(o.yaw);
      const rx = pos.x - o.x;
      const rz = pos.z - o.z;
      // World -> OBB local (-yaw)
      const lx = rx * cosY - rz * sinY;
      const lz = rx * sinY + rz * cosY;

      const clx = lx < -o.halfW ? -o.halfW : lx > o.halfW ? o.halfW : lx;
      const clz = lz < -o.halfD ? -o.halfD : lz > o.halfD ? o.halfD : lz;
      const dlx = lx - clx;
      const dlz = lz - clz;
      const distSq = dlx * dlx + dlz * dlz;

      if (distSq >= radius * radius) {
        continue;
      }

      // Check step-up clearance for low angled obstacles/curbs
      const stepDelta = o.maxY - pos.y;
      if (stepDelta > 0 && stepDelta <= STEP_HEIGHT && vel.y <= 1.0) {
        if (hasCeilingClearance(pos.x, pos.z, o.maxY, o.maxY + height, radius, boxes, obbs)) {
          pos.y = o.maxY;
          if (vel.y < 0) vel.y = 0;
          grounded = true;
          continue;
        }
      }

      let lnx = 0;
      let lnz = 0;
      let pen = 0;

      if (distSq > 1e-10) {
        const dist = Math.sqrt(distSq);
        lnx = dlx / dist;
        lnz = dlz / dist;
        pen = radius - dist;
      } else {
        // Player center is embedded inside the OBB footprint; push along shallowest local axis
        const penMinX = lx + o.halfW;
        const penMaxX = o.halfW - lx;
        const penMinZ = lz + o.halfD;
        const penMaxZ = o.halfD - lz;
        const minPen = Math.min(penMinX, penMaxX, penMinZ, penMaxZ);

        if (minPen === penMinX) {
          lnx = -1;
          pen = penMinX + radius;
        } else if (minPen === penMaxX) {
          lnx = 1;
          pen = penMaxX + radius;
        } else if (minPen === penMinZ) {
          lnz = -1;
          pen = penMinZ + radius;
        } else {
          lnz = 1;
          pen = penMaxZ + radius;
        }
      }

      // OBB local -> World (+yaw)
      const nx = lnx * cosY + lnz * sinY;
      const nz = -lnx * sinY + lnz * cosY;

      pos.x += nx * pen;
      pos.z += nz * pen;

      const vn = vel.x * nx + vel.z * nz;
      if (vn < 0) {
        vel.x -= vn * nx;
        vel.z -= vn * nz;
      }
    }

    // Solid ramp side & back wedge push-out planes (prevent walking into/under ramps)
    for (let i = 0; i < ramps.length; i++) {
      const ramp = ramps[i];
      if (pos.y + height <= ramp.lowY + 0.005 || pos.y >= ramp.highY - 0.005) {
        continue;
      }

      const cx = pos.x < ramp.minX ? ramp.minX : pos.x > ramp.maxX ? ramp.maxX : pos.x;
      const cz = pos.z < ramp.minZ ? ramp.minZ : pos.z > ramp.maxZ ? ramp.maxZ : pos.z;
      const dx = pos.x - cx;
      const dz = pos.z - cz;
      const distSq = dx * dx + dz * dz;

      if (distSq >= radius * radius) {
        continue;
      }

      const surfaceY = getRampHeight(ramp, cx, cz);
      if (surfaceY === null) {
        continue;
      }

      // Already at or above the sloped surface (e.g., walking down from mezzanine or landing on top)
      if (pos.y >= surfaceY - 0.02) {
        continue;
      }

      let nx = 0;
      let nz = 0;
      let pen = 0;

      if (distSq > 1e-10) {
        // Allow smooth entry strictly through the low-end face when within step height
        if (isLowEndRampEntry(ramp, pos.x, pos.z) && ramp.lowY - pos.y <= STEP_HEIGHT) {
          continue;
        }
        const dist = Math.sqrt(distSq);
        nx = dx / dist;
        nz = dz / dist;
        pen = radius - dist;
      } else {
        // Center is inside the ramp footprint: allow riding/stepping up near the surface
        if (surfaceY - pos.y <= STEP_HEIGHT) {
          continue;
        }
        // Embedded underneath the ramp wedge: push out along shallowest horizontal face
        const penMinX = pos.x - ramp.minX;
        const penMaxX = ramp.maxX - pos.x;
        const penMinZ = pos.z - ramp.minZ;
        const penMaxZ = ramp.maxZ - pos.z;
        const minPen = Math.min(penMinX, penMaxX, penMinZ, penMaxZ);

        if (minPen === penMinX) {
          nx = -1;
          pen = penMinX + radius;
        } else if (minPen === penMaxX) {
          nx = 1;
          pen = penMaxX + radius;
        } else if (minPen === penMinZ) {
          nz = -1;
          pen = penMinZ + radius;
        } else {
          nz = 1;
          pen = penMaxZ + radius;
        }
      }

      pos.x += nx * pen;
      pos.z += nz * pen;

      const vn = vel.x * nx + vel.z * nz;
      if (vn < 0) {
        vel.x -= vn * nx;
        vel.z -= vn * nz;
      }
    }
  }

  // Pass 3: Floor and ceiling clamping vs boxes
  const footRadius = radius * 0.88;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!circleIntersectsBoxXZ(pos.x, pos.z, footRadius, b)) {
      continue;
    }

    // Floor support (including slight downward stick tolerance so walking stays grounded)
    if (vel.y <= 0 && pos.y >= b.maxY - STEP_HEIGHT - 0.12 && pos.y <= b.maxY + 0.05) {
      if (pos.y < b.maxY) {
        pos.y = b.maxY;
      }
      vel.y = 0;
      grounded = true;
    }

    // Ceiling clamp
    if (
      vel.y >= 0 &&
      pos.y + height > b.minY &&
      pos.y < b.minY &&
      pos.y + height - b.minY <= height * 0.45
    ) {
      pos.y = b.minY - height;
      vel.y = 0;
      hitCeiling = true;
    }
  }

  // Pass 3b: Floor and ceiling clamping vs yaw-rotated OBBs
  for (let i = 0; i < obbs.length; i++) {
    const o = obbs[i];
    if (!circleIntersectsOBBXZ(pos.x, pos.z, footRadius, o)) {
      continue;
    }

    if (vel.y <= 0 && pos.y >= o.maxY - STEP_HEIGHT - 0.12 && pos.y <= o.maxY + 0.05) {
      if (pos.y < o.maxY) {
        pos.y = o.maxY;
      }
      vel.y = 0;
      grounded = true;
    }

    if (
      vel.y >= 0 &&
      pos.y + height > o.minY &&
      pos.y < o.minY &&
      pos.y + height - o.minY <= height * 0.45
    ) {
      pos.y = o.minY - height;
      vel.y = 0;
      hitCeiling = true;
    }
  }

  // Pass 4: Smooth ramp elevation & slope sticking/sliding detection
  let bestRampY = -Infinity;
  let bestRamp: ColliderRamp | null = null;

  for (let i = 0; i < ramps.length; i++) {
    const ramp = ramps[i];
    const rampY = getRampHeight(ramp, pos.x, pos.z);
    if (rampY === null) continue;

    // Only interact with the ramp when near its surface (walking up/down or landing on it)
    const delta = rampY - pos.y;
    const nearLowEnd = rampY - ramp.lowY <= STEP_HEIGHT + 0.25;
    const maxStepDelta = nearLowEnd ? STEP_HEIGHT + 0.2 : STEP_HEIGHT;
    const canStepUp = delta >= -0.18 && delta <= maxStepDelta && vel.y <= 1.0;
    const landingDown =
      vel.y < -0.1 && pos.y < rampY && pos.y >= ramp.lowY - 0.2 && delta <= height * 0.55;

    if ((canStepUp || landingDown) && rampY > bestRampY) {
      if (hasCeilingClearance(pos.x, pos.z, rampY, rampY + height, radius, boxes, obbs, ramp.highY)) {
        bestRampY = rampY;
        bestRamp = ramp;
      }
    }
  }

  if (bestRamp !== null) {
    if (pos.y < bestRampY || (vel.y <= 0 && pos.y - bestRampY <= 0.18)) {
      pos.y = bestRampY;
      vel.y = 0;
      grounded = true;
      onRampSlope = getRampNormal(bestRamp, slopeOut);
    }
  }

  if (out) {
    out.grounded = grounded;
    out.hitCeiling = hitCeiling;
    out.onRampSlope = onRampSlope;
    return out;
  }
  return { grounded, hitCeiling, onRampSlope };
}

/**
 * Checks whether the player cylinder overlaps any jump pad and returns the triggered pad.
 */
export function checkJumpPads(
  pos: Vec3Like,
  radius: number,
  jumpPads: readonly JumpPad[],
): JumpPad | null {
  for (let i = 0; i < jumpPads.length; i++) {
    const pad = jumpPads[i];
    if (pos.y < pad.y - 0.35 || pos.y > pad.y + 0.95) {
      continue;
    }
    const dx = pos.x - pad.x;
    const dz = pos.z - pad.z;
    const r = pad.radius + radius * 0.5;
    if (dx * dx + dz * dz <= r * r) {
      return pad;
    }
  }
  return null;
}

/**
 * Zero-allocation analytical ray-AABB and ray-ramp intersection.
 * Returns exact hit point, unit outward normal, and hit distance.
 * Rays originating inside solid AABBs or ramp wedges immediately return distance: 0.
 * Optionally writes the result into `out` to avoid allocations in hot loops.
 */
export function raycastWorld(
  origin: Vec3Like,
  dir: Vec3Like,
  maxDist: number,
  boxes: readonly ColliderBox[],
  ramps: readonly ColliderRamp[],
  out?: HitResult,
  obbs: readonly ColliderOBB[] = EMPTY_OBBS,
): HitResult {
  const ox = origin.x;
  const oy = origin.y;
  const oz = origin.z;

  const rawLen = Math.sqrt(dir.x * dir.x + dir.y * dir.y + dir.z * dir.z);
  if (rawLen <= EPS || maxDist <= 0) {
    if (out) {
      out.hit = false;
      out.point.x = ox;
      out.point.y = oy;
      out.point.z = oz;
      out.normal.x = 0;
      out.normal.y = 1;
      out.normal.z = 0;
      out.distance = maxDist;
      out.enemyId = undefined;
      out.hitZone = undefined;
      return out;
    }
    return {
      hit: false,
      point: { x: ox, y: oy, z: oz },
      normal: { x: 0, y: 1, z: 0 },
      distance: maxDist,
    };
  }

  const dx = dir.x / rawLen;
  const dy = dir.y / rawLen;
  const dz = dir.z / rawLen;

  const writeInsideHit = (): HitResult => {
    const inx = dx === 0 ? 0 : -dx;
    const iny = dy === 0 ? 0 : -dy;
    const inz = dz === 0 ? 0 : -dz;
    if (out) {
      out.hit = true;
      out.point.x = ox;
      out.point.y = oy;
      out.point.z = oz;
      out.normal.x = inx;
      out.normal.y = iny;
      out.normal.z = inz;
      out.distance = 0;
      out.enemyId = undefined;
      out.hitZone = undefined;
      return out;
    }
    return {
      hit: true,
      point: { x: ox, y: oy, z: oz },
      normal: { x: inx, y: iny, z: inz },
      distance: 0,
    };
  };

  const invX = Math.abs(dx) > EPS ? 1 / dx : Infinity;
  const invY = Math.abs(dy) > EPS ? 1 / dy : Infinity;
  const invZ = Math.abs(dz) > EPS ? 1 / dz : Infinity;

  let bestDist = maxDist;
  let hit = false;
  let hnx = 0;
  let hny = 1;
  let hnz = 0;

  // Ray vs AABBs (slab method)
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    let tMin = 0;
    let tMax = bestDist;
    let nx = 0;
    let ny = 0;
    let nz = 0;

    // X slab
    if (Math.abs(dx) <= EPS) {
      if (ox < b.minX || ox > b.maxX) continue;
    } else {
      let t1 = (b.minX - ox) * invX;
      let t2 = (b.maxX - ox) * invX;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        s = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        nx = s;
        ny = 0;
        nz = 0;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) continue;
    }

    // Y slab
    if (Math.abs(dy) <= EPS) {
      if (oy < b.minY || oy > b.maxY) continue;
    } else {
      let t1 = (b.minY - oy) * invY;
      let t2 = (b.maxY - oy) * invY;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        s = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        nx = 0;
        ny = s;
        nz = 0;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) continue;
    }

    // Z slab
    if (Math.abs(dz) <= EPS) {
      if (oz < b.minZ || oz > b.maxZ) continue;
    } else {
      let t1 = (b.minZ - oz) * invZ;
      let t2 = (b.maxZ - oz) * invZ;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        s = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        nx = 0;
        ny = 0;
        nz = s;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) continue;
    }

    if (tMin === 0 && tMax > EPS) {
      const eps = Math.min(1e-4, tMax * 0.5);
      const px = ox + dx * eps;
      const py = oy + dy * eps;
      const pz = oz + dz * eps;
      if (
        px > b.minX &&
        px < b.maxX &&
        py > b.minY &&
        py < b.maxY &&
        pz > b.minZ &&
        pz < b.maxZ
      ) {
        return writeInsideHit();
      }
    }

    if (tMin > 0 && tMin < bestDist && (nx !== 0 || ny !== 0 || nz !== 0)) {
      bestDist = tMin;
      hit = true;
      hnx = nx;
      hny = ny;
      hnz = nz;
    }
  }

  // Ray vs yaw-rotated OBBs (transform ray into local -yaw space, run exact slab test)
  for (let i = 0; i < obbs.length; i++) {
    const o = obbs[i];
    const cosY = Math.cos(o.yaw);
    const sinY = Math.sin(o.yaw);
    const rx = ox - o.x;
    const rz = oz - o.z;
    const lox = rx * cosY - rz * sinY;
    const loz = rx * sinY + rz * cosY;
    const ldx = dx * cosY - dz * sinY;
    const ldz = dx * sinY + dz * cosY;

    let tMin = 0;
    let tMax = bestDist;
    let lnx = 0;
    let lny = 0;
    let lnz = 0;

    // Local X slab [-halfW, halfW]
    if (Math.abs(ldx) <= EPS) {
      if (lox < -o.halfW || lox > o.halfW) continue;
    } else {
      const linvX = 1 / ldx;
      let t1 = (-o.halfW - lox) * linvX;
      let t2 = (o.halfW - lox) * linvX;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        s = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        lnx = s;
        lny = 0;
        lnz = 0;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) continue;
    }

    // Y slab [minY, maxY]
    if (Math.abs(dy) <= EPS) {
      if (oy < o.minY || oy > o.maxY) continue;
    } else {
      let t1 = (o.minY - oy) * invY;
      let t2 = (o.maxY - oy) * invY;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        s = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        lnx = 0;
        lny = s;
        lnz = 0;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) continue;
    }

    // Local Z slab [-halfD, halfD]
    if (Math.abs(ldz) <= EPS) {
      if (loz < -o.halfD || loz > o.halfD) continue;
    } else {
      const linvZ = 1 / ldz;
      let t1 = (-o.halfD - loz) * linvZ;
      let t2 = (o.halfD - loz) * linvZ;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        s = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        lnx = 0;
        lny = 0;
        lnz = s;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) continue;
    }

    if (tMin === 0 && tMax > EPS) {
      const eps = Math.min(1e-4, tMax * 0.5);
      const px = lox + ldx * eps;
      const py = oy + dy * eps;
      const pz = loz + ldz * eps;
      if (
        px > -o.halfW &&
        px < o.halfW &&
        py > o.minY &&
        py < o.maxY &&
        pz > -o.halfD &&
        pz < o.halfD
      ) {
        return writeInsideHit();
      }
    }

    if (tMin > 0 && tMin < bestDist && (lnx !== 0 || lny !== 0 || lnz !== 0)) {
      bestDist = tMin;
      hit = true;
      // Local -> World (+yaw)
      hnx = lnx * cosY + lnz * sinY;
      hny = lny;
      hnz = -lnx * sinY + lnz * cosY;
    }
  }

  // Ray vs Ramps (analytical wedge: sloped top plane + back wall + two triangular sides + bottom)
  for (let i = 0; i < ramps.length; i++) {
    const r = ramps[i];

    // Quick bounding-box reject
    const bMinY = Math.min(r.lowY, r.highY);
    const bMaxY = Math.max(r.lowY, r.highY);
    let btMin = 0;
    let btMax = bestDist;

    if (Math.abs(dx) <= EPS) {
      if (ox < r.minX || ox > r.maxX) continue;
    } else {
      let t1 = (r.minX - ox) * invX;
      let t2 = (r.maxX - ox) * invX;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > btMin) btMin = t1;
      if (t2 < btMax) btMax = t2;
      if (btMin > btMax) continue;
    }
    if (Math.abs(dy) <= EPS) {
      if (oy < bMinY || oy > bMaxY) continue;
    } else {
      let t1 = (bMinY - oy) * invY;
      let t2 = (bMaxY - oy) * invY;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > btMin) btMin = t1;
      if (t2 < btMax) btMax = t2;
      if (btMin > btMax) continue;
    }
    if (Math.abs(dz) <= EPS) {
      if (oz < r.minZ || oz > r.maxZ) continue;
    } else {
      let t1 = (r.minZ - oz) * invZ;
      let t2 = (r.maxZ - oz) * invZ;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > btMin) btMin = t1;
      if (t2 < btMax) btMax = t2;
      if (btMin > btMax) continue;
    }

    // Immediate distance-0 hit if ray originates inside (or points strictly into) the ramp wedge
    if (ox > r.minX + EPS && ox < r.maxX - EPS && oz > r.minZ + EPS && oz < r.maxZ - EPS) {
      const rH0 = getRampHeight(r, ox, oz);
      if (rH0 !== null && oy > r.lowY + EPS && oy < rH0 - EPS) {
        return writeInsideHit();
      }
    }
    if (btMin === 0 && btMax > EPS) {
      const eps = Math.min(1e-4, btMax * 0.5);
      const px = ox + dx * eps;
      const py = oy + dy * eps;
      const pz = oz + dz * eps;
      if (px > r.minX && px < r.maxX && pz > r.minZ && pz < r.maxZ) {
        const rHp = getRampHeight(r, px, pz);
        if (rHp !== null && py > r.lowY && py < rHp) {
          return writeInsideHit();
        }
      }
    }

    const rise = r.highY - r.lowY;
    let snx = 0;
    let sny = 1;
    let snz = 0;
    let p0x = r.minX;
    let p0y = r.lowY;
    let p0z = r.minZ;

    switch (r.direction) {
      case '+x':
        snx = -rise / Math.max(EPS, r.maxX - r.minX);
        p0x = r.minX;
        p0y = r.lowY;
        break;
      case '-x':
        snx = rise / Math.max(EPS, r.maxX - r.minX);
        p0x = r.maxX;
        p0y = r.lowY;
        break;
      case '+z':
        snz = -rise / Math.max(EPS, r.maxZ - r.minZ);
        p0z = r.minZ;
        p0y = r.lowY;
        break;
      case '-z':
        snz = rise / Math.max(EPS, r.maxZ - r.minZ);
        p0z = r.maxZ;
        p0y = r.lowY;
        break;
    }

    const sLen = Math.sqrt(snx * snx + sny * sny + snz * snz);
    snx /= sLen;
    sny /= sLen;
    snz /= sLen;

    // 1. Sloped top plane
    const denom = dx * snx + dy * sny + dz * snz;
    if (Math.abs(denom) > EPS) {
      const t = ((p0x - ox) * snx + (p0y - oy) * sny + (p0z - oz) * snz) / denom;
      if (t > 0 && t < bestDist) {
        const hx = ox + dx * t;
        const hz = oz + dz * t;
        if (hx >= r.minX - EPS && hx <= r.maxX + EPS && hz >= r.minZ - EPS && hz <= r.maxZ + EPS) {
          bestDist = t;
          hit = true;
          hnx = denom < 0 ? snx : -snx;
          hny = denom < 0 ? sny : -sny;
          hnz = denom < 0 ? snz : -snz;
        }
      }
    }

    // 2. Vertical back wall at high end
    if (r.direction === '+x' || r.direction === '-x') {
      const wallX = r.direction === '+x' ? r.maxX : r.minX;
      const wallNx = r.direction === '+x' ? 1 : -1;
      if (Math.abs(dx) > EPS) {
        const t = (wallX - ox) * invX;
        if (t > 0 && t < bestDist) {
          const hy = oy + dy * t;
          const hz = oz + dz * t;
          if (hy >= bMinY - EPS && hy <= bMaxY + EPS && hz >= r.minZ - EPS && hz <= r.maxZ + EPS) {
            bestDist = t;
            hit = true;
            hnx = wallNx;
            hny = 0;
            hnz = 0;
          }
        }
      }

      // 3. Side triangular walls at z = minZ and z = maxZ
      if (Math.abs(dz) > EPS) {
        const tMinZ = (r.minZ - oz) * invZ;
        if (tMinZ > 0 && tMinZ < bestDist) {
          const hx = ox + dx * tMinZ;
          const hy = oy + dy * tMinZ;
          const rh = getRampHeight(r, hx, r.minZ);
          if (rh !== null && hy >= r.lowY - EPS && hy <= rh + EPS) {
            bestDist = tMinZ;
            hit = true;
            hnx = 0;
            hny = 0;
            hnz = -1;
          }
        }
        const tMaxZ = (r.maxZ - oz) * invZ;
        if (tMaxZ > 0 && tMaxZ < bestDist) {
          const hx = ox + dx * tMaxZ;
          const hy = oy + dy * tMaxZ;
          const rh = getRampHeight(r, hx, r.maxZ);
          if (rh !== null && hy >= r.lowY - EPS && hy <= rh + EPS) {
            bestDist = tMaxZ;
            hit = true;
            hnx = 0;
            hny = 0;
            hnz = 1;
          }
        }
      }
    } else {
      const wallZ = r.direction === '+z' ? r.maxZ : r.minZ;
      const wallNz = r.direction === '+z' ? 1 : -1;
      if (Math.abs(dz) > EPS) {
        const t = (wallZ - oz) * invZ;
        if (t > 0 && t < bestDist) {
          const hx = ox + dx * t;
          const hy = oy + dy * t;
          if (hy >= bMinY - EPS && hy <= bMaxY + EPS && hx >= r.minX - EPS && hx <= r.maxX + EPS) {
            bestDist = t;
            hit = true;
            hnx = 0;
            hny = 0;
            hnz = wallNz;
          }
        }
      }

      // 3. Side triangular walls at x = minX and x = maxX
      if (Math.abs(dx) > EPS) {
        const tMinX = (r.minX - ox) * invX;
        if (tMinX > 0 && tMinX < bestDist) {
          const hy = oy + dy * tMinX;
          const hz = oz + dz * tMinX;
          const rh = getRampHeight(r, r.minX, hz);
          if (rh !== null && hy >= r.lowY - EPS && hy <= rh + EPS) {
            bestDist = tMinX;
            hit = true;
            hnx = -1;
            hny = 0;
            hnz = 0;
          }
        }
        const tMaxX = (r.maxX - ox) * invX;
        if (tMaxX > 0 && tMaxX < bestDist) {
          const hy = oy + dy * tMaxX;
          const hz = oz + dz * tMaxX;
          const rh = getRampHeight(r, r.maxX, hz);
          if (rh !== null && hy >= r.lowY - EPS && hy <= rh + EPS) {
            bestDist = tMaxX;
            hit = true;
            hnx = 1;
            hny = 0;
            hnz = 0;
          }
        }
      }
    }

    // 4. Bottom face
    if (Math.abs(dy) > EPS) {
      const tBot = (r.lowY - oy) * invY;
      if (tBot > 0 && tBot < bestDist) {
        const hx = ox + dx * tBot;
        const hz = oz + dz * tBot;
        if (hx >= r.minX - EPS && hx <= r.maxX + EPS && hz >= r.minZ - EPS && hz <= r.maxZ + EPS) {
          bestDist = tBot;
          hit = true;
          hnx = 0;
          hny = -1;
          hnz = 0;
        }
      }
    }
  }

  if (out) {
    out.hit = hit;
    out.point.x = ox + dx * bestDist;
    out.point.y = oy + dy * bestDist;
    out.point.z = oz + dz * bestDist;
    out.normal.x = hnx;
    out.normal.y = hny;
    out.normal.z = hnz;
    out.distance = bestDist;
    out.enemyId = undefined;
    out.hitZone = undefined;
    return out;
  }
  return {
    hit,
    point: {
      x: ox + dx * bestDist,
      y: oy + dy * bestDist,
      z: oz + dz * bestDist,
    },
    normal: { x: hnx, y: hny, z: hnz },
    distance: bestDist,
  };
}
