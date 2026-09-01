# Angelica CTM Extensions — Spec

Covers three new CTM properties-file features built on top of Angelica's `com.prupe.mcpatcher.ctm` engine
(MCPatcherForge-derived Connected Textures, GTNH/1.7.10), plus the rendering-pipeline mechanics you need to
understand if you're generating or validating properties files against this engine. Written from hands-on
implementation + in-game testing against `GTNewHorizons/Angelica`.

## Status & branches

All work is against `https://github.com/GTNewHorizons/Angelica`, forked at `Kremnari/Angelica`. Each feature is
its own branch, all cut from the same clean `master`:

| Branch | Feature | Status |
|---|---|---|
| `ctm-connect-list` | `connect=list` / `connectBlocks=` / `connectMetadata=` | PR open upstream, in review |
| `ctm-abutting-blocks` | `abuttingBlocks=` / `abuttingMetadata=` | Committed locally, not yet PR'd |
| `ctm-render-layer` | `renderLayer=` multi-layer compositing | Committed locally, not yet PR'd |
| `ctm-abutting-layer-optimization` | abuttingBlocks lookup caching + Collector short-circuit | Depends on both `ctm-abutting-blocks` and `ctm-render-layer`; can't be its own upstream PR until both land |

The three are independent and compose cleanly — verified by locally merging all three into a throwaway
`ctm-combined-test` branch (not pushed) and confirming in-game that a single block can use `connect=list`,
`abuttingBlocks=`, and multiple `renderLayer=` overlays simultaneously with no conflicts. Only one merge conflict
occurred combining them (two adjacent field/constructor lines in `TileOverride.java`, trivially resolved by
keeping both).

None of this is upstream-mergeable as one PR — each is scoped and reviewed separately.

## New properties reference

### `abuttingBlocks=` / `abuttingMetadata=`

Gates a CTM override by what block is directly in front of the face being rendered — the **face-normal
neighbor**, i.e. what the face is actually looking at — as opposed to `connect=`/`connectBlocks=`, which always
evaluates the 8 *coplanar* neighbors (the ones sharing the same face plane) for connectivity shape.

```properties
matchBlocks=minecraft:stone
abuttingBlocks=minecraft:lava minecraft:flowing_lava
abuttingMetadata=0
```

- `abuttingBlocks=` is a space-separated block-ID list, parsed identically to `matchBlocks=`/`connectBlocks=`
  (registry names, e.g. `minecraft:lava`, or legacy numeric IDs).
- `abuttingMetadata=` optionally restricts to specific metadata values on those blocks, same syntax as `metadata=`.
- If empty/absent, the check is skipped entirely (no gating) — fully backward compatible.
- If non-empty, the override only applies to faces whose face-normal neighbor block (and metadata, if specified)
  matches. Faces not touching a listed block fall through to whatever lower-priority override (or the plain base
  texture) would otherwise apply.
- Gate point: this check runs inside the same top-to-bottom gate sequence as `faces=`/`height=`/`biomes=` —
  after face-matcher, before height. It short-circuits before the neighbor-bit/CTM-shape computation, so it's a
  cheap early-out.
- Use case this was built for: "only apply this CTM lattice overlay on stone faces that border lava," so plain
  stone-to-stone faces stay undecorated.
- **Optimization** (`ctm-abutting-layer-optimization` branch): the face-normal neighbor is a single deterministic
  position/block — unlike `connect=`'s 8 coplanar neighbors, every override checking `abuttingBlocks` against the
  same face gets the same answer. `RenderBlockState` now resolves and caches it once per (block, face)
  (`getAbuttingNeighborBlock()`/`getAbuttingNeighborMetadata()`, invalidated on `setBlock()`/`setFace()`), and
  `TileOverride.matchesAbuttingBlock()` checks each matcher against the cached pair via `BlockStateMatcher`'s
  `match(Block, int)` overload — no repeated `IBlockAccess` calls. The `renderLayer` Collector
  (`TileOverrideIterator.collectCompactLayers()`) uses this to reject a candidate whose `abuttingBlocks` can't
  possibly match *before* calling `getTile()`/`getTileWorld()` at all, skipping that candidate's entire
  filter/faceMatcher/height/biomes/neighbor-bit gate chain rather than just its abuttingBlocks check.

