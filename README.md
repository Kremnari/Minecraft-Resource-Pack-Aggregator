# Minecraft Resource Pack Aggregator — `feature/comfyui-foundation` (active development)

This is the active development branch. It builds on the `master` baseline (multi-pack texture curation) and adds the foundation for AI-assisted texture generation via a locally-running [ComfyUI](https://github.com/comfyanonymous/ComfyUI) server.

## Where this is heading

The longer-term direction is to shift from purely *aggregating* other resource packs toward building an original resource-pack style, generated through ComfyUI, using other packs primarily as visual reference points rather than direct texture sources. This branch is the first step: the plumbing to actually talk to ComfyUI, run a workflow, and get an image back.

## What's here so far

- **`ComfyUIClient`** (`src/services/comfyui-client.js`) — parses ComfyUI's API-format workflow exports, extracts adjustable parameters from titled nodes, applies overrides, and talks to a ComfyUI server over `fetch`/`WebSocket` (upload an image, queue a prompt, track progress, fetch the result). This is the one deliberate, explicit exception to the project's otherwise strict no-network-requests rule — see `CLAUDE.md` for the reasoning.
- **`<comfyui-panel>`** (`src/components/comfyui-panel.*`) — a new UI panel: configure a server URL, pick a folder of exported workflows, adjust a workflow's exposed parameters (including drag-and-drop image inputs), run it, and save the result to disk.
- Full design history in `docs/superpowers/specs/2026-08-30-comfyui-foundation-design.md` and `docs/superpowers/plans/2026-08-30-comfyui-foundation.md`.

## Everything else

Same baseline as `master` — see that branch's README for the general project description, quick start, and tech stack. The `bulk-included` branch is a frozen reference point for the pre-existing non-PNG-asset handling this branch's later work is expected to move away from.
