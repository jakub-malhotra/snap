import * as THREE from 'three';
import type { IWeaponStateSnapshot, WeaponId } from '../engine/types';

interface WeaponRig {
  root: THREE.Group;
  muzzleOffset: THREE.Vector3;
  muzzleFlash: THREE.Group;
  opticLocal: THREE.Vector3;
  hipPos: THREE.Vector3;
  adsPos: THREE.Vector3;
  hipRot: THREE.Euler;
  adsRot: THREE.Euler;
  boltGroup?: THREE.Group;
  slideGroup?: THREE.Group;
}

export class WeaponModels {
  public readonly group: THREE.Group;

  private readonly carbineRig: WeaponRig;
  private readonly sniperRig: WeaponRig;
  private activeId: WeaponId = 'carbine';

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpMuzzleWorld = new THREE.Vector3();
  private readonly flashMats: THREE.MeshBasicMaterial[] = [];

  private smoothMove = 0;
  private smoothLean = 0;
  private smoothSlide = 0;
  private smoothGrounded = 1;
  private prevTime = 0;
  private flashSpin = 0;
  private lastFlashActive = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'WeaponModelsRoot';

    this.carbineRig = this.buildCarbine();
    this.sniperRig = this.buildSniper();

    this.group.add(this.carbineRig.root);
    this.group.add(this.sniperRig.root);

