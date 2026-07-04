# 🌋 Elemental

**An interactive falling-sand physics sandbox.** Paint sand, water, oil, fire, lava, acid, plants, ice and gunpowder onto a living pixel world and watch them interact — everything is simulated with simple cellular-automata rules, and everything reacts to everything else.

![Elemental screenshot](assets/screenshot.png)

No build step, no dependencies. Open `index.html` in a browser and play.

```sh
# any static server works too, e.g.
npx serve .        # or: python3 -m http.server
```

## What makes it interesting

The world starts as a small landscape — lakes in the valleys, a sand dune, a wooden
deck with a garden, a faucet feeding a waterfall, a crucible of lava, an ice shelf —
and every element follows a few local rules. Complexity emerges from their combinations:

- **Fire** clings to fuel as slow-burning embers, sheds drifting flames and smoke,
  and is doused by water.
- **Lava** ignites anything flammable, melts ice, **turns sand into glass**, and is
  quenched into stone by water (releasing a burst of steam).
- **Steam** rises, bubbles up through liquids, and condenses back into water on cold
  ceilings and ice — a closed rain cycle.
- **Oil** floats on water and burns ferociously; **acid** eats through almost
  anything (but never walls or glass), consuming itself as it goes.
- **Plants** grow through water as creeping tendrils; **ice** slowly crystallises
  the water around it.
- **Gunpowder** detonates on contact with fire or lava — piles chain-react.
- **Faucet** endlessly pours water; **void** devours anything that touches it.
  The demo scene pairs them into a self-regulating plumbing loop: a standpipe
  drain in the deepest lake swallows the waterfall's overflow.

Powders sink through lighter liquids, liquids stack by density (oil on water,
water on lava), gases rise — so layered structures sort themselves out naturally.

## Controls

| Input | Action |
| --- | --- |
| Left-drag | paint the selected element |
| Right-drag | erase |
| <kbd>Shift</kbd>+drag | paint over existing matter instead of only into empty space |
| <kbd>1</kbd>–<kbd>0</kbd> | quick-select elements, <kbd>E</kbd> eraser |
| <kbd>Space</kbd> | pause / resume · **⏭ Step** advances one tick while paused |
| <kbd>[</kbd> / <kbd>]</kbd> | brush size |
| <kbd>C</kbd> / 🗑 | clear the world · **♻ Scene** rebuilds the demo landscape |
| 📷 PNG | export a 3× screenshot of the world |
| 1× 2× 3× | simulation speed (steps per frame) |

## Element cheat-sheet

| Element | Behaviour |
| --- | --- |
| Sand | falls, piles, sinks in liquids; fused into glass by lava |
| Gunpowder | falls; explodes on fire/lava contact, chains |
| Water | flows, disperses; douses fire, quenches lava, feeds plants, freezes near ice |
| Oil | lighter than water, floats; very flammable |
| Acid | dissolves solids and powders (except wall/glass), consumed as it corrodes |
| Lava | viscous, glowing; ignites, melts ice, vitrifies sand, becomes stone in water |
| Fire | burns fuel as embers, rises as flames, emits smoke |
| Steam | rises, bubbles through liquid, condenses to water on ceilings/ice |
| Smoke | rises and dissipates |
| Wall | indestructible bedrock — survives acid and explosions |
| Stone / Glass / Wood | inert solids (wood burns; glass resists acid) |
| Plant | flammable; grows tendrils through water |
| Ice | freezes adjacent water, melts near heat |
| Faucet | emits an endless stream of water |
| Void | deletes whatever touches it |

## How it works

Everything lives in a `384 × 240` grid of element ids backed by typed arrays
(`Uint8Array` for elements and colour shades, `Uint16Array` for lifetimes).
Each tick:

1. The grid is swept **bottom-up**, alternating the horizontal scan direction
   every step to avoid directional drift.
2. Each cell dispatches on its element: powders try down / diagonal-down and
   displace lighter liquids; liquids also disperse sideways up to a per-element
   distance; gases rise; reactive elements transform their neighbours
   probabilistically (ignition, corrosion, condensation, growth…).
3. A per-cell `moved` flag prevents a particle from being updated twice in one
   sweep after it relocates into a row that hasn't been scanned yet.

Rendering writes packed RGBA directly into an `ImageData` buffer once per frame
— each particle carries a random shade so matter looks granular, and fire, lava
and acid animate with a precomputed sine table. The canvas is upscaled with
`image-rendering: pixelated` for crisp pixels. The whole simulation is
plain ES2020 in [`main.js`](main.js) — about 650 lines, no libraries.
