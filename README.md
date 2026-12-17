# Nimi Avatar

A standalone native Electron application for the partner selected in Nimi Home. This repository owns its window, the model renderer, interaction controls and device playback. Home supervises startup. The Runtime owns shared conversations, appearance revisions, quiet preferences and automatic speech eligibility.

## Build and develop

Use Node 24.24 or later in the Node 24 line and the pinned pnpm version. Install with `pnpm install --frozen-lockfile`. Run `pnpm check`, `pnpm test` and `pnpm app:build --target macos-aarch64` on the target host. The other declared native build target is `windows-x86_64`. To build a local installation candidate, run `pnpm exec nimi-app pack --target macos-aarch64 --production` after the matching build. Distribution requires separate checks and approvals.

This version requires a matching Nimi Home, App Tools, SDK, App Shell, Kit and protected native binding with desktop display delivery. Until the packages are published, use local development overrides in `pnpm-workspace.yaml` for all five complete .tgz archives and run `pnpm install`. Keep the ordinary registry ranges in package.json. Local overrides are excluded from public release builds.

Open Nimi Home with Developer Mode enabled. Run `pnpm dev -- --list-registrations`, then `pnpm dev -- --resume <selector>` for an existing registration. Use `pnpm dev` for the first launch. Choose the target partner and display app in Home. The receiver never enumerates partners to infer a target. Interactive chat looks up the already selected handle to resolve its protected draft key.

## Models and tests

The open renderer uses Three.js and pixiv three-vrm with three-vrm-animation. It includes one procedural character. No downloaded model, Cubism Core, Framework or Studio checkout is needed. Preview a self-contained VRM file, a VRM 1.0 body paired with one LINEAR listening VRMA, or a layered GLB with a Listening morph animation. Home can deliver a standalone 2D GLB with an embedded Listening morph animation. Playback preserves baked expressions and movement without independent lip sync.

Run `pnpm test` with `AVATAR_VRM` and `AVATAR_VRMA` pointing to the authorized VRM 1.0 listening comparison pair for the geometry test. Set `AVATAR_GLB` for the 2D sample. The comparison checks the second eyelid closure at 2.27 seconds on a PNG-textured body with bone-based gaze. Both asset tests report a skip if their local inputs are absent.

This repository started from the native App Tools template. The custom Electron host is maintained through the existing-App adoption flow. Keep the template notice under licenses.
