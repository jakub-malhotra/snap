# SNAP

**[Play Live → https://jakub-malhotra.github.io/snap/](https://jakub-malhotra.github.io/snap/)**

A minimalist, **Zen-Brutalist 3D First-Person Shooter** built with **Vite, TypeScript, and Three.js** — with **zero external asset files**.

> **Zero-Code AI Experiment:** I didn't write a single line of code in this repo (not even this readme). This project is a benchmark to test how far autonomous multi-agent orchestration (**Antigravity** in Planning + `/swarm` mode) can go on a complex 3D WebGL + Web Audio app from a single spec.

## How It Was Built

1. **Spec & Prompting:** Defined the core game feel, aesthetic ("Zen Brutalism"), and technical constraints (no external assets, dual-pass viewmodel rendering, 60 Hz slow-mo replay) through a short back-and-forth spec.
2. **Contract-First Planning:** Used Antigravity's **Orchestrator** in Planning mode to design the architecture and lock down a shared TypeScript interface (`src/engine/types.ts`) first.
3. **Parallel Swarm Execution:** Dispatched 5 parallel `/swarm` workers across isolated modules (`core-engine`, `audio-replay`, `weapons-ai`, `modes`, `ui`), followed by an integration pass (`Engine.ts` and `main.ts`).
4. **Automated Verification:** Verified with strict TypeScript checks, Vitest unit tests (physics raycasts, OBB collision, Killhouse connectivity, replay ring-buffer wrap-around), and a Playwright headless WebGL verification script.
5. **AI-on-AI QA Audit & 2,500-Seed Stress Test:** Ran separate AI agents to audit the source code and live build, then fed their severity-ranked bug reports (recoil desync, ramp/OBB collision, enemy LOS, GC churn, Gauntlet balance) back into Antigravity—culminating in a v1.0 stress sweep across **2,000 Killhouse + 500 Gauntlet seeds** and **67/67 passing unit tests** with zero failures.

## Game Modes

- **KILLHOUSE (Tactical CQB):** True procedurally generated 6-room concrete courses with 90° turns, staggered chicanes, angled OBB walls, skylights, verticality, Q/E leaning, and a snappy 1-tap suppressed Tactical Marksman Carbine. Clear all targets and reach the finish zone as fast as possible.
- **GAUNTLET (High-Speed Arena):** Seeded modular brutalist arenas with varying center monuments, upper catwalks, ramps, jump pads, momentum-based sliding, and a Bolt-Action Sniper Rifle tuned for COD-style quickscoping against endless escalating waves.

## Key Features

- **4-Tier Difficulty System:** Switch between **Zen** (passive targets for pure aim/movement flow), **Standard**, **Hard**, and **Extreme** (fast telegraphs, pinpoint accuracy, high lethality) right from the main menu or pause screen, with per-difficulty Personal Bests.
- **Seeded Runs:** Every run displays its map seed, with **Retry Same Seed** and **New Seed** options on both the Pause and Summary screens for speedrunning or fresh layouts.
- **Combat, Audio & Replay:** Lethal telegraphing enemy AI, accurate head vs. torso vs. lower-body hitboxes, procedural Web Audio synthesis (hitmarker ticks + layered headshot crunch/dink, reverb, ambient room tone), and a **60 Hz ring-buffered 0.25× Slow-Mo Highlight Replay** system with scope overlays and low-pass audio sweep.

## Controls

| Action | Key |
| --- | --- |
| Move | `WASD` |
| Sprint | `Shift` |
| Jump | `Space` |
| Lean (Killhouse) | `Q` / `E` |
| Crouch / Slide (Gauntlet) | `Ctrl` / `C` |
| Fire | `LMB` |
| ADS / Quickscope | `RMB` |
| Reload | `R` |
| Replay Wave Highlight (Gauntlet) | `H` |
| Pause & Settings | `Esc` |

## Run Locally

```bash
npm install && npm run dev