    this.setWeapon('carbine');
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  private makeBox(
    w: number,
    h: number,
    d: number,
    mat: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(w, h, d)), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
  }

  private makeCyl(
    rTop: number,
    rBot: number,
    len: number,
    segments: number,
    mat: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
    rotX = Math.PI * 0.5,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(rTop, rBot, len, segments)),
      mat,
    );
    mesh.position.set(x, y, z);
    mesh.rotation.x = rotX;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
  }

  private createMuzzleFlash(scale: number): THREE.Group {
    const flashGroup = new THREE.Group();
    const coreMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xfff3d8,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    const petalMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffd7a3,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.flashMats.push(coreMat, petalMat);

    // Warm-ivory core cone burst pointing forward (-Z)
    const coreGeo = this.trackGeo(new THREE.OctahedronGeometry(0.032 * scale, 0));
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.scale.set(0.9, 0.9, 2.4);
    core.position.z = -0.04 * scale;
    flashGroup.add(core);

    // Crossed brutalist petals
    const finGeo = this.trackGeo(new THREE.PlaneGeometry(0.11 * scale, 0.022 * scale));
    for (let i = 0; i < 4; i++) {
      const fin = new THREE.Mesh(finGeo, petalMat);
      fin.rotation.z = (i * Math.PI) / 4;
      fin.position.z = -0.025 * scale;
      flashGroup.add(fin);
    }

    // Forward spear plane
    const spearGeo = this.trackGeo(new THREE.PlaneGeometry(0.024 * scale, 0.14 * scale));
    const spearA = new THREE.Mesh(spearGeo, coreMat);
    spearA.rotation.x = Math.PI * 0.5;
    spearA.position.z = -0.07 * scale;
    flashGroup.add(spearA);

    const spearB = new THREE.Mesh(spearGeo, petalMat);
    spearB.rotation.x = Math.PI * 0.5;
    spearB.rotation.y = Math.PI * 0.5;
    spearB.position.z = -0.07 * scale;
    flashGroup.add(spearB);

    flashGroup.visible = false;
    return flashGroup;
  }

  private buildCarbine(): WeaponRig {
    const root = new THREE.Group();
    root.name = 'CarbineViewmodel';

    const charcoal = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e2126,
        roughness: 0.48,
        metalness: 0.52,
      }),
    );
    const darkMetal = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x121417,
        roughness: 0.36,
        metalness: 0.72,
      }),
    );
    const slate = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b4046,
        roughness: 0.55,
        metalness: 0.35,
      }),
    );
    const accentOchre = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xbe5338,
        roughness: 0.52,
        metalness: 0.2,
      }),
    );
    const dotMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xff2238,
      }),
    );

    // Lower & upper matte charcoal receiver
    root.add(this.makeBox(0.052, 0.056, 0.24, charcoal, 0, -0.008, 0.02));
    root.add(this.makeBox(0.048, 0.036, 0.22, slate, 0, 0.028, 0.01));

    // Top Picatinny minimalist rail
    root.add(this.makeBox(0.026, 0.01, 0.30, darkMetal, 0, 0.051, -0.03));

    // Chamfered handguard (main core + angled side chamfers)
    root.add(this.makeBox(0.046, 0.048, 0.22, charcoal, 0, 0.014, -0.19));
    const bevelTopL = this.makeBox(0.016, 0.016, 0.215, slate, -0.022, 0.033, -0.19);
    bevelTopL.rotation.z = Math.PI * 0.25;
    root.add(bevelTopL);
    const bevelTopR = this.makeBox(0.016, 0.016, 0.215, slate, 0.022, 0.033, -0.19);
    bevelTopR.rotation.z = Math.PI * 0.25;
    root.add(bevelTopR);

    // Subtle SNAP ochre tactical stripe on handguard flanks
    root.add(this.makeBox(0.050, 0.008, 0.058, accentOchre, 0, 0.012, -0.22));

    // Barrel + Cylindrical suppressor
    root.add(this.makeCyl(0.011, 0.011, 0.14, 10, darkMetal, 0, 0.022, -0.34));
    root.add(this.makeCyl(0.021, 0.021, 0.165, 16, darkMetal, 0, 0.022, -0.455));
    // Suppressor collar ring
    root.add(this.makeCyl(0.0235, 0.0235, 0.018, 16, slate, 0, 0.022, -0.38));

    // Magazine angled slightly forward
    const mag = this.makeBox(0.026, 0.115, 0.052, darkMetal, 0, -0.088, -0.05);
    mag.rotation.x = 0.16;
    root.add(mag);

    // Minimalist angled grip & buttstock
    const grip = this.makeBox(0.028, 0.095, 0.04, darkMetal, 0, -0.072, 0.095);
    grip.rotation.x = -0.28;
    root.add(grip);
    root.add(this.makeBox(0.036, 0.04, 0.15, charcoal, 0, 0.012, 0.205));
    root.add(this.makeBox(0.038, 0.09, 0.022, slate, 0, -0.012, 0.275));

    // Slide / bolt carrier tab for subtle recoil/cycle life
    const slideGroup = new THREE.Group();
    slideGroup.add(this.makeBox(0.014, 0.014, 0.055, slate, 0.026, 0.026, -0.02));
    root.add(slideGroup);

    // Raised minimalist reflex optic frame with 3D SNAP Crimson center dot
    // Optic center sits exactly at opticLocal = (0, 0.094, -0.005)
    const opticLocal = new THREE.Vector3(0, 0.094, -0.005);
    // Riser pedestal
    root.add(this.makeBox(0.030, 0.022, 0.048, darkMetal, 0, 0.064, opticLocal.z));
    // Open-window thin brutalist frame (bottom, left, right, top)
    const fw = 0.044;
    const fh = 0.034;
    const ft = 0.0038;
    const fd = 0.018;
    root.add(this.makeBox(fw + ft, ft, fd, charcoal, 0, opticLocal.y - fh * 0.5, opticLocal.z));
    root.add(this.makeBox(fw + ft, ft, fd, charcoal, 0, opticLocal.y + fh * 0.5, opticLocal.z));
    root.add(this.makeBox(ft, fh, fd, charcoal, -fw * 0.5, opticLocal.y, opticLocal.z));
    root.add(this.makeBox(ft, fh, fd, charcoal, fw * 0.5, opticLocal.y, opticLocal.z));

    // 3D glowing SNAP Crimson center dot aligned precisely to opticLocal
    const dotGeo = this.trackGeo(new THREE.OctahedronGeometry(0.00175, 1));
    const dotMesh = new THREE.Mesh(dotGeo, dotMat);
    dotMesh.position.copy(opticLocal);
    root.add(dotMesh);

    const muzzleOffset = new THREE.Vector3(0, 0.022, -0.545);
    const muzzleFlash = this.createMuzzleFlash(0.82);
    muzzleFlash.position.copy(muzzleOffset);
    root.add(muzzleFlash);

    // Exact ADS alignment: places opticLocal at camera-local (0, 0, -0.22)
    const adsEyeDist = 0.22;
    const adsPos = new THREE.Vector3(
      -opticLocal.x,
      -opticLocal.y,
      -adsEyeDist - opticLocal.z,
    );

    return {
      root,
      muzzleOffset,
      muzzleFlash,
      opticLocal,
      hipPos: new THREE.Vector3(0.195, -0.205, -0.34),
      adsPos,
      hipRot: new THREE.Euler(0.015, -0.025, 0.0),
      adsRot: new THREE.Euler(0, 0, 0),
      slideGroup,
    };
  }

  private buildSniper(): WeaponRig {
    const root = new THREE.Group();
    root.name = 'SniperViewmodel';

    const slate = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x363b42,
        roughness: 0.56,
        metalness: 0.34,
      }),
    );
    const charcoal = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x191c20,
        roughness: 0.44,
        metalness: 0.58,
      }),
    );
    const barrelMetal = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x13161a,
        roughness: 0.32,
        metalness: 0.78,
      }),
    );
    const boltSteel = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x8f949b,
        roughness: 0.26,
        metalness: 0.88,
      }),
    );
    const accentOchre = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xbe5338,
        roughness: 0.52,
        metalness: 0.2,
      }),
    );
    const lensMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0c1116,
        emissive: 0x1e080c,
        roughness: 0.1,
        metalness: 0.9,
      }),
    );

    // Angular matte-slate chassis & stock
    root.add(this.makeBox(0.056, 0.062, 0.32, slate, 0, -0.012, -0.02));
    // Slim angular forend shroud
    root.add(this.makeBox(0.044, 0.036, 0.29, charcoal, 0, -0.002, -0.29));
    // Ochre brutalist chassis accent
    root.add(this.makeBox(0.058, 0.008, 0.085, accentOchre, 0, -0.018, -0.11));

    // Rear precision stock & cheek riser
    root.add(this.makeBox(0.038, 0.048, 0.24, slate, 0, -0.006, 0.23));
    root.add(this.makeBox(0.032, 0.022, 0.13, charcoal, 0, 0.026, 0.22));
    root.add(this.makeBox(0.040, 0.095, 0.024, charcoal, 0, -0.016, 0.35));

    // Grip & compact box magazine
    const grip = this.makeBox(0.030, 0.098, 0.042, charcoal, 0, -0.075, 0.105);
    grip.rotation.x = -0.24;
    root.add(grip);
    root.add(this.makeBox(0.034, 0.068, 0.078, barrelMetal, 0, -0.058, -0.06));

    // Elongated heavy fluted barrel
    root.add(this.makeCyl(0.015, 0.019, 0.56, 12, barrelMetal, 0, 0.024, -0.42));
    // Fluted longitudinal ribs around heavy barrel
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const rib = this.makeBox(0.006, 0.006, 0.34, slate, Math.cos(a) * 0.015, 0.024 + Math.sin(a) * 0.015, -0.43);
      rib.rotation.z = a;
      root.add(rib);
    }
    // Angular muzzle brake
    root.add(this.makeBox(0.036, 0.030, 0.072, charcoal, 0, 0.024, -0.72));
    root.add(this.makeBox(0.040, 0.012, 0.018, barrelMetal, 0, 0.024, -0.742));

    // Dedicated pivoting/sliding boltGroup for crisp 4-stage bolt-cycle animation
    const boltGroup = new THREE.Group();
    boltGroup.position.set(0.0, 0.026, 0.065);
    // Bolt body cylinder
    boltGroup.add(this.makeCyl(0.010, 0.010, 0.125, 10, boltSteel, 0, 0, -0.02));
    // Handle stem extending right (+X) and angled slightly down at rest
    const handleArm = this.makeBox(0.058, 0.010, 0.011, boltSteel, 0.028, -0.008, 0.028);
    handleArm.rotation.z = -0.32;
    boltGroup.add(handleArm);
    // Tactile oversized knob
    const knob = new THREE.Mesh(this.trackGeo(new THREE.OctahedronGeometry(0.013, 1)), charcoal);
    knob.position.set(0.058, -0.021, 0.028);
    boltGroup.add(knob);
    root.add(boltGroup);

    // Elevated optic housing aligned to opticLocal
    const opticLocal = new THREE.Vector3(0, 0.104, 0.01);
    // Twin scope mounting rings
    root.add(this.makeBox(0.032, 0.044, 0.024, charcoal, 0, 0.062, -0.09));
    root.add(this.makeBox(0.032, 0.044, 0.024, charcoal, 0, 0.062, 0.05));
    // Main scope tube
    root.add(this.makeCyl(0.021, 0.021, 0.25, 16, charcoal, 0, opticLocal.y, -0.03));
    // Front objective bell
    root.add(this.makeCyl(0.029, 0.022, 0.085, 16, charcoal, 0, opticLocal.y, -0.17));
    // Rear ocular housing
    root.add(this.makeCyl(0.023, 0.026, 0.075, 16, charcoal, 0, opticLocal.y, 0.095));
    // Dark recessed ocular lens
    root.add(this.makeCyl(0.021, 0.021, 0.008, 16, lensMat, 0, opticLocal.y, 0.132));
    // Elevation turret & windage turret
    root.add(this.makeCyl(0.011, 0.011, 0.024, 10, slate, 0, opticLocal.y + 0.026, -0.025, 0));
    const windage = this.makeCyl(0.010, 0.010, 0.022, 10, slate, 0.026, opticLocal.y, -0.025, 0);
    windage.rotation.z = Math.PI * 0.5;
    root.add(windage);

    const muzzleOffset = new THREE.Vector3(0, 0.024, -0.77);
    const muzzleFlash = this.createMuzzleFlash(1.38);
    muzzleFlash.position.copy(muzzleOffset);
    root.add(muzzleFlash);

    const adsEyeDist = 0.21;
    const adsPos = new THREE.Vector3(
      -opticLocal.x,
      -opticLocal.y,
      -adsEyeDist - opticLocal.z,
    );

    return {
      root,
      muzzleOffset,
      muzzleFlash,
      opticLocal,
      hipPos: new THREE.Vector3(0.225, -0.22, -0.35),
      adsPos,
      hipRot: new THREE.Euler(0.018, -0.03, 0.0),
      adsRot: new THREE.Euler(0, 0, 0),
      boltGroup,
    };
  }

  public setWeapon(id: WeaponId): void {
    this.activeId = id;
    this.carbineRig.root.visible = id === 'carbine';
    this.sniperRig.root.visible = id === 'sniper';
  }

  private getActiveRig(): WeaponRig {
    return this.activeId === 'sniper' ? this.sniperRig : this.carbineRig;
  }

  public applyState(
    state: IWeaponStateSnapshot,
    time: number,
    moveSpeed: number,
    leanAngleRad: number,
    isSliding: boolean,
    isGrounded: boolean,
  ): void {
    if (state.weaponId !== this.activeId) {
      this.setWeapon(state.weaponId);
    }

    const dt = Math.min(0.1, Math.max(0.001, time - this.prevTime));
    this.prevTime = time;
    const k = 1 - Math.exp(-14 * dt);

    const targetMove = Math.min(1, moveSpeed / 8.5);
    this.smoothMove += (targetMove - this.smoothMove) * k;
    this.smoothLean += (leanAngleRad - this.smoothLean) * k;
    this.smoothSlide += ((isSliding ? 1 : 0) - this.smoothSlide) * k;
    this.smoothGrounded += ((isGrounded ? 1 : 0) - this.smoothGrounded) * k;

    const rig = this.getActiveRig();

    // Hide sniper viewmodel cleanly when precision 2D scope overlay takes over
    if (state.weaponId === 'sniper' && state.scopeAlpha >= 0.85) {
      rig.root.visible = false;
      rig.muzzleFlash.visible = false;
      return;
    }
    rig.root.visible = true;

    const ads = THREE.MathUtils.clamp(state.adsProgress, 0, 1);
    const hipWeight = 1 - ads;

    // Smoothly interpolate hip -> ADS so optic center locks at (0, 0)
    const easeAds = ads * ads * (3 - 2 * ads);
    this.tmpPos.lerpVectors(rig.hipPos, rig.adsPos, easeAds);

    // Extra subtle draw-in toward eye right before sniper 2D scope overlay triggers
    if (state.weaponId === 'sniper' && ads > 0.72) {
      const pull = (ads - 0.72) / 0.28;
      this.tmpPos.z += pull * 0.045;
    }

    // Walk bob & idle breathing (suppressed strongly on ADS)
    const bobAmp = hipWeight * (0.002 + 0.0085 * this.smoothMove) * this.smoothGrounded;
    const bobFreq = 4.5 + this.smoothMove * 5.2;
    const bobX = Math.cos(time * bobFreq * 0.5) * bobAmp;
    const bobY = Math.abs(Math.sin(time * bobFreq * 0.5)) * bobAmp * 0.9;
    const breathY = Math.sin(time * 1.9) * (0.0014 * hipWeight + 0.00025 * ads);

    // Airborne dip
    const airY = (1 - this.smoothGrounded) * -0.012 * hipWeight;

    // Reload dip & roll
    const reloadT = state.reloading ? 1 : 0;
    const reloadDipY = reloadT * -0.105 * (0.7 + 0.3 * Math.sin(time * 9.0));
    const reloadPitch = reloadT * -0.34;
    const reloadRoll = reloadT * 0.42;

    // Tactical slide cant (diminishes while ADS)
    const slideRoll = this.smoothSlide * 0.34 * hipWeight;
    const slideDropY = this.smoothSlide * -0.024 * hipWeight;

    // Lean slight counter-cant
    const leanRoll = this.smoothLean * -0.22 * hipWeight;

    // Recoil translation & pitch kick
    const recoilZ = state.recoilZ;
    const recoilPitch = state.recoilPitch;

    rig.root.position.set(
      this.tmpPos.x + bobX,
      this.tmpPos.y - bobY + breathY + airY + reloadDipY + slideDropY,
      this.tmpPos.z + recoilZ,
    );

    rig.root.rotation.order = 'YXZ';
    rig.root.rotation.x =
      THREE.MathUtils.lerp(rig.hipRot.x, rig.adsRot.x, easeAds) + recoilPitch + reloadPitch;
    rig.root.rotation.y = THREE.MathUtils.lerp(rig.hipRot.y, rig.adsRot.y, easeAds);
    rig.root.rotation.z =
      THREE.MathUtils.lerp(rig.hipRot.z, rig.adsRot.z, easeAds) +
      slideRoll +
      leanRoll +
      reloadRoll;

    // Carbine subtle slide kickback
    if (rig.slideGroup) {
      rig.slideGroup.position.z = Math.min(0.045, state.recoilZ * 0.68);
    }

    // Sniper crisp 4-stage procedural bolt-cycle animation synced to audio cues (0.18, 0.30, 0.52, 0.68 / 0.86s)
    if (rig.boltGroup) {
      const bp = THREE.MathUtils.clamp(state.boltProgress, 0, 1);
      let lift = 0; // 0..1
      let pull = 0; // 0..1

      if (bp > 0.001 && bp < 0.999) {
        if (bp < 0.14) {
          lift = 0;
          pull = 0;
        } else if (bp < 0.27) {
          // Stage 0: lift handle up
          lift = smoothstep((bp - 0.14) / 0.13);
          pull = 0;
        } else if (bp < 0.46) {
          // Stage 1: pull bolt back
          lift = 1;
          pull = smoothstep((bp - 0.27) / 0.19);
        } else if (bp < 0.53) {
          // Brief rear chamber hold
          lift = 1;
          pull = 1;
        } else if (bp < 0.68) {
          // Stage 2: push bolt forward
          lift = 1;
          pull = 1 - smoothstep((bp - 0.53) / 0.15);
        } else if (bp < 0.81) {
          // Stage 3: lock handle down
          lift = 1 - smoothstep((bp - 0.68) / 0.13);
          pull = 0;
        } else {
          lift = 0;
          pull = 0;
        }
      }

      rig.boltGroup.rotation.z = lift * 1.02;
      rig.boltGroup.position.z = 0.065 + pull * 0.105;
    }

    // Warm-ivory muzzle flash burst
    const flash = THREE.MathUtils.clamp(state.muzzleFlash, 0, 1);
    const flashActive = flash > 0.02;
    rig.muzzleFlash.visible = flashActive;
    if (flashActive) {
      if (!this.lastFlashActive) {
        this.flashSpin = ((time * 137.5) % (Math.PI * 2));
      }
      const s = 0.55 + flash * 0.72;
      rig.muzzleFlash.scale.set(s, s, s * (0.85 + flash * 0.4));
      rig.muzzleFlash.rotation.z = this.flashSpin;
      for (let i = 0; i < this.flashMats.length; i++) {
        this.flashMats[i].opacity = (i % 2 === 0 ? 0.95 : 0.72) * flash;
      }
    }
    this.lastFlashActive = flashActive;
  }

  public getMuzzleWorldOffset(out?: THREE.Vector3): THREE.Vector3 {
    const rig = this.getActiveRig();
    this.group.updateMatrixWorld(true);
    const target = out ?? this.tmpMuzzleWorld;
    target.copy(rig.muzzleOffset);
    rig.root.localToWorld(target);
    return target;
  }

  public dispose(): void {
    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }
}

function smoothstep(x: number): number {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
}
