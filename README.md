# SNAP

A minimalist, **Zen-Brutalist 3D First-Person Shooter** built with **Vite, TypeScript, and Three.js** — with **zero external asset files**.

> **100% AI vibecoded with Antigravity** as a tech showcase: every brutalist concrete texture, shader, weapon viewmodel, particle pool, Web Audio sound effect, dual game mode, and the 60 Hz slow-motion highlight replay system was procedurally generated in code.

## Game Modes

- **KILLHOUSE (Tactical CQB):** Procedurally assembled 6-room concrete course with skylights, peekable cover, Q/E leaning, and a snappy 1-tap suppressed Tactical Marksman Carbine. Clear all targets and reach the finish zone as fast as possible.
- **GAUNTLET (High-Speed Arena):** Multi-level brutalist arena with 4 ramps, 4 jump pads, momentum-based sliding, and a Bolt-Action Sniper Rifle tuned for COD-style quickscoping against endless escalating waves.

Both modes feature lethal telegraphing enemy AI, accurate head vs. torso vs. lower-body hitboxes, procedural Web Audio synthesis (hitmarker ticks + layered headshot crunch/dink, reverb, ambient room tone), and a **60 Hz ring-buffered 0.25× Slow-Mo Highlight Replay** system with low-pass audio sweep.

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
```

Other useful scripts:

```bash
npm run typecheck   # TypeScript strict check
npm test            # Run Vitest unit tests
npm run build       # Production build to dist/
```
