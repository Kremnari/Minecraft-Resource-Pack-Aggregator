# Minecraft Resource Pack Aggregator — `bulk-included` reference branch

This branch is a **frozen reference point**, not active development. It captures the tool's behavior at the same baseline as `master`, before that behavior changes.

## What "bulk-included" means

Non-PNG assets — `.properties` CTM/connected-texture files, sounds, lang files, models, and anything else under an asset namespace that isn't `textures/**/*.png` — are **bulk-included** from whichever resource pack is highest-priority in `rpack_order`, with no per-asset resolution. The whole file comes along as-is from that one pack; there's no mixing sources at the individual-file level for these asset types the way there already is for PNG textures.

This is adequate for simple assets, but breaks down for anything that references *other* files by name within the same pack — the clearest case being CTM (Connected Textures) `.properties` files, where a `renderLayer=` overlay file is semantically paired with a base file for the same block, and mixing base/overlay from different source packs isn't something the bulk-include model can express.

This branch exists so that mechanic's exact pre-change behavior stays inspectable and buildable, as work on a real per-asset mechanic for these file types proceeds on other branches.

## Everything else

Same as `master` at the point this branch diverged — see that branch's README for the general project description, quick start, and tech stack.
