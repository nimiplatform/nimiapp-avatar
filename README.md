# Nimi Avatar

A standalone native Electron application for the partner selected in Nimi Home. This repository owns its window, the model renderer, interaction controls and device playback. Home supervises startup. The Runtime owns shared conversations, appearance revisions, quiet preferences and automatic speech eligibility.

## Build and develop

Use Node 24.24 or later in the Node 24 line and the pinned pnpm version. Install with `pnpm install --frozen-lockfile`. Run `pnpm check`, `pnpm test` and `pnpm app:build --target macos-aarch64` on the target host. The other declared native build target is `windows-x86_64`. To build a local installation candidate, run `pnpm exec nimi-app pack --target macos-aarch64 --production` after the matching build. Distribution requires separate checks and approvals.

This version requires a matching Nimi Home, App Tools, SDK, App Shell, Kit and protected native binding with desktop display delivery. Until the packages are published, use local development overrides in `pnpm-workspace.yaml` for all five complete .tgz archives and run `pnpm install`. Keep the ordinary registry ranges in package.json. Local overrides are excluded from public release builds.

Open Nimi Home with Developer Mode enabled. Run `pnpm dev -- --list-registrations`, then `pnpm dev -- --resume <selector>` for an existing registration. Use `pnpm dev` for the first launch. Pick a partner here or send one from Home or Zhiyu. The picker uses public partner references and asks Runtime to prepare the exact caller registration. Confirmation is required before display. Never infer a handoff from a name, App ID, or list order. Interactive chat looks up the approved handle for its protected draft key. The native menu and tray keep Nimi Center available when the on-screen handle is hidden. The controls window uses a separate offline preload and only receives toggle states. The main window owns the entire App session and the file picker.

## Models and tests

The open renderer uses Three.js and pixiv three-vrm with three-vrm-animation. It includes one procedural character. No downloaded model, Cubism Core, Framework or Studio checkout is needed. Preview a self-contained VRM file, a VRM 1.0 body paired with one LINEAR listening VRMA, or a layered GLB with a Listening morph animation. Home can deliver the same self-contained 2D GLB. The player drives verified `jawOpen` position morphs during speech and can also animate a separate `mouthClose` shape. If usable mouth controls are missing, the character keeps its baked motion and the window explains the limitation.

Run `pnpm test` with `AVATAR_VRM` and `AVATAR_VRMA` pointing to the authorized VRM 1.0 listening comparison pair for the geometry test. Set `AVATAR_GLB` for the 2D sample and `AVATAR_MOUTH_GLB` for one with independent mouth controls. Set `AVATAR_MIXED_VRMA` and `AVATAR_PROTECTED_VRMA` to the two matching expression clips for the smile and blink comparisons. The comparison checks the second eyelid closure at 2.27 seconds on a PNG-textured body with bone-based gaze. Asset tests report a skip if their local inputs are absent.

This repository started from the native App Tools template. The custom Electron host is maintained through the existing-App adoption flow. Keep the template notice under licenses.