### `connect=list` / `connectBlocks=` / `connectMetadata=`

A fourth connectivity mode alongside the existing `connect=block`/`tile`/`material`. Where `connect=block` only
connects to the *exact same* block, `connect=list` connects to any block in an explicit list — useful for e.g.
"this stone variant connects visually to any of these five other stone-like blocks."

```properties
connect=list
connectBlocks=minecraft:stone minecraft:cobblestone biomesoplenty:something
connectMetadata=0-3
```

- `connectBlocks=` is required and non-empty when `connect=list` is used — an empty list logs
  `connect=list requires a non-empty connectBlocks= list` and falls back to `connect=block` behavior.
- `connectMetadata=` optionally restricts which metadata values on those blocks count as connecting.
- Unrecognized `connect=` values (including `list` on a build that doesn't have this feature) log
  `invalid connect type <value>` and silently fall back to `CONNECT_BY_BLOCK` — not a crash, but a real semantic
  change (connects only to the literal same block, not the list), so mismatched builds silently misbehave rather
  than erroring loudly. Worth flagging in tooling that validates a properties file against a target Angelica
  build/version.

### `renderLayer=`

Enables genuine multi-texture layered compositing — a base texture plus one or more overlay textures, each an
independent CTM override with its own connectivity rule, its own `abuttingBlocks=`, its own tile set — stacked on
the same block face in one render.

```properties
# base, e.g. stone.properties
matchBlocks=minecraft:stone
method=ctm_compact
renderLayer=0
tiles=0-4

# overlay, e.g. stone_abutting_lava.properties — separate file, same matchBlocks
matchBlocks=minecraft:stone
method=ctm_compact
abuttingBlocks=minecraft:lava minecraft:flowing_lava
connect=list
connectBlocks=minecraft:stone
renderLayer=1
tiles=0 1b 2b 3b 4b
```

- Defaults to `0` if absent — fully backward compatible with existing single-layer packs.
- **Currently only implemented for `method=ctm_compact` / `compact`** (`TileOverrideImpl.CTMCompact`). Classic
  `method=ctm` and the other methods (`horizontal`, `vertical`, `top`, `fixed`, etc.) don't participate in
  layering yet — deliberately deferred scope, not a limitation of the design.
- Multiple properties files can target the **same block** with different `renderLayer=` values; each is
  registered independently (CTM already supports many properties files per block via its own
  `IdentityHashMap<Block, List<BlockStateMatcher>>` structure) and gets collected together at render time.
- **`renderLayer=0` is the floor and the gate.** The layer-0 override alone decides whether *anything* renders as
  CTM for a given face/neighbor-state at all. If layer 0 has no sprite for the current connectivity shape (e.g. a
  fully-isolated or fully-surrounded state it wasn't designed to handle), nothing paints — not layer 0, and not
  any higher layer either — and vanilla's plain base icon draws instead. Higher layers are strictly *additive on
  top of* a successfully-drawn floor, never a replacement for a missing one. This was a deliberate design choice
  (not an inherent engine constraint) to avoid ever leaving a see-through hole where the base texture should be.
- Layers are painted in ascending `renderLayer` order.
- **No real alpha blending — see "Rendering pipeline notes" below.** Overlay layers currently render as opaque
  cutouts, not translucent blends, regardless of what alpha values the overlay PNG actually contains.
- **No enforced texture-resolution matching between layers or even between tiles within one override** — see
  "Texture sizing" below.

## Multi-layer rendering architecture (for anyone extending this)

Three pieces, roughly a "Collector" and a "Fan-out":

1. **Collector** (`TileOverrideIterator.go()`): when the normal priority-sorted override walk finds a winning
   `CTMCompact` match, it does a read-only lookahead through the *rest* of that same block's already-sorted
   candidate list, gathering any other `CTMCompact` overrides with a distinct, unclaimed `renderLayer` value that
   also produce a non-null icon for the current neighbor state. Sorted ascending by `renderLayer`. This lookahead
   never mutates the main iteration state (`skipOverrides`, `blockPos`, `currentIcon`) — it's fully additive to
   the existing single-layer resolution logic, so single-layer packs are byte-for-byte unaffected.
2. **Bridge**: a `ThreadLocal` (`CTMUtils.CTMCompactContext`, holding a `TileOverrideImpl.CTMCompact[]` plus a
   snapshot of the render state) carries the Collector's result from icon-selection time to paint time.
3. **Fan-out** (a Mixin on vanilla `RenderBlocks`' six `renderFaceX` methods): paints `compacts[0]` first at the
   block's normal geometry; if it drew something, paints each subsequent layer after nudging the render bounds
   one float ULP further outward along that face's normal (`Math.nextDown`/`Math.nextUp` on the relevant
   min/max coordinate) — the same coplanar-quad separation trick GregTech's ore-block base+overlay renderer
   (`SBRWorldContext`) uses, generalized to all six faces. This gives the rasterizer a real depth order between
   stacked layers instead of leaving it to chance.

## Selection & priority model (for replicating "which override wins")

If you want to visualize or predict which CTM override actually renders for a given block/face without running
the game, this is the exact algorithm — verified by reading `TileOverrideIterator`/`TileOverride` directly, not
inferred from behavior.

**1. Two independent candidate pools, each pre-sorted at texture-pack-load time, never re-sorted per frame:**
- Tile-name-keyed: every override with `matchTiles=` (or that fell back to matching its own base filename as a
  tile name), keyed by the *current icon's* tile name.
- Block-keyed: every override with `matchBlocks=`, keyed by `Block` identity (an `IdentityHashMap`).
Both pools are sorted the same way: `weight=` **descending**, then base filename **ascending** as a tiebreak
(`TileOverride.compareTo()`). Method (`ctm` vs `ctm_compact` vs `horizontal` vs ...) plays **no role** in sorting,
ever.

**2. Precedence between the two pools is fixed, not merged by weight:** for a given render, *every* tile-name-keyed
candidate (in its own weight/filename order) is tried before *any* block-keyed candidate is even considered
(`TileOverrideIterator.hasNext()` drains the tile-name list first, unconditionally, before touching the block
list). A low-weight `matchTiles=` override still gets first crack over a high-weight `matchBlocks=` override on
the same block. This is easy to miss since most packs only use one or the other.

**3. Within whichever pool is active, candidates are tried strictly in that sorted order. The first one whose
`getTileWorld()` returns non-null wins outright — the walk stops, nothing after it is ever consulted.**
`getTileWorld()`'s gates, in order: `filter` (world-state re-check) → `faceMatcher` (`faces=`) → `abuttingBlocks` (if
set) → `height=` → `biomes=` → then `getTileWorld_Impl()`, the method-specific result.

**4. The gotcha: `getTileWorld_Impl()` is *not* null just because the resulting texture would look boring.**
Verified directly:
- `method=ctm` (`TileOverrideImpl.java:56-58`): `return icons[neighborMap[getNeighborBits(...)]];` — an exhaustive
  256-entry table, **never** null on its own.
- `method=ctm_compact`/`compact` (`TileOverrideImpl.java:497-499`): `return origIcon;` — **always** non-null; the
  real per-neighbor sprite decision is deferred entirely to paint time (`CompactCtmQuadProcessor.processFace()`),
  well after this override has already won the selection.
- Some other methods genuinely can return null here (e.g. `Horizontal` returns null when
  `renderBlockState.getFaceForHV() < 0`, a non-standard-face case) — but that's method-specific, not something to
  assume generally.

**Net practical rule**: for `ctm` and `ctm_compact` specifically, *winning* is decided entirely by the static gates
above (matchBlocks/metadata, filter, faces, abuttingBlocks, height, biomes) plus pool/weight/filename order — you
never need to simulate actual neighbor connectivity to know *which* override renders, only to know what it draws
once it's won. A **higher-weight (or equal-weight, earlier-filename) `ctm`/`ctm_compact` override will always claim
a face over a lower-priority one once its static gates pass, even for neighbor states where it has nothing
interesting to draw** (falls back to its own default/isolated sprite, or a plain icon if that slot is unset) — the
lower-priority override never even gets consulted. This isn't a bug and isn't new; it's the original MCPatcherForge
model (`weight=` exists specifically so pack authors can resolve this by hand), and `abuttingBlocks` doesn't worsen
it — a non-matching `abuttingBlocks` correctly returns null and yields the slot, same as any other gate.

**How `renderLayer` fits in**: the Collector never changes who the *primary* winner is — that's decided by the
rules above, unaffected by `renderLayer`. It only does a read-only lookahead through the *remainder* of whichever
pool the primary came from, for additional `ctm_compact` siblings with distinct `renderLayer` values, once a
primary has already won normally.

**No concurrency races either**: each chunk-meshing thread has its own `ThreadLocal` iterator/render-state
(`CTMUtils`'s `StateAndIterator`); the only cross-thread-shared structure (`Overrides`, the sorted pools
themselves) is mutated solely under a `StampedLock` write lock during a texture-pack reload, read via
optimistic/read-lock during render.

## Rendering pipeline notes (relevant to anyone building tooling around this)

- **Blocks render through exactly one GL "Material" per block, chosen once, before any face draws.** Angelica's
  Celeritas-based chunk mesher (`AngelicaChunkBuilderMeshingTask.renderBlock()`) picks a single
  `passMaterial`/vertex encoder for the whole block based on vanilla's own `Block.canRenderInPass(pass)` (0 or 1),
  mapped to one of `SOLID`/`CUTOUT`/`CUTOUT_MIPPED`/`TRANSLUCENT`. Every face drawn during that one call — base
  layer and all renderLayer overlays alike — lands in that same buffer with the same GL treatment.
- **A normal opaque block (e.g. stone) uses the SOLID pass, which is alpha-*blind*, not just non-blending.**
  Confirmed by decompiling the actual shader: `SOLID_PASS` is built with `.fragmentDiscard(false)`
  (`AngelicaRenderPassConfiguration.java`), which compiles the `if (diffuseColor.a < cutoff) discard;` block
  **out of the shader entirely** for that pass — not "evaluated and false," genuinely absent. Combined with no
  `GL_BLEND` on that pass, alpha is never consulted for anything: every fragment draws its RGB fully opaque,
  including alpha=0 "transparent" pixels. A real discard-based cutout needs `CUTOUT_MIPPED_PASS`/`CUTOUT_MATERIAL`
  specifically (threshold 0.5, or 0.1 for the un-mipped `CUTOUT_MATERIAL`); a real translucent blend needs the
  `TRANSLUCENT` pass. Neither is currently reachable for a `renderLayer` overlay on a normally-solid block without
  new work (see "Deferred work" below) — every CTM overlay texture that has ever looked "transparent" in this
  pack was actually opaque art painted to resemble a cutout, verified directly against source PNGs.
  - **Practical workaround, no engine changes needed**: `SOLID_MATERIAL` has mipmapping enabled
    (`new Material(SOLID_PASS, AlphaCutoffParameter.ZERO, true)`), so a fine dither pattern in an overlay texture
    (alternating overlay-color and base-matching-color texels) gets genuinely averaged by the GPU's mip chain at
    any distance beyond point-blank, producing a convincing fake soft blend. Works better the higher the overlay's
    resolution (more dither cells per block face); &gt;16px recommended.
- The legacy MCPatcherForge multi-pass system (`renderPass=` property, `com.prupe.mcpatcher.mal.block.RenderPassAPI`,
  `com.prupe.mcpatcher.renderpass.RenderPass`) is **dead** under Angelica — `RenderPassAPI.instance`'s default
  implementation has empty-body no-ops for `setRenderPassForBlock`/`clear`/`refreshBlendingOptions`, and the real
  implementation that would replace it is gated behind `NotFineConfig.renderPass`, which Angelica forces to
  `false` unconditionally. `renderPass=` still parses without error but does nothing. Don't build tooling that
  assumes it works.

## Texture sizing

No CTM code anywhere enforces that tiles match resolution — not across `renderLayer`s, not across tiles within
one override, not against the base game's 16×16. Verified: `checkTileMap()` (the only per-override structural
validation) checks tile *count*/grid-index layout only, never `getIconWidth()`/`getIconHeight()`. This isn't
incidental — both layers of UV math involved are resolution-independent by construction:
- Minecraft's atlas stitcher gives every `IIcon` a UV rectangle as a fraction of the atlas, regardless of native
  pixel size.
