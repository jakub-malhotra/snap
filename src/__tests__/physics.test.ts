import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  PLAYER_RADIUS,
  STEP_HEIGHT,
  checkJumpPads,
  circleIntersectsOBBXZ,
  getRampHeight,
  raycastWorld,
  resolvePlayerMovement,
} from '../engine/Physics';
import type {
  ColliderBox,
  ColliderOBB,
  ColliderRamp,
  IParticleSystem,
  JumpPad,
  MaterialPalette,
} from '../engine/types';
import { EnemyManager } from '../entities/EnemyManager';

describe('Physics', () => {
  const floor: ColliderBox = {
    minX: -50,
    minY: -1,
    minZ: -50,
    maxX: 50,
    maxY: 0,
    maxZ: 50,
    tag: 'concrete',
  };

  describe('resolvePlayerMovement - capsule/cylinder vs AABB sliding', () => {
    it('pushes player out of wall and removes only normal velocity for sliding', () => {
      const wall: ColliderBox = {
        minX: 2,
        minY: 0,
        minZ: -10,
        maxX: 4,
        maxY: 4,
        maxZ: 10,
        tag: 'concrete',
      };
      // Player center at x = 1.8 is inside wall margin (2 - 0.38 = 1.62)
      const pos = { x: 1.8, y: 0, z: 0 };
      const vel = { x: 5, y: 0, z: -6 };

      const res = resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor, wall], []);

      expect(res.grounded).toBe(true);
      expect(pos.x).toBeCloseTo(2 - PLAYER_RADIUS, 4);
      expect(pos.z).toBeCloseTo(0, 4);
      expect(vel.x).toBeCloseTo(0, 4);
      expect(vel.z).toBeCloseTo(-6, 4);
    });

    it('slides diagonally around a corner without snapping', () => {
      const pillar: ColliderBox = {
        minX: 1,
        minY: 0,
        minZ: 1,
        maxX: 3,
        maxY: 3,
        maxZ: 3,
        tag: 'cover',
      };
      const pos = { x: 0.8, y: 0, z: 0.8 };
      const vel = { x: 4, y: 0, z: 4 };

      resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor, pillar], []);

      const dx = pos.x - 1;
      const dz = pos.z - 1;
      expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(PLAYER_RADIUS - 1e-4);
      // Normal velocity projected out (both dx and dz equal so x and z components cancel equally)
      expect(vel.x * dx + vel.z * dz).toBeGreaterThanOrEqual(-1e-4);
    });

    it('pushes out along shallowest axis when center is embedded inside a box', () => {
      const box: ColliderBox = {
        minX: 0,
        minY: 0,
        minZ: 0,
        maxX: 4,
        maxY: 4,
        maxZ: 4,
      };
      const pos = { x: 0.15, y: 0, z: 2.0 };
      const vel = { x: 2, y: 0, z: 3 };

      resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor, box], []);

      expect(pos.x).toBeCloseTo(-PLAYER_RADIUS, 4);
      expect(vel.x).toBeCloseTo(0, 4);
      expect(vel.z).toBeCloseTo(3, 4);
    });
  });

  describe('resolvePlayerMovement - 0.32m step-up clearance', () => {
    it('steps up onto obstacles with height <= STEP_HEIGHT (0.32m)', () => {
      const curb: ColliderBox = {
        minX: 1,
        minY: 0,
        minZ: -5,
        maxX: 3,
        maxY: STEP_HEIGHT,
        maxZ: 5,
      };
      const pos = { x: 0.8, y: 0, z: 0 };
      const vel = { x: 4, y: 0, z: 0 };

      const res = resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor, curb], []);

      expect(res.grounded).toBe(true);
      expect(pos.y).toBeCloseTo(STEP_HEIGHT, 4);
      expect(pos.x).toBeCloseTo(0.8, 4); // not blocked horizontally
      expect(vel.x).toBeCloseTo(4, 4);
    });

    it('blocks horizontal movement onto obstacles taller than STEP_HEIGHT', () => {
      const ledge: ColliderBox = {
        minX: 1,
        minY: 0,
        minZ: -5,
        maxX: 3,
        maxY: STEP_HEIGHT + 0.08,
        maxZ: 5,
      };
      const pos = { x: 0.8, y: 0, z: 0 };
      const vel = { x: 4, y: 0, z: 0 };

      resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor, ledge], []);

      expect(pos.y).toBeCloseTo(0, 4);
      expect(pos.x).toBeCloseTo(1 - PLAYER_RADIUS, 4);
      expect(vel.x).toBeCloseTo(0, 4);
    });

    it('refuses step-up when overhead ceiling blocks headroom', () => {
      const curb: ColliderBox = {
        minX: 1,
        minY: 0,
        minZ: -5,
        maxX: 3,
        maxY: 0.25,
        maxZ: 5,
      };
      const lowBeam: ColliderBox = {
        minX: 0,
        minY: 1.9,
        minZ: -5,
        maxX: 3,
        maxY: 3,
        maxZ: 5,
      };
      const pos = { x: 0.8, y: 0, z: 0 };
      const vel = { x: 4, y: 0, z: 0 };

      resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor, curb, lowBeam], []);

      // Cannot fit height 1.8 between curb top (0.25) and beam bottom (1.9) => clearance 1.65 < 1.8
      expect(pos.y).toBeCloseTo(0, 4);
      expect(pos.x).toBeCloseTo(1 - PLAYER_RADIUS, 4);
    });
  });

  describe('getRampHeight - linear interpolation for all 4 directions', () => {
    const base = { minX: 0, maxX: 4, minZ: 10, maxZ: 18, lowY: 1, highY: 5 };

    it('interpolates +x ramps linearly and returns null outside footprint', () => {
      const ramp: ColliderRamp = { ...base, direction: '+x' };
      expect(getRampHeight(ramp, 0, 14)).toBeCloseTo(1, 6);
      expect(getRampHeight(ramp, 1, 14)).toBeCloseTo(2, 6);
      expect(getRampHeight(ramp, 2, 14)).toBeCloseTo(3, 6);
      expect(getRampHeight(ramp, 4, 14)).toBeCloseTo(5, 6);
      expect(getRampHeight(ramp, -0.01, 14)).toBeNull();
      expect(getRampHeight(ramp, 4.01, 14)).toBeNull();
      expect(getRampHeight(ramp, 2, 9.99)).toBeNull();
      expect(getRampHeight(ramp, 2, 18.01)).toBeNull();
    });

    it('interpolates -x ramps linearly', () => {
      const ramp: ColliderRamp = { ...base, direction: '-x' };
      expect(getRampHeight(ramp, 4, 14)).toBeCloseTo(1, 6);
      expect(getRampHeight(ramp, 3, 14)).toBeCloseTo(2, 6);
      expect(getRampHeight(ramp, 2, 14)).toBeCloseTo(3, 6);
      expect(getRampHeight(ramp, 0, 14)).toBeCloseTo(5, 6);
    });

    it('interpolates +z ramps linearly', () => {
      const ramp: ColliderRamp = { ...base, direction: '+z' };
      expect(getRampHeight(ramp, 2, 10)).toBeCloseTo(1, 6);
      expect(getRampHeight(ramp, 2, 12)).toBeCloseTo(2, 6);
      expect(getRampHeight(ramp, 2, 14)).toBeCloseTo(3, 6);
      expect(getRampHeight(ramp, 2, 18)).toBeCloseTo(5, 6);
    });

    it('interpolates -z ramps linearly', () => {
      const ramp: ColliderRamp = { ...base, direction: '-z' };
      expect(getRampHeight(ramp, 2, 18)).toBeCloseTo(1, 6);
      expect(getRampHeight(ramp, 2, 16)).toBeCloseTo(2, 6);
      expect(getRampHeight(ramp, 2, 14)).toBeCloseTo(3, 6);
      expect(getRampHeight(ramp, 2, 10)).toBeCloseTo(5, 6);
    });

    it('grounds player on ramp and reports uphill-facing unit normal', () => {
      const ramp: ColliderRamp = {
        minX: 0,
        maxX: 4,
        minZ: -2,
        maxZ: 2,
        lowY: 0,
        highY: 4,
        direction: '+x',
      };
      const pos = { x: 2, y: 1.9, z: 0 };
      const vel = { x: 3, y: 0, z: 0 };
      const res = resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor], [ramp]);

      expect(res.grounded).toBe(true);
      expect(pos.y).toBeCloseTo(2, 4);
      expect(res.onRampSlope).not.toBeNull();
      expect(res.onRampSlope!.x).toBeCloseTo(-Math.SQRT1_2, 4);
      expect(res.onRampSlope!.y).toBeCloseTo(Math.SQRT1_2, 4);
      expect(res.onRampSlope!.z).toBeCloseTo(0, 4);
    });
  });

  describe('checkJumpPads', () => {
    const pads: JumpPad[] = [
      {
        x: 5,
        y: 0,
        z: -3,
        radius: 1.2,
        launchVelocity: { x: 0, y: 14, z: -4 },
      },
    ];

    it('triggers when player cylinder overlaps pad horizontally and vertically', () => {
      const hit = checkJumpPads({ x: 5.5, y: 0.1, z: -3.2 }, PLAYER_RADIUS, pads);
      expect(hit).toBe(pads[0]);

      // Outer edge within pad.radius + radius * 0.5
      const edgeHit = checkJumpPads({ x: 5 + 1.2 + PLAYER_RADIUS * 0.45, y: 0, z: -3 }, PLAYER_RADIUS, pads);
      expect(edgeHit).toBe(pads[0]);
    });

    it('returns null when player is outside horizontal radius or vertical band', () => {
      expect(checkJumpPads({ x: 5 + 1.2 + PLAYER_RADIUS * 0.6, y: 0, z: -3 }, PLAYER_RADIUS, pads)).toBeNull();
      expect(checkJumpPads({ x: 5, y: 1.2, z: -3 }, PLAYER_RADIUS, pads)).toBeNull();
      expect(checkJumpPads({ x: 5, y: -0.5, z: -3 }, PLAYER_RADIUS, pads)).toBeNull();
    });
  });

  describe('raycastWorld - analytical wall hits and occlusion', () => {
    it('hits nearest AABB wall with exact point, distance, and outward normal', () => {
      const nearWall: ColliderBox = { minX: -2, minY: 0, minZ: -6, maxX: 2, maxY: 4, maxZ: -5 };
      const farWall: ColliderBox = { minX: -5, minY: 0, minZ: -12, maxX: 5, maxY: 4, maxZ: -11 };

      const hit = raycastWorld({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, 100, [farWall, nearWall], []);

      expect(hit.hit).toBe(true);
      expect(hit.distance).toBeCloseTo(5, 5);
      expect(hit.point.x).toBeCloseTo(0, 5);
      expect(hit.point.y).toBeCloseTo(1.6, 5);
      expect(hit.point.z).toBeCloseTo(-5, 5);
      expect(hit.normal).toEqual({ x: 0, y: 0, z: 1 });
    });

    it('misses when ray is beyond maxDist or parallel outside slab', () => {
      const wall: ColliderBox = { minX: -2, minY: 0, minZ: -20, maxX: 2, maxY: 4, maxZ: -19 };
      const shortRay = raycastWorld({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, 10, [wall], []);
      expect(shortRay.hit).toBe(false);
      expect(shortRay.distance).toBe(10);

      const missRay = raycastWorld({ x: 5, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, 100, [wall], []);
      expect(missRay.hit).toBe(false);
    });

    it('hits sloped top face and back wall of ramp accurately', () => {
      const ramp: ColliderRamp = {
        minX: 0,
        maxX: 4,
        minZ: -2,
        maxZ: 2,
        lowY: 0,
        highY: 4,
        direction: '+x',
      };

      // Vertical ray straight down onto ramp midpoint (x = 2 -> y = 2)
      const topHit = raycastWorld({ x: 2, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }, 50, [], [ramp]);
      expect(topHit.hit).toBe(true);
      expect(topHit.distance).toBeCloseTo(8, 5);
      expect(topHit.point.y).toBeCloseTo(2, 5);
      expect(topHit.normal.x).toBeCloseTo(-Math.SQRT1_2, 4);
      expect(topHit.normal.y).toBeCloseTo(Math.SQRT1_2, 4);

      // Horizontal ray hitting vertical back wall at x = 4 from +x side
      const backHit = raycastWorld({ x: 10, y: 2, z: 0 }, { x: -1, y: 0, z: 0 }, 50, [], [ramp]);
      expect(backHit.hit).toBe(true);
      expect(backHit.distance).toBeCloseTo(6, 5);
      expect(backHit.point.x).toBeCloseTo(4, 5);
      expect(backHit.normal).toEqual({ x: 1, y: 0, z: 0 });
    });

    it('occludes farther box behind a closer ramp', () => {
      const ramp: ColliderRamp = {
        minX: -2,
        maxX: 2,
        minZ: -8,
        maxZ: -4,
        lowY: 0,
        highY: 4,
        direction: '-z',
      };
      const occludedBox: ColliderBox = {
        minX: -3,
        minY: 0,
        minZ: -15,
        maxX: 3,
        maxY: 5,
        maxZ: -14,
      };

      // Shooting from z = 0 toward -z at y = 2 hits the sloped face of the -z ramp
      // Ramp rises from y=0 at z=-4 to y=4 at z=-8 -> y=2 at z=-6 (distance 6 < 14)
      const hit = raycastWorld({ x: 0, y: 2, z: 0 }, { x: 0, y: 0, z: -1 }, 50, [occludedBox], [ramp]);
      expect(hit.hit).toBe(true);
      expect(hit.distance).toBeCloseTo(6, 4);
      expect(hit.point.z).toBeCloseTo(-6, 4);
    });

    it('returns immediate distance-0 hit for rays originating inside an AABB or ramp wedge', () => {
      const box: ColliderBox = { minX: -2, minY: 0, minZ: -2, maxX: 2, maxY: 4, maxZ: 2 };
      const insideBoxHit = raycastWorld({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: -1 }, 50, [box], []);
      expect(insideBoxHit.hit).toBe(true);
      expect(insideBoxHit.distance).toBe(0);
      expect(insideBoxHit.point).toEqual({ x: 0, y: 1.5, z: 0 });
      expect(insideBoxHit.normal).toEqual({ x: 0, y: 0, z: 1 });

      const ramp: ColliderRamp = {
        minX: 0,
        maxX: 4,
        minZ: -2,
        maxZ: 2,
        lowY: 0,
        highY: 4,
        direction: '+x',
      };
      // At x = 3, ramp surface y = 3, so y = 1.0 is strictly inside the wedge
      const insideRampHit = raycastWorld({ x: 3, y: 1.0, z: 0 }, { x: 1, y: 0, z: 0 }, 50, [], [ramp]);
      expect(insideRampHit.hit).toBe(true);
      expect(insideRampHit.distance).toBe(0);
      expect(insideRampHit.point).toEqual({ x: 3, y: 1.0, z: 0 });

      // Outward/tangent ray along floor surface (y = 0) must NOT falsely return a distance-0 hit
      const tangentHit = raycastWorld({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, 50, [floor], []);
      expect(tangentHit.hit).toBe(false);

      // Ray leaving face outward from box boundary must NOT falsely return a distance-0 hit
      const outwardHit = raycastWorld({ x: 2, y: 1.5, z: 0 }, { x: 1, y: 0, z: 0 }, 50, [box], []);
      expect(outwardHit.hit).toBe(false);
    });
  });

  describe('resolvePlayerMovement - ramp side/back collision and ceiling-guarded snap-up', () => {
    const dirs: Array<ColliderRamp['direction']> = ['+x', '-x', '+z', '-z'];

    it('blocks walking into ramp sides and vertical back walls for all 4 directions', () => {
      for (const direction of dirs) {
        const ramp: ColliderRamp = {
          minX: 0,
          maxX: 8,
          minZ: 0,
          maxZ: 4,
          lowY: 0,
          highY: 4,
          direction,
        };

        if (direction === '+x' || direction === '-x') {
          // Side wall at minZ = 0 (midpoint x = 4 has height 2.0 > 0)
          const sidePos = { x: 4, y: 0, z: -0.2 };
          const sideVel = { x: 0, y: 0, z: 4 };
          resolvePlayerMovement(sidePos, sideVel, PLAYER_RADIUS, 1.8, [floor], [ramp]);
          expect(sidePos.z).toBeCloseTo(-PLAYER_RADIUS, 4);
          expect(sideVel.z).toBeCloseTo(0, 4);

          // Back vertical wall at high end
          const backX = direction === '+x' ? 8.2 : -0.2;
          const backVx = direction === '+x' ? -4 : 4;
          const backPos = { x: backX, y: 0, z: 2 };
          const backVel = { x: backVx, y: 0, z: 0 };
          resolvePlayerMovement(backPos, backVel, PLAYER_RADIUS, 1.8, [floor], [ramp]);
          const expectedX = direction === '+x' ? 8 + PLAYER_RADIUS : -PLAYER_RADIUS;
          expect(backPos.x).toBeCloseTo(expectedX, 4);
          expect(backVel.x).toBeCloseTo(0, 4);
        } else {
          // Side wall at minX = 0 (midpoint z = 2 has height 2.0 > 0)
          const sidePos = { x: -0.2, y: 0, z: 2 };
          const sideVel = { x: 4, y: 0, z: 0 };
          resolvePlayerMovement(sidePos, sideVel, PLAYER_RADIUS, 1.8, [floor], [ramp]);
          expect(sidePos.x).toBeCloseTo(-PLAYER_RADIUS, 4);
          expect(sideVel.x).toBeCloseTo(0, 4);

          // Back vertical wall at high end
          const backZ = direction === '+z' ? 4.2 : -0.2;
          const backVz = direction === '+z' ? -4 : 4;
          const backPos = { x: 4, y: 0, z: backZ };
          const backVel = { x: 0, y: 0, z: backVz };
          resolvePlayerMovement(backPos, backVel, PLAYER_RADIUS, 1.8, [floor], [ramp]);
          const expectedZ = direction === '+z' ? 4 + PLAYER_RADIUS : -PLAYER_RADIUS;
          expect(backPos.z).toBeCloseTo(expectedZ, 4);
          expect(backVel.z).toBeCloseTo(0, 4);
        }
      }
    });

    it('allows smooth walk up a Gauntlet ramp onto the flush 4.0m mezzanine deck and back down', () => {
      const ramp: ColliderRamp = {
        minX: -16.0,
        maxX: -5.0,
        minZ: -19.5,
        maxZ: -16.0,
        lowY: 0,
        highY: 4.0,
        direction: '-x',
      };
      const mezzDeck: ColliderBox = {
        minX: -24,
        minY: 3.58,
        minZ: -24,
        maxX: -16,
        maxY: 4.0,
        maxZ: -16,
      };
      const boxes = [floor, mezzDeck];

      // Walk from x = -4.2 (ground) up to x = -18.0 (mezzanine deck)
      const pos = { x: -4.2, y: 0, z: -17.75 };
      const vel = { x: -7.5, y: 0, z: 0 };
      const dt = 1 / 120;
      for (let i = 0; i < 240; i++) {
        vel.y -= 21.5 * dt;
        pos.x += vel.x * dt;
        pos.y += vel.y * dt;
        pos.z += vel.z * dt;
        resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, boxes, [ramp]);
        if (pos.x <= -18.0) break;
      }

      expect(pos.x).toBeLessThanOrEqual(-18.0);
      expect(pos.y).toBeCloseTo(4.0, 2);

      // Walk back down from mezzanine onto ground
      vel.x = 7.5;
      vel.z = 0;
      for (let i = 0; i < 260; i++) {
        vel.y -= 21.5 * dt;
        pos.x += vel.x * dt;
        pos.y += vel.y * dt;
        pos.z += vel.z * dt;
        resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, boxes, [ramp]);
        if (pos.x >= -4.2) break;
      }

      expect(pos.x).toBeGreaterThanOrEqual(-4.2);
      expect(pos.y).toBeCloseTo(0.0, 2);
    });

    it('blocks unsafe ramp snap-up and landingDown when overhead ceiling blocks headroom', () => {
      const ramp: ColliderRamp = {
        minX: 0,
        maxX: 6,
        minZ: -2,
        maxZ: 2,
        lowY: 0,
        highY: 3,
        direction: '+x',
      };
      // Low overhead ceiling at y = 1.9 leaves only 1.4m headroom above rampY = 0.5
      const ceiling: ColliderBox = {
        minX: -1,
        minY: 1.9,
        minZ: -3,
        maxX: 6,
        maxY: 2.5,
        maxZ: 3,
      };
      const pos = { x: 1.0, y: 0.2, z: 0 };
      const vel = { x: 0, y: -2.0, z: 0 };

      resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor, ceiling], [ramp]);

      // Should NOT snap up onto rampY = 0.5 because 0.5 + 1.8 = 2.3 > ceiling.minY (1.9)
      expect(pos.y).toBeLessThan(0.45);
    });
  });

  describe('resolvePlayerMovement - capsule/cylinder vs ColliderOBB', () => {
    const yaw30 = Math.PI / 6;
    const cos30 = Math.cos(yaw30);
    const sin30 = Math.sin(yaw30);
    const toWorld = (lx: number, lz: number) => ({
      x: lx * cos30 + lz * sin30,
      z: -lx * sin30 + lz * cos30,
    });
    const toLocal = (wx: number, wz: number) => ({
      x: wx * cos30 - wz * sin30,
      z: wx * sin30 + wz * cos30,
    });

    it('pushes player out along exact rotated normal and preserves tangential velocity', () => {
      const obb: ColliderOBB = {
        x: 0,
        z: 0,
        minY: 0,
        maxY: 3.0,
        halfW: 3.0,
        halfD: 0.4,
        yaw: yaw30,
        tag: 'concrete',
      };
      // Place player slightly inside the +Z local face (dist 0.2 -> penetrates by radius - 0.2 = 0.18)
      const startW = toWorld(0.4, obb.halfD + 0.2);
      const pos = { x: startW.x, y: 0, z: startW.z };
      const velW = toWorld(6.0, -5.0);
      const vel = { x: velW.x, y: 0, z: velW.z };

      const res = resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor], [], undefined, undefined, [obb]);

      expect(res.grounded).toBe(true);
      const endL = toLocal(pos.x, pos.z);
      expect(endL.x).toBeCloseTo(0.4, 4);
      expect(endL.z).toBeCloseTo(obb.halfD + PLAYER_RADIUS, 4);

      const endVelL = toLocal(vel.x, vel.z);
      expect(endVelL.x).toBeCloseTo(6.0, 4);
      expect(endVelL.z).toBeCloseTo(0, 4);
    });

    it('leaves zero invisible AABB deadzone at the rotated OBB world-AABB corner', () => {
      const obb: ColliderOBB = {
        x: 0,
        z: 0,
        minY: 0,
        maxY: 3.0,
        halfW: 3.0,
        halfD: 0.4,
        yaw: yaw30,
      };
      // World-AABB corner is well inside (halfW*cos+halfD*sin, halfW*sin+halfD*cos) = (2.80, 1.85)
      // At (2.4, 1.5), local coords are (1.33, 2.50) which is > 2m away from the wall
      const pos = { x: 2.4, y: 0, z: 1.5 };
      const vel = { x: 3, y: 0, z: -2 };
      expect(circleIntersectsOBBXZ(pos.x, pos.z, PLAYER_RADIUS, obb)).toBe(false);

      resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor], [], undefined, undefined, [obb]);

      expect(pos.x).toBeCloseTo(2.4, 5);
      expect(pos.z).toBeCloseTo(1.5, 5);
      expect(vel.x).toBeCloseTo(3, 5);
      expect(vel.z).toBeCloseTo(-2, 5);
    });

    it('pushes out along shallowest local axis when player center is embedded inside an OBB', () => {
      const obb: ColliderOBB = {
        x: 2,
        z: -4,
        minY: 0,
        maxY: 3.0,
        halfW: 2.0,
        halfD: 0.6,
        yaw: yaw30,
      };
      const offsetW = toWorld(0.1, -0.35);
      const pos = { x: obb.x + offsetW.x, y: 0, z: obb.z + offsetW.z };
      const vel = { x: 0, y: 0, z: 0 };

      resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, [floor], [], undefined, undefined, [obb]);

      const endL = toLocal(pos.x - obb.x, pos.z - obb.z);
      expect(endL.x).toBeCloseTo(0.1, 4);
      expect(endL.z).toBeCloseTo(-obb.halfD - PLAYER_RADIUS, 4);
    });

    it('handles STEP_HEIGHT step-up, tall blocking, and overhead headroom rejection on rotated OBBs', () => {
      const curb: ColliderOBB = {
        x: 0,
        z: 0,
        minY: 0,
        maxY: STEP_HEIGHT,
        halfW: 2.0,
        halfD: 0.6,
        yaw: yaw30,
      };
      const pStart = toWorld(0, curb.halfD + 0.2);
      const stepPos = { x: pStart.x, y: 0, z: pStart.z };
      const stepVel = { x: 0, y: 0, z: 0 };
      const stepRes = resolvePlayerMovement(stepPos, stepVel, PLAYER_RADIUS, 1.8, [floor], [], undefined, undefined, [curb]);
      expect(stepRes.grounded).toBe(true);
      expect(stepPos.y).toBeCloseTo(STEP_HEIGHT, 4);

      const tall: ColliderOBB = { ...curb, maxY: STEP_HEIGHT + 0.1 };
      const blockPos = { x: pStart.x, y: 0, z: pStart.z };
      const blockVel = { x: 0, y: 0, z: 0 };
      resolvePlayerMovement(blockPos, blockVel, PLAYER_RADIUS, 1.8, [floor], [], undefined, undefined, [tall]);
      expect(blockPos.y).toBeCloseTo(0, 4);
      expect(toLocal(blockPos.x, blockPos.z).z).toBeCloseTo(tall.halfD + PLAYER_RADIUS, 4);

      const lowBeam: ColliderOBB = {
        x: 0,
        z: 0,
        minY: 1.9,
        maxY: 3.0,
        halfW: 2.0,
        halfD: 1.5,
        yaw: yaw30,
      };
      const roofPos = { x: pStart.x, y: 0, z: pStart.z };
      const roofVel = { x: 0, y: 0, z: 0 };
      resolvePlayerMovement(roofPos, roofVel, PLAYER_RADIUS, 1.8, [floor], [], undefined, undefined, [curb, lowBeam]);
      expect(roofPos.y).toBeCloseTo(0, 4);
      expect(toLocal(roofPos.x, roofPos.z).z).toBeCloseTo(curb.halfD + PLAYER_RADIUS, 4);
    });
  });

  describe('raycastWorld - analytical ColliderOBB intersection and occlusion', () => {
    const yaw45 = Math.PI / 4;
    const cos45 = Math.cos(yaw45);
    const sin45 = Math.sin(yaw45);
    const obb45: ColliderOBB = {
      x: 0,
      z: -6,
      minY: 0,
      maxY: 3.0,
      halfW: 3.0,
      halfD: 0.5,
      yaw: yaw45,
    };

    it('hits rotated 30° and 45° OBB faces with exact distance, point, and rotated outward normal', () => {
      // Shoot straight along local -Z normal toward the +Z face of obb45
      const localNormalW = { x: sin45, z: cos45 };
      const origin = {
        x: obb45.x + localNormalW.x * 5.0,
        y: 1.5,
        z: obb45.z + localNormalW.z * 5.0,
      };
      const dir = { x: -localNormalW.x, y: 0, z: -localNormalW.z };

      const hit = raycastWorld(origin, dir, 20, [], [], undefined, [obb45]);
      expect(hit.hit).toBe(true);
      expect(hit.distance).toBeCloseTo(4.5, 4);
      expect(hit.point.x).toBeCloseTo(obb45.x + localNormalW.x * 0.5, 4);
      expect(hit.point.z).toBeCloseTo(obb45.z + localNormalW.z * 0.5, 4);
      expect(hit.normal.x).toBeCloseTo(localNormalW.x, 4);
      expect(hit.normal.y).toBeCloseTo(0, 4);
      expect(hit.normal.z).toBeCloseTo(localNormalW.z, 4);

      // 30° wall perpendicular hit check
      const yaw30 = Math.PI / 6;
      const n30x = Math.sin(yaw30);
      const n30z = Math.cos(yaw30);
      const obb30: ColliderOBB = { x: 2, z: -5, minY: 0, maxY: 3, halfW: 2.5, halfD: 0.4, yaw: yaw30 };
      const h30 = raycastWorld(
        { x: 2 + n30x * 4, y: 1.2, z: -5 + n30z * 4 },
        { x: -n30x, y: 0, z: -n30z },
        20,
        [],
        [],
        undefined,
        [obb30],
      );
      expect(h30.hit).toBe(true);
      expect(h30.distance).toBeCloseTo(3.6, 4);
      expect(h30.normal.x).toBeCloseTo(n30x, 4);
      expect(h30.normal.z).toBeCloseTo(n30z, 4);
    });

    it('misses cleanly through the empty corner of the rotated OBB world AABB', () => {
      // Corner inside AABB of obb45 at x = 2.0, z = -4.2 (far from rotated thin slab)
      const hit = raycastWorld({ x: 2.0, y: 1.5, z: -1.0 }, { x: 0, y: 0, z: -1 }, 3.4, [], [], undefined, [obb45]);
      expect(hit.hit).toBe(false);

      // Even a full-length ray through the far +x,+z corner of obb45's AABB misses
      const cornerMiss = raycastWorld({ x: 2.3, y: 1.5, z: -3.6 }, { x: 0, y: 1, z: 0 }, 10, [], [], undefined, [obb45]);
      expect(cornerMiss.hit).toBe(false);
    });

    it('occludes mutually between ColliderOBB and ColliderBox', () => {
      const farBox: ColliderBox = { minX: -5, minY: 0, minZ: -12, maxX: 5, maxY: 4, maxZ: -11 };
      const nearHit = raycastWorld({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: -1 }, 30, [farBox], [], undefined, [obb45]);
      expect(nearHit.hit).toBe(true);
      expect(nearHit.distance).toBeLessThan(11);
      expect(nearHit.normal.x).toBeCloseTo(sin45, 4);
      expect(nearHit.normal.z).toBeCloseTo(cos45, 4);

      const nearBox: ColliderBox = { minX: -5, minY: 0, minZ: -2.5, maxX: 5, maxY: 4, maxZ: -2.0 };
      const boxFirst = raycastWorld({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: -1 }, 30, [nearBox], [], undefined, [obb45]);
      expect(boxFirst.hit).toBe(true);
      expect(boxFirst.distance).toBeCloseTo(2.0, 4);
      expect(boxFirst.normal).toEqual({ x: 0, y: 0, z: 1 });
    });

    it('returns immediate distance-0 hit for inside-origin rays and skips outward/tangent boundary rays', () => {
      const insideHit = raycastWorld({ x: obb45.x, y: 1.5, z: obb45.z }, { x: 0, y: 0, z: -1 }, 20, [], [], undefined, [obb45]);
      expect(insideHit.hit).toBe(true);
      expect(insideHit.distance).toBe(0);
      expect(insideHit.point).toEqual({ x: obb45.x, y: 1.5, z: obb45.z });
      expect(insideHit.normal).toEqual({ x: 0, y: 0, z: 1 });

      // Face-outward boundary ray must NOT trigger distance-0 hit
      const faceX = obb45.x + sin45 * obb45.halfD;
      const faceZ = obb45.z + cos45 * obb45.halfD;
      const outwardHit = raycastWorld({ x: faceX, y: 1.5, z: faceZ }, { x: sin45, y: 0, z: cos45 }, 20, [], [], undefined, [obb45]);
      expect(outwardHit.hit).toBe(false);

      // Face-tangent boundary ray along local +X axis must NOT trigger distance-0 hit
      const tangentHit = raycastWorld({ x: faceX, y: 1.5, z: faceZ }, { x: cos45, y: 0, z: -sin45 }, 20, [], [], undefined, [obb45]);
      expect(tangentHit.hit).toBe(false);
    });
  });

  describe('EnemyManager - ColliderOBB LOS and movement collision', () => {
    it('blocks enemy line of sight and movement across a rotated ColliderOBB', () => {
      const palette: MaterialPalette = {
        concrete: new THREE.MeshStandardMaterial(),
        floor: new THREE.MeshStandardMaterial(),
        slate: new THREE.MeshStandardMaterial(),
        ochre: new THREE.MeshStandardMaterial(),
        jumpPad: new THREE.ShaderMaterial(),
        enemyBody: new THREE.MeshStandardMaterial(),
        enemyHead: new THREE.MeshStandardMaterial(),
        enemyGlint: new THREE.MeshBasicMaterial(),
        skyMaterial: new THREE.ShaderMaterial(),
        update: () => {},
        dispose: () => {},
      };
      const particles: IParticleSystem = {
        spawnShatter: () => {},
        spawnWallImpact: () => {},
        spawnTracer: () => {},
        update: () => {},
        reset: () => {},
        dispose: () => {},
      };
      const obb: ColliderOBB = {
        x: 0,
        z: 0,
        minY: 0,
        maxY: 3.0,
        halfW: 3.5,
        halfD: 0.4,
        yaw: Math.PI / 6,
      };
      const em = new EnemyManager(palette, particles);
      em.spawn({ position: { x: 0, y: 0, z: -3 }, yaw: 0, archetype: 'rusher' });

      let telegraphs = 0;
      const ctx = {
        playerPos: { x: 0, y: 0, z: 3 },
        playerEye: { x: 0, y: 1.65, z: 3 },
        playerYaw: 0,
        difficulty: 'standard' as const,
        boxes: [floor],
        ramps: [] as ColliderRamp[],
        obbs: [obb],
        raycastWorld: (
          o: { x: number; y: number; z: number },
          d: { x: number; y: number; z: number },
          maxDist: number,
          out?: ReturnType<typeof raycastWorld>,
        ) => raycastWorld(o, d, maxDist, [floor], [], out, [obb]),
        onTelegraph: () => {
          telegraphs += 1;
        },
      };

      for (let i = 0; i < 40; i++) {
        em.update(0.05, ctx);
      }

      // LOS stayed blocked by the rotated OBB, so enemy never telegraphed
      expect(telegraphs).toBe(0);

      // Even if alerted directly, enemy cannot walk through the rotated OBB
      em.damageEnemy(1, 1, 'lower_body', { x: 0, y: 0.5, z: -3 }, { x: 0, y: 0, z: -1 });
      for (let i = 0; i < 40; i++) {
        em.update(0.05, ctx);
      }
      const snap = em.getSnapshots()[0];
      expect(snap.z).toBeLessThan(0);
      expect(circleIntersectsOBBXZ(snap.x, snap.z, 0.34, obb)).toBe(false);
      em.dispose();
    });
  });
});