- The compact-method quadrant slicing (`CompactCtmQuadProcessor`) uses fixed 0.5 fractions of each icon's *own*
  UV box for texture-space, and fixed fractions of the block's physical geometry for world-space — never raw
  pixel counts, never a cross-icon comparison.

So a `renderLayer=1` overlay can be a completely different resolution than `renderLayer=0`'s base (higher or
lower) with no crash and no geometric misalignment — only a visible sharpness difference. Tooling that generates
or aggregates resource packs does **not** need to normalize resolution across layers or against vanilla textures
for this engine to accept them correctly.

## Known limitations / open gaps

- `renderLayer` only works for `method=ctm_compact`/`compact` — other methods not yet extended.
- No real translucent/alpha-blended overlays yet (dithering is the current practical workaround — see above).
- No warning/diagnostic yet for a block accumulating an excessive number of CTM overrides (atlas-space bloat) —
  planned, not built: threshold-configurable, natural hook is `CTMUtils.java`'s `afterChange()` where
  `newOverrides.block` is already walked per-block.
- The Collector's lookahead is a plain, single O(n) scan of the remainder of the already-sorted candidate list,
  run once per matching `ctm_compact` primary; ordering is a straightforward ascending-`renderLayer` sort with no
  further tie-break refinement. **This is a recognized potential optimization target, not a fix for an encountered
  bug** — profiling (spark) of the connecting-tiles test cases never showed this code path as measurable, and the
  feature is scoped to `method=ctm_compact` only, so its blast radius is small. Not worth building against
  speculatively; revisit only if profiling on a real pack with many stacked `renderLayer` overrides ever actually
  shows it. (Implementation note: the scan is a plain indexed `for (int i = ...; i++) { list.get(i) }` loop rather
  than an enhanced for-each, specifically to avoid an `Iterator` allocation + per-`next()` comodification check —
  a real, if modest, difference regardless of JIT behavior, though HotSpot's escape analysis can sometimes erase
  enhanced-for's allocation entirely once a hot loop is inlined, so it's a cheap win rather than a load-bearing
  one.)
- Three branches are not yet rebased onto current upstream `master` (which has advanced past the common ancestor
  commit) — expect rebase work before final PRs.

## Deferred: real translucent blending

Investigated but not built. Feasible in principle, decomposed into: (1) a flag marking which `renderLayer`(s)
want blending (property scaffolding already exists via the inert `renderPass=`); (2) a Mixin widening
`Block.canRenderInPass` to answer `true` for pass 1 (translucent) for blocks with such a flagged override,
routing that layer's vertices into the `TRANSLUCENT` Material's buffer instead of `SOLID`'s; (3) pass-awareness at
paint time to split which layers draw on which of the block's now-two render passes — already solved for free via
`com.gtnewhorizons.angelica.rendering.celeritas.threading.RenderPassHelper.getWorldRenderPass()`, a live,
thread-correct "what pass is active right now" query already wired into the meshing pipeline; (4) draw-order once
in the translucent pass should just work, reusing the same opaque-then-translucent-sorted two-stage draw that
already lets vanilla stained glass sit over solid blocks. The riskiest new piece is the `Block.canRenderInPass`
mixin (a hot, globally-called vanilla method) — everything else is either existing scaffolding or an already-live
mechanism repurposed.
