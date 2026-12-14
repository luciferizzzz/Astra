# Changelog

All notable changes to Astra are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **No published release yet.** `0.1.0` was an internal build (2 Nov) with no tag.
> `0.1.1` (17 Nov) was the first tagged, versioned build; the Release workflow builds on
> every `v*` tag and attaches the installer to a **draft** GitHub release. The v0.1.1 draft was
> published by mistake, then deleted the same day (2026-11-17 00:09–00:28Z) — it is an
> internal test build that shipped as a zip, not through GitHub. **`0.1.2` (14 Dec) is the newest
> tagged build and is still an unpublished draft.** The project vault carries
> the full narrative changelog; this file is its repo-side mirror.

## [0.1.2] - 2026-12-14

Internal pre-release: tagged and built, but **not published** and **not installed/verified**. It is the
first artifact that contains the whole Phase 2.5 interaction set.

### Added

- **Phase 2.5 S1–S5 plus the single-instance lock now ship in a build.** S1 `033a9b6` (real
  `edit`/`preview` mode, `docX/docY` hit-test, anchor fix), S2 `1c2f12c` (hover highlight), S3
  `85a384c` (zoom & pan), S4 `6b5cbbc` (multi-select + breadcrumb), S5 `6b9efd5` (live layer tree),
  and `234b404` (`app.requestSingleInstanceLock()`). `0.1.1` contains none of them.

### Notes

- **Tag:** annotated `v0.1.2` → `a527d64` (tag object `03b027de…`), pushed on 2026-12-14. `v0.1.1` was
  a lightweight tag; the convention is still undecided.
- **Gates re-run on 2026-12-14 at `a527d64`:** lint 0 · typecheck 0 · vitest **397/397** (33 files) ·
  e2e **55/55**. These ran locally from the dev tree: `ci.yml` only triggers on `push` to
  `master`/`main` and on `pull_request`, so pushing `develop-phase-2.5` produced no CI run, and
  `release.yml` does not run e2e.
- **Build:** workflow `Release`, run `49205448157`, `03:27:21Z → 03:30:46Z` (3m25s), all steps green.
  Artifact `Astra Setup 0.1.2.exe`; SHA256 per the CI-generated manifest
  `13bafb6031911cd1f2f00814224eb31a34631ae0891ba34eaa82ec22bc88de88` (not recomputed locally; size not
  recorded).
- **Distribution:** draft GitHub release only (`.exe` + `SHA256SUMS.txt`). Publishing is a human
  decision that follows installing and verifying the build; installation is blocked on the owner's
  machine by Smart App Control, and the installer remains unsigned. No internal zip has been made.
- **Not done:** installation/execution, probe S-09, merge to `master` (`origin/master` is still
  `04fb110`).

## [Unreleased]

### Release preparation for 0.1.2 (2026-12-13)

#### Changed

- **Version bumped `0.1.1` → `0.1.2`** (`package.json`, `package-lock.json`) ahead of the tagged
  pre-release. This step itself produced no tag, build, or installer (the tag and CI build followed
  on 2026-12-14, see `[0.1.2]`), but the version must already say `0.1.2` before the tag, because the
  release pipeline does not validate a tag against `package.json`.
- **Smoke e2e follows the new version.** `e2e/smoke.spec.ts` now expects `0.1.2` from both the main
  process (`app.getVersion()`) and the `app-version` test id.

#### Notes

- Gates re-run on 2026-12-13 after the bump: lint 0 · typecheck 0 · vitest **397/397** (33 files) ·
  `npm run build` OK · e2e **55/55**. At that point there was still no tag, build, merge, or installer;
  the tag and CI build followed on 2026-12-14 (`[0.1.2]` above).
- The installer build path is unchanged: GitHub Actions on a `v*` tag (`--publish never`); local
  `npm run make` remains blocked by Smart App Control on the owner's machine.

### Canvas layer tree live (2026-12-07)

#### Added

- **The layer tree now follows the preview DOM.** The preview preload installs a debounced
  `MutationObserver` (`src/preload/dom-observer.ts`) and sends the new, payload-free
  `astra:canvas:dom-changed` channel (`IPC_CHANNELS.canvasDomChanged`) when a relevant mutation
  happens. It reports only *that* something changed: no tree, no selector, no reply channel.
- **The main process rebuilds and pushes the snapshot.** On the signal, `canvas-view.ts` walks the
  page with `executeJavaScript` (`src/main/canvas-tree.ts`), validates the reply and pushes it on the
  existing `astra:canvas:tree` channel. The UI store subscribes through the new `onCanvasTree` bridge
  method, so the Components panel updates without opening the tab or pressing Refresh.
- **The tree script and the selection scripts share their addressing.** `PAGE_HELPERS` moved to
  `src/main/page-helpers.ts`, so a tree node's `selector` is exactly the one a click or marquee
  produces.

#### Changed

- **Noise is filtered before IPC.** Mutations inside Astra's own overlays (`[data-astra-overlay]`),
  inside `<head>`, and text/comment-only childList changes are ignored; only `id` and `class`
  attributes are observed. A burst is coalesced into one signal (`DOM_CHANGE_DELAY_MS = 150`).
- **Rebuilds are single-flight.** A signal that arrives while a walk is in flight only marks the tree
  dirty; at most one `executeJavaScript` walk is alive. A result whose `documentGeneration` changed,
  or whose view was replaced/hidden/destroyed, is dropped. Navigation, crash and destroy clear the
  tree (`{ root: null }`) instead of leaving the previous page's layers on screen.
- **Snapshots are bounded.** `parseCanvasTreePayload` rejects a malformed or oversized tree
  (`MAX_TREE_NODES = 5_000`, `MAX_TREE_DEPTH = 100`, `MAX_TREE_TEXT = 4_096`) rather than truncating
  it; the UI keeps its previous snapshot on a rejected reply.

#### Notes

- **One new channel, preview → main, no reply.** It carries no payload. The main process also checks
  that the sender is the canvas view's own webContents, so the UI cannot use it to make the main
  process walk the preview. No `contextBridge`, Node, filesystem, network, CSP change, or
  `frame-src 'none'` loosening.
- Tests: `tests/dom-observer.test.ts` (8) and `tests/canvas-tree.test.ts` (10), plus
  `e2e/layer-tree-live.spec.ts` (rename, insert and remove are visible without Refresh; the tree is
  still a working selection surface afterwards).
- Gates: lint 0 · typecheck 0 · vitest **397/397** (33 files, was 379/379/31) · e2e **55/55** (was
  54/54) · `npm run build` OK · `npm run dev` boots cleanly (renderer on `http://localhost:5173/`).
  **Not in `0.1.1`**; no build, tag, or installer was produced.

### Canvas multi-select & breadcrumb (2026-12-06)

#### Added

- **The canvas selection is now a set, owned by the main process.** `src/main/canvas-selection.ts`
  (pure, Electron-free) holds `applyClickSelection`, `applyMarqueeSelection`, `buildSelectionPayload`,
  `isSelectionMember`, `isCanvasRect`, and `MAX_MARQUEE_MEMBERS = 200`. The set lives in
  `canvas-view.ts` oldest-first, and the primary fields of `CanvasSelectionPayload` mirror the **last**
  member, so the inspector, the canvas label, and existing single-selection consumers keep working.
  `members`/`count` carry the whole set.
- **`Shift`+click toggles.** A plain click replaces the set (even on an already-selected element);
  `Shift`+click adds an absent element or removes a present one. Clicking the background, `body`, an
  overlay, or a zero-size element clears the set when `Shift` is not held. A layer-tree click still
  replaces the set with one member.
- **Marquee.** `src/preload/marquee-select.ts` draws `#__astra_marquee` on a left-button drag
  (`DRAG_THRESHOLD = 4` CSS px, `edit` mode only) and sends two document-space corners over the new
  `astra:canvas:marquee` channel (`CanvasMarqueePayload`). The main process normalises the corners,
  selects the **deepest** elements whose boxes intersect (candidate ancestors of another candidate are
  dropped, so wrappers do not win), and caps the result at 200 members. `Shift` unions; an empty
  marquee clears (plain) or is a no-op (`Shift`).
- **The breadcrumb is now rendered.** `Canvas.tsx` renders `canvas-breadcrumb` from the primary
  `CanvasSelectionPayload.path` and `canvas-selection-count` when more than one element is selected.
  `Inspector.tsx` adds `inspector-selection-count` plus a member list. The path shown is the same
  array both widgets read.
- **Multiple in-canvas outlines.** `outlineScript` removes every previous outline and paints one per
  member; the primary keeps the canonical `__astra_selection_outline` id, the others get
  `__astra_selection_outline_<index>`.

#### Changed

- **Selection mutations are serialised.** `enqueueSelection` runs click, marquee, and
  select-by-selector one at a time, because each is an `executeJavaScript` round trip and a burst of
  `Shift`+clicks could otherwise read a stale set.
- **A document generation token closes the navigation race.** `documentGeneration` increments on
  navigation, `dom-ready`, crash, and destroy; a selection task drops its result if the token changed
  before or after the hit-test/paint, so a result from the old document is never announced against the
  new one.
- **Failures preserve the set.** A click/marquee/select-by-selector that errors re-announces the
  existing set instead of inventing an empty state; an empty selector now clears through
  `publishSelection`, so the outlines disappear with it.

#### Notes

- **One new channel, preview → main, no reply.** `astra:canvas:marquee` is a `send`; the page never
  learns a selector or receives a response. No `contextBridge`, Node, filesystem, network, CSP change,
  or `frame-src 'none'` loosening. Every preview-supplied field is validated; `isCanvasRect` accepts
  negative origins (partially scrolled elements) but rejects negative sizes and non-finite values.
- Tests: `tests/canvas-selection.test.ts` and `tests/marquee-select.test.ts` (26 new), plus
  `e2e/canvas-multiselect.spec.ts` (5 tests, real `webContents.sendInputEvent` input): `Shift`+click
  extends/removes, plain click replaces, the marquee selects the two leaves and not their wrapper (its
  release click does not override the result), and the breadcrumb equals the payload path.
- Gates: lint 0 · typecheck 0 · vitest **379/379** (31 files, was 353/353/29) · e2e **54/54** (was
  49/49) · `npm run build` OK · `npm run dev` boots cleanly (alive after 16 s, renderer on
  `http://localhost:5173/`, no stderr). **Not in `0.1.1`**; no build, tag, or installer was produced.

### Canvas zoom & pan (2026-12-03)

#### Added

- **The canvas can be zoomed without touching the project.** `CanvasSurfaceRequest` gained an optional
  `zoom` factor (`0.5`–`2`, `1` = 100%, absent → `1`) that rides the existing `astra:canvas:surface`
  channel. The main process applies it with `webContents.setZoomFactor()`, so it is real Chromium page
  zoom: the layout stays flowing and `window.innerWidth` in the preview genuinely shrinks or grows.
  It is deliberately not `transform: scale()`, which would change coordinates without changing layout,
  and it is not an infinite canvas/artboard.
- **Toolbar and View menu own the zoom.** `Header.tsx` renders a Zoom group — `Zoom out`, a percentage
  button (`data-testid="canvas-zoom"`, click resets to 100%) and `Zoom in` — walking a fixed ladder in
  `src/shared/zoom.ts`: `[0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]`. The View menu's
  `Actual Size` (`CmdOrCtrl+0`), `Zoom In` (`CmdOrCtrl+Plus`), and `Zoom Out` (`CmdOrCtrl+-`) send the
  same three commands. `Zoom to Fit` stays disabled.
- **Middle-button drag pans the document.** `src/preload/canvas-pan.ts` turns a middle-button drag into
  `window.scrollBy(-dx, -dy)`; wheel and scrollbar scrolling remain native. Left-click still selects,
  so panning never changes the selection. No IPC is involved.

#### Changed

- **Selection is left-click only.** `preview-preload.ts` ignores clicks where `event.button !== 0`,
  because middle-drag now pans.
- **Chromium's own zoom gesture is blocked.** `setVisualZoomLevelLimits(1, 1)` plus a capture-phase
  `wheel` handler that `preventDefault()`s Ctrl+wheel (including trackpad pinch) keep the toolbar's
  percentage label honest; the only zoom path is the toolbar and menu.
- **Zoom does not reload the document.** It never touches `revision`, so scroll, selection, URL, and
  the same `webContentsId` survive every step and every window resize; `dom-ready` re-applies the stored
  factor after a reload.

#### Notes

- **No new IPC channel, bridge, CSP change, or file access.** `zoom` is one more field on an existing
  payload (so `assertTrustedSender` and the validator still gate it), pan only scrolls the preview's own
  window, and no project source is read or written — S3-6 asserts the source file hash is unchanged.
- **Untrusted values are rejected.** `validateCanvasZoom` accepts only finite numbers in `[0.5, 2]`;
  out-of-range or non-numeric payloads raise `IpcValidationError` instead of coercing.
- Unit tests: `tests/zoom.test.ts` (ladder/bounds/`nextZoom`/`formatZoom`) and `tests/canvas-pan.test.ts`
  (scroll direction, button filtering, `preventDefault`, dispose), plus extensions to
  `project-validation`, `menu`, and `shell`. `e2e/canvas-zoom.spec.ts` drives real input through
  `webContents.sendInputEvent` (S3-1…S3-7): zoom shrinks `window.innerWidth` and clamps at 50%, reset
  returns to 100%, zoom survives resize without reload, selection is correct at 125%, middle-drag pans
  with the source hash intact, and Ctrl+wheel does not change the Astra zoom.
- Two e2e traps are documented in the spec: `sendInputEvent` wheel `deltaY` is inverted relative to
  scroll direction, and at zoom ≠ 1 click coordinates are DIP while `getBoundingClientRect` is CSS px
  (the helper multiplies by the zoom factor).
- Gates: lint 0 · typecheck 0 · vitest **353/353** (29 files, was 335/335/27) · e2e **49/49** (was
  42/42) · `npm run build` OK · `npm run dev` boots to "starting electron app...". **Not in `0.1.1`**;
  no build, tag, or installer was produced.

### Hover highlight (2026-12-02)

#### Added

- **The canvas marks the element under the pointer.** In `edit` mode the preview paints a thin
  dashed box (`#__astra_hover_outline`, `data-astra-overlay="hover"`) around the element returned by
  `document.elementFromPoint()`. The box is `pointer-events:none`, carries no label, and uses a
  shallow `rgba(79,155,255,0.04)` fill so it never competes with the solid `#__astra_selection_outline`
  (`z-index:2147483646`, one below selection).
- **Painting happens inside the preview preload, not through IPC.** `mousemove` is a pointer-rate
  signal; forwarding each one to the main process and awaiting `executeJavaScript` would either flood
  the channel or lag the cursor. `src/preload/hover-highlight.ts` decides (`hoverTargetAt`) and paints
  (`paintHover`) locally, coalescing moves into one animation frame. The box is created at runtime in
  `document.documentElement`, so it disappears with the document and never touches project source.
- **Hover is edit-only and transient.** `preview` mode disables tracking entirely, scroll and
  `mouseleave` clear the box, and disabling also removes it. Moving the pointer moves the single box;
  it never stacks.

#### Notes

- `html`, `body`, zero-area elements, and injected overlays (`[data-astra-overlay]`) are skipped.
  Positions are document-space (`rect + scrollX/scrollY`), matching the selection outline.
- **No new IPC channel, bridge, CSP change, preview-posture change, or file access.** The renderer
  still has no way to read or write project files; `frame-src 'none'` on the UI renderer and the
  `astra-preview://project/<path>` contract are untouched. Nothing in the preview learns a selector.
- Unit tests (`tests/hover-highlight.test.ts`, 9) stub `elementFromPoint`/`getBoundingClientRect`.
  `e2e/canvas-hover.spec.ts` drives real pointer input through `webContents.sendInputEvent`:
  S2-1 box over the hovered element, S2-2 one box follows the pointer, S2-3 selection + hover are two
  independent overlays, S2-4 preview hides hover, S2-5 returning to edit restores it. Run against a
  build with hover force-disabled, S2-1/S2-2/S2-3/S2-5 fail while S2-4 passes — the suite
  discriminates.
- Gates: lint 0 · typecheck 0 · vitest **335/335** (27 files, was 326/326/26) · e2e **42/42** (was
  37/37) · `npm run dev` boots to "starting electron app..." (4 Electron processes, then stopped).
  Committed as `1c2f12c`. **Not in `0.1.1`**; no build, tag, or installer was produced.

### Canvas edit/preview mode and doc-space hit-test (2026-12-01)

#### Added

- **The canvas has a real `edit`/`preview` mode** (Phase 2.5 S1). `CanvasSurfaceRequest.mode`
  (`"edit" | "preview"`, default `"edit"`) travels over the existing `astra:canvas:surface` channel;
  the main process stores it and pushes it to the preview preload as a `__astra:mode` DOM event on
  change and again on `dom-ready`. No IPC channel was added.
- **`edit` mode cancels navigation.** The preview preload installs capture-phase, `passive:false`
  listeners for `click` and `submit`; in `edit` it calls `preventDefault()` and still reports the
  click. `preview` leaves browsing/navigation to the project page.

#### Fixed

- **Anchor clicks after scrolling select the link, not the element above it.** `CanvasClickPayload`
  now carries document-space `docX`/`docY` (`clientX + scrollX`, `clientY + scrollY`); the main
  process converts back with the live `window.scrollX/scrollY` before `elementFromPoint`. This closes
  the 9 Nov `href="#"` bug structurally for edit mode and keeps hit-testing correct in preview.
- The anchor bug was moved to `Bugs/Fixed/` once the S1 e2e suite was green, per the 21 Nov decision.

#### Notes

- Validation covers the new `mode` field (`tests/project-validation.test.ts`); runtime proof lives in
  `e2e/canvas-mode.spec.ts` (K1–K4). K5–K7 are covered by the unchanged contracts; K8 was closed by
  an owner-run manual probe (P1–P11) on the dev tree — the probe form says "0.1.1", but S1 only exists
  in `033a9b6`, so it was not run against the installer.
- Gates at S1: lint 0 · typecheck 0 · vitest **326/326** (26 files) · e2e **37/37** · dev boot
  observed. Committed as `033a9b6` (8 files, +424/−31). **Not in `0.1.1`**.

### Single-instance lock (2026-11-22)

#### Fixed

- **A second Astra launch can no longer contend for the same `userData`.**
  `app.requestSingleInstanceLock()` is now acquired in the main process before any window,
  preview scheme, watcher, or project session exists. A process that loses the lock calls
  `app.quit()` and skips `whenReady()`; the incumbent receives `second-instance` and either
  focuses its window or restores it first when minimized. This closes the 12 Nov bug where two
  instances produced `Access is denied (0x5)` / `Unable to create cache` in the console.
- The lock is **per `userData` directory**, so a dev process (`%APPDATA%\astra`) and a packaged
  build (`%APPDATA%\Astra`) may still run side by side. No IPC channel, renderer state, preview
  posture, or CSP changed.

#### Notes

- The process decisions live as pure values in `src/main/single-instance.ts`
  (`instanceRole`, `secondInstanceAction`) so they can be unit-tested without Electron.
- Six unit tests and two runtime specs were added. The runtime spec launches the second instance
  with a raw `spawn` rather than Playwright's `electron.launch`, because a correctly rejected
  process never sends the ready signal Playwright waits for.
- Gates: lint 0 · typecheck 0 · vitest **324/324** (was 318/318) · e2e **33/33** (was 31/31) ·
  `npm run dev` boots clean. Committed as `234b404`; no build, tag, or installer was produced — this
  is not in `0.1.1`. The project owner verified the fix and closed the bug on 22 Nov without a
  separate ABIS retest.

## [0.1.1] - 2026-11-17

First versioned build. Because `0.1.0` was only ever an internal build, everything
recorded below is what the 0.1.1 installer contains.

#### Distribution

- **Version bumped `0.1.0` → `0.1.1`** (`package.json`, `package-lock.json`, the version
  assertion in `e2e/smoke.spec.ts`) so a build carrying the Settings fix can be told apart from the
  2 Nov installer without inspecting file dates.
- **Installer: `Astra Setup 0.1.1.exe`** — 112,210,485 bytes, SHA256
  `929C1541C6697E4250853B52F2366EC20CF62B3DE606593D9BCD701CB4CB0DDE`, built by
  `.github/workflows/release.yml` on tag `v0.1.1` (`5f5f539`). The release was created as a draft,
  briefly published (2026-11-17 00:09–00:28Z) and then **deleted** because the build is internal
  test only; the tag remains, the artifact ships as a zip with `SHA256SUMS.txt`.
- **The payload carries two changes, not just the Settings fix.** Between `b98990d` and `5f5f539`
  `src/` changed in three files (`git diff --stat`: +159/−2) — the collapsible sidebar icon rail
  (`e1fcb1d`, 9 Nov, `Sidebar.tsx` +136) and the Settings surface suspend (`0b7990a`, `Canvas.tsx`
  +14/−2, `app-store.ts` +11). The extracted `app.asar` confirms both: `!settingsOpen` ×2,
  `Expand sidebar` ×6, `Collapse sidebar` ×6. Anyone testing this build sees the sidebar rail too,
  even though the `0.1.0` test sheet has no item for it.
- **The payload was inspected, not launched.** Extracting the installer with 7-Zip shows
  `Astra.exe` FileVersion `0.1.1` and `resources/app.asar` (2,485,831 bytes) containing
  `!settingsOpen`; the string `0.1.0` is absent. No install or run of this build is recorded, and
  none was attempted here — Smart App Control on the owner's machine blocks unsigned executables,
  which is also why the installer was built on CI instead of locally. An install on some other
  machine would not be visible to this project, so absence of a report is all the evidence there is.
  As of 2026-11-17 the zip has been handed to testers; per the owner it was tested on 2026-11-18 with
  no problems reported. That is an owner report, not a filled per-item test sheet — no test sheet for
  `0.1.1` exists in this repository or the project vault.
- **`npm run make` now ends with `--publish never`.** On a tagged commit electron-builder 26
  auto-publishes, and without `GH_TOKEN` it aborted after building the installer and blockmap; the
  workflow publishes with `gh release create` itself, and v27 makes this the default anyway.
- **Three runner-dependent tests fixed, so CI is green on `32e5501`.** The tag commit `5f5f539`
  itself never had a green run (the watcher unit test failed); every change afterwards touched tests
  and this file only, so `src/` is identical to the commit whose CI is green. `project-session`
  compares real paths, `project-watcher` edits a different-sized file, and the canvas stylesheet test
  asserts the fixture's `@media (max-width: 800px)` branch from the canvas's own `innerWidth`
  instead of assuming a wide window.

### Settings dialog no longer hidden behind the canvas (2026-11-15)

#### Fixed

- **The Settings dialog can be used while a project is open.** The canvas is a `WebContentsView`
  composited above the whole UI document, so the dialog (`fixed inset-0 z-50`) was painted behind the
  site and its buttons were unclickable. No `z-index` crosses that boundary. The renderer now reports
  `astra:canvas:surface` with `bounds: null` while `settingsOpen` is true, which hides the view for
  the lifetime of the modal; closing it reports the same rectangle again.
- **Hiding is not reloading.** The view is hidden, not destroyed, so its loaded document survives —
  closing the dialog returns to the same page, scroll position and selection intact.

#### Notes

- Renderer-only change (`Canvas.tsx` + one dependency): no new IPC channel, no payload flag, no
  change to `SettingsDialog.tsx`. `bounds: null` already meant "hide" in the main process.
- Covered by a unit test (`tests/shell.test.tsx`) and a new runtime spec
  (`e2e/settings-surface.spec.ts`) that reads the live view state through the main-process seam. The
  spec was also run against the unfixed code and fails at the "surface is hidden" assertion.
- Ships in the 0.1.1 installer above; the 0.1.0 installer (`b98990d`) still does not contain it.

### Collapsible sidebar (2026-11-09)

#### Added

- **The left sidebar can collapse to an icon rail.** A chevron narrows the panel to 48 px of
  section icons (Files, Components, Design, Assets, Settings); choosing an icon expands the panel
  with that section active. The control's accessible name switches between "Collapse sidebar" and
  "Expand sidebar" and reports `aria-expanded`, so the state is available to assistive tech.
- **Collapsing is separate from hiding.** View → Toggle Sidebar still removes the region entirely
  (the canvas takes the space), while the chevron only narrows it. The two live in different store
  fields (`sidebarCollapsed` and `panels.sidebar`) so neither can silently undo the other.

#### Notes

- Renderer-only shell state: no IPC channel, no settings entry, and nothing persists across
  restarts. The canvas re-measures through its existing `ResizeObserver`, so preview bounds follow
  the new width without extra wiring.

### Freeze & final check for the internal read-only build (2026-11-02)

#### Changed

- **`.gitignore` rewritten as UTF-8** — a block appended by PowerShell had made the file
  unreadable as text (NUL bytes) and duplicated `docs/`; the local one-off scratch helpers
  (`append_note.txt`, `fix_ai.py`, `fix_canvas.md.py`, `replace.js`) are now ignored explicitly
  instead of lingering as untracked noise.
- **`npm run lint` is finally 0 problems.** The 4 remaining errors were all from `replace.js`,
  a local one-off script outside the project; it is excluded from the flat config with a comment
  that says why, rather than silenced with a rule override.
- **README tells the truth about Phase 2** — status, gate numbers, project structure, security
  posture (the canvas is a separate `WebContentsView` with its own CSP, not an iframe) and the
  debt list (no editing yet, no auto-reload, partial TEST-016 parity, monitored Node advisories).

#### Notes

- No product behaviour changed in this slice: it is a freeze, so the artifact shipped to testers
  is built from a state whose gates were all run against it.

### Phase 2 — selection, layer tree, inspector, two-way sync (2026-10-26)

#### Added

- **Click-to-select in the canvas** — `astra:canvas:click` carries the click coordinates from the
  preview view, and the main process hit-tests the document, so the preview itself never needs a
  bridge. The selected node is broadcast as `astra:canvas:selection` with its selector, rect and
  computed style. (FR-C02, FR-C03)
- **Outline overlay** — the selected element is highlighted in the canvas without mutating the
  page's own styles.
- **Layer tree** — `astra:canvas:get-tree` returns the document outline; the sidebar renders it
  with lazy expansion, and unsupported elements (`<svg>`, `<canvas>`, `<iframe>`, injected nodes)
  carry a read-only badge. (FR-C04)
- **Inspector** — read-only panel showing tag, id/class, box metrics, typography and text content
  for the current selection, with the same read-only badge. (FR-C05)
- **Two-way sync** — clicking a tree node calls `astra:canvas:select-by-selector`; the main process
  resolves the selector with `document.querySelector`, scrolls it into view and broadcasts the
  selection with `source: 'tree'`, so both directions update outline, tree and inspector. (FR-C06)

#### Security

- The preview still holds no privilege: selection flows UI → main → preview evaluation, and the
  preview never receives a channel it can call back on.
- **`npm audit` back to 0** — `fast-uri` / `undici` (transitive) were patched.


### Phase 2 — sandboxed canvas renders the real site (2026-10-20)

#### Added

- **Canvas preview protocol** — `astra-preview://project/<path>` (`src/main/preview-protocol.ts`,
  `src/main/canvas-view.ts`): a privileged, read-only scheme rooted at the open project. The URL
  grammar admits one host and a project-relative path; containment is re-checked against the
  canonical root, so neither `..` nor a symlink reaches outside the project. Ignored directories
  (`node_modules`, `.git`, `.astra`) are refused, every response carries `nosniff`/`no-store`, and
  a preview-scoped CSP allows only the preview scheme, `data:` and `blob:`.
- **Sandboxed canvas renderer** — the site now paints in its own `WebContentsView`
  (`previewWebPreferences`: no preload, no Node, sandboxed, in-memory session) laid over the
  rectangle the UI reserves, instead of a placeholder frame. Implements FR-C01.
- **`astra:canvas:surface` channel** — the renderer reports its measured rectangle, the entry path
  and a revision; the main process validates both (finite bounds, normalised path) and places or
  hides the view. See `src/shared/ipc.ts`.
- **Render-parity fixture** — `fixtures/parity/`: a small self-contained site whose CSS is the
  e2e expectation table.

#### Changed

- **`Canvas.tsx` measures instead of styling itself into place** — a `ResizeObserver` reports the
  surface rectangle, and the measured box is the device viewport itself, so the presets (Desktop
  fluid, Tablet 768, Mobile 390) mean what they say.

#### Security

- The preview CSP is intentionally *separate* from the renderer's (`shared/csp.ts`), which keeps
  `frame-src 'none'` and must not be loosened to accommodate the preview. `'unsafe-inline'` and
  `'unsafe-eval'` are allowed in the preview because it holds no privilege — no Node, no bridge, no
  filesystem, no network — so the worst `eval` can do is run more of the project's own JavaScript.

### Phase 1 — debt cleanup (2026-10-20)

#### Added

- **Application icon** — `resources/icon.ico` (256/128/64/48/32/16, generated from
  `src/renderer/src/assets/Astra-logo-png.png` by `scripts/make-icon.ps1`). electron-builder
  consumes the `.ico` directly, so packaging needs no icon-conversion tool download. The dev
  window points at it too; packaged windows inherit it from the executable.
- **ESLint** (PRD NFR-010) — flat config `eslint.config.mjs`: `@eslint/js` + typescript-eslint
  recommended + `eslint-plugin-react-hooks`; `npm run lint` script, wired into CI before typecheck.
- **`CHANGELOG.md`** — this file; the vault changelog stays authoritative for the full narrative.

#### Changed

- **CI Node aligned with development** — workflows run Node 24 (was 22), matching local
  v24.11.1; `engines.node >= 24` in `package.json` pins the contract.
- **Advisories 8 moderate → 0** — `overrides.global-agent: ^4.1.3` cuts the
  `roarr → sprintf-js` chain pulled in via `electron-builder → app-builder-lib → @electron/get`.
  `sprintf-js` has no patched release; global-agent 4 drops it while keeping the exact API
  `@electron/get` calls (`bootstrap()`, same `GLOBAL_AGENT_*` env vars). Drop the override when
  electron-builder moves to `@electron/get` >= 5.

#### Fixed

- `StatusBar` no longer calls `setState` synchronously inside its effect (the absent-bridge case
  is decided in the state initializer), and `project-store` no longer dead-initializes `picked`.

### Phase 1 — installer NSIS, Phase 1 closed (2026-10-19)

Closed the last Phase 1 deliverable, **#5 "packaged Windows build"**: the NSIS installer was
built and the install cycle fully verified on the development machine. Commit `3fe976e`.
Gates: typecheck clean · vitest 283/283 · Playwright 19/19 · production build · `npm run make` ·
`npm run dev` verified clean.

#### Added

- **NSIS installer** — `npm run make` → `release/Astra Setup 0.1.0.exe` (106.55 MB) + `.blockmap`;
  SHA256 `364A483689A1B84D3A8BB31C6636C5B42331DAC0C20FF66E088420AF63A6F5B0`. Fully
  self-contained (Electron bundled; no download step in the install script) — not a web downloader.
- **Install-cycle verification (AC-017, DoD-005)** — silent `/S` per-user install (exit 0) →
  app installed and running (window "Astra", 4 processes, `settings.json` written correctly) →
  **0 outbound TCP connections** across all app processes during boot + render → silent uninstall
  with no residue (folder, Start Menu, registry, desktop shortcut all zero).

#### Changed

- **README Status section** — replaced the stale 15 Oct snapshot with the real state:
  Phase 0 ✅ + Phase 1 ✅, gate numbers, installer cycle row, known debt list.

#### Notes

- `electron-builder.yml` unchanged (NSIS, `oneClick: false`, per-user, `npmRebuild: false`) —
  the slice was build + verify + document only. Installer artifacts stay out of Git
  (distribution is a zip for internal testers; the GitHub Release path is not used for 0.1.x).
- Acceptance "external changes detected" honestly remains half: manual confirmation + write
  conflict resolution belong to Phase 3.

### Phase 1 — project manager & entry-point detection (2026-10-18)

Closed Phase 1 deliverable **#4**: the `index.html` entry page is detected and openable from
the toolbar. Commits `c872992` (+ `dff550f`, + `8319a5b`).
Gates: typecheck clean · vitest 283/283 · Playwright 19/19 · build OK · `npm run dev` clean.

#### Added

- **Pure entry-point detection** (`src/shared/entry-point.ts`) — `detectEntryPoint(entries)`:
  `index.html` → `index.htm`, case-insensitive, files only, root entries only. 9 unit tests.
- **`entryPoint` in the project store** — derived from the root listing (recomputed on open,
  hydrate and fs-event refresh), adding no IPC channel; `openEntryPoint()` opens it through the
  existing read-only path.
- **Entry affordance in the Header** — `Entry: index.html` button, or `No entry page` when a
  project has no entry.
- **Tests** — 9 unit + store/shell/e2e additions (including a `plain-project` fixture).

#### Fixed

- **Explorer wiring never committed** — `23b9f5e` shipped only 7 files; `src/main/*`,
  `src/preload/*`, `shared/ipc` and Header/Sidebar/CodeEditor/AppLayout lived only in the
  working tree for two sessions. Completed by `dff550f` and re-gated (269/269 + 17/17).
  Lesson: gates read the working tree, never the commit — `git show --stat` before vault sync.
- **`.gitignore` patterns ineffective** — three vitest lines had been written UTF-16 by
  PowerShell, making Git treat the file as binary. Rewritten as UTF-8 in `8319a5b`.

### Phase 1 — explorer (2026-10-18)

Closed Phase 1 deliverable **#3**: project-open flow from UI to file tree. Commit `23b9f5e`
(+ `dff550f`). Gates: typecheck clean · vitest 269/269 · Playwright 17/17 · build OK · dev clean.

#### Added

- **Native folder picker** (`pickProjectFolder`) + live Open/Close Project menu items.
- **Project store** — hydrate, open/close, lazy expansion, file selection, fs-events
  (reload on change, keep content on delete, cache pruning, notices).
- **FileTree ARIA** — `role="tree"`, per-directory lazy expansion, text/image icons.
- **Read-only file opening** into the CodeEditor; Sidebar shows the tree or an
  "Open a project folder" invitation; window title = folder name.

### Phase 1 — FS adapter, watcher & project session (2026-10-18)

Closed Phase 1 deliverable **#2**: the scoped filesystem window plus the sync engine's sensor
half. Commit `dd16ace`. Gates: typecheck clean · vitest 252/252 · Playwright 15/15 · build OK ·
dev clean.

#### Added

- **Scoped FS adapter** (`src/main/project-paths.ts`, `src/main/project-fs.ts`) — one canonical
  project root (`realpath`); renderer paths are *normalized into a contract* (absolute, drive
  letters, UNC, `..`, NUL rejected by name — SEC-003, SEC-013); containment checked at the
  nearest existing ancestor; hashes always over bytes on disk; atomic write with `expectedHash`
  guard → `WriteConflictError` (FR-G08); `node_modules`/`.git`/`.astra` ignored (FR-K02).
- **External-change watcher** (`src/main/project-watcher.ts`) — OS events are only wakeups;
  truth comes from rescan snapshot-diff (natural polling fallback); Astra's own writes
  (announced by hash) are swallowed (FR-G06) with a `beginWrite`/`endWrite` window.
- **Project session** (`src/main/project-session.ts`) — one open project (OQ-007); opening
  another replaces it; self-writes announced automatically.
- **7 IPC channels** — `projectOpen/Close/List/ReadFile/WriteFile/GetState` (invoke) +
  `projectFsEvent` (push); single source of truth in `src/shared/ipc.ts`; traversal rejected at
  the boundary (SEC-019).
- **Tests** — 88 new unit tests + `e2e/project.spec.ts` (5) through the real preload.

### Perbaikan: dev server memuat dua instance React (2026-10-17)

Commit `8a45640`. Gates: typecheck clean · vitest 164/164 · Playwright 10/10 · build OK.

#### Fixed

- **Dev server loaded two React generations** — `main.tsx` referenced two optimizer outputs at
  once, so zustand and react-dom imported two React copies → "Invalid hook call" on every boot.
  Fixed by declaring the whole React + zustand graph in `optimizeDeps.include` (with
  `resolve.dedupe` as a safety net). Unit, build and e2e never caught it — all three bypass the
  dev-server path. Lesson: green gates ≠ app runs; "done" requires running the app.
- **Menu flakiness** — `installApplicationMenu()` queued behind `await settings.read()`;
  it needs neither settings nor window and is now installed before anything is awaited.

### Phase 1 — application menu & settings (2026-10-17)

Closed Phase 1 deliverable **"shell Electron (window, menu, settings)"**: built-in menu (FR-A02)
and per-user persistent settings (FR-A05). Commit `c535eb6`.
Gates: typecheck clean · vitest 164/164 · Playwright 10/10 · build OK.

#### Added

- **Application menu** (`src/main/menu.ts`) — File/Edit/View/Help as pure data (unit-testable
  without Electron); features that do not exist yet render **disabled, not hidden**;
  Settings/Exit/About/viewport presets (Ctrl+1/2/3)/panel and preview toggles (Ctrl+P) live;
  Reload/DevTools dev-only.
- **Menu → renderer command bus** over `astra:menu:command`.
- **Settings contract** (`src/shared/settings.ts`) — theme, font size, autosave interval,
  telemetry (off by default, FR-K03), formatting policy (FR-G09), external-resource policy
  (FR-K04); lenient normalization on read, strict validation on update.
- **Persistent settings store** (`src/main/settings-store.ts`) — `userData/settings.json` via the
  Phase 0 atomic write; missing/corrupt file falls back to defaults without blocking startup.
- **Settings surface** — `SettingsDialog` + store; opened from menu, toolbar, `Ctrl+,`, sidebar tab.
- **Dark/light semantic theme** — `--color-fg*` tokens, `[data-theme="light"]` +
  `prefers-color-scheme` for "system"; window background follows the stored theme.

#### Notes

- `role: "help"` is labelled **"Window"** by Windows — caught by e2e, fixed by removing the role.

### Phase 1 — editor shell & visual tree (2026-10-17)

First Phase 1 slice: separated the **visual tree** from the byte-preserving source model and
broke the renderer shell into real editor regions. Commit `d75c817`.
Gates: typecheck clean · vitest 108/108 · Playwright 6/6 · build OK.

#### Added

- **`src/core/model/visual.ts`** — `VisualNode`/`VisualDocument` as a read-only projection over
  `HtmlDocumentModel`: deterministic path-based ids, `parentId` + `depth`, pre-order flat index,
  `editable` flag derived from parser trust (implied & unsupported → read-only), breadcrumb and
  labels. No bytes; never mutates the source model.
- **Editor shell** — `AppLayout` composes Header, Sidebar, Inspector, Canvas, CodeEditor,
  StatusBar; `App.tsx` is a thin mount.

### Phase 0 — synchronization engine spikes (2026-10-16)

`src/core/` filled: byte-preserving source model, HTML/CSS parsers with trust guards, surgical
patch, atomic write (backup + lock + conflict), hardened preview.
Gates: typecheck OK · vitest 92/92 · Playwright 6/6. Commit `6068ba1`.

#### Added

- **Source model** (`src/core/model/source.ts`, `src/core/parsers/{html,css}.ts`) —
  byte-preserving round-trip on the fixture corpus (malformed HTML, foster parenting, comments,
  IE hacks). No bytes lost or reordered.
- **Surgical patch** (`src/core/sync/patch.ts`) — each edit is one small `SourceEdit`;
  `unsupported` nodes are rejected at the last line of defence (FR-G05).
- **Atomic write** (`src/core/sync/atomic-write.ts`) — temp → fsync → rename, backup,
  `WriteConflictError` on hash mismatch, lock serialisation + stale-lock recovery.
- **Hardened preview** — `src/main/preview.ts` and friends: in-memory partition, no preload;
  escape tests prove the preview cannot reach the desktop.
- **Artifacts** — `docs/spikes/phase-0-model-and-addressing.md`,
  `docs/spikes/phase-0-go-no-go.md` (decision **GO**), `fixtures/`, `e2e/sandbox.spec.ts`,
  the `ASTRA_E2E` seam.

#### Fixed

- `changedRegion` made minimal (common prefix/suffix include equal characters).
- E2E seam moved to module scope so `app.evaluate` is not skipped before `whenReady`.

### Migrasi Electron (2026-10-15)

Scaffold moved from **Tauri 2 + Rust** to **Electron + Node** (ADR-001), in place, history
preserved. **Phase 0 prerequisites complete**: repo scaffold ✅ + CI skeleton ✅.
Commits `ca4d4d7`, `129ffa7`, `d452de8`, `1fc6c58`.

#### Changed

- **Desktop framework:** Tauri 2 → **Electron 44** (ADR-001). Operational reason: the
  Rust + MSVC + Windows SDK toolchain (~6.7 GB on C:) had to be rolled back, so
  `tauri dev` could never run.
- **Structure:** 4 layers — `src/main`, `src/preload`, `src/renderer`, `src/core` (pure TS) +
  `src/shared` (dependency-free, shared by all three processes).
- **Testing:** Playwright e2e now drives a **real Electron shell** (`_electron`).
- **Config:** `*.mts` extensions because `"type": "module"` is deliberately absent
  (`sandbox: true` requires a CommonJS preload).
- `docs/PRD.md` + `docs/PRD.id.md` synced from the vault PRDs (Tauri references 85 → 4).

#### Added

- **Window hardening** (PRD §14.4): `nodeIntegration: false`, `contextIsolation: true`,
  `sandbox: true`, `webSecurity: true`; build-time CSP; renderer origin allowlist;
  navigation/window-open denial; IPC payload validation; narrow preload allowlist.
- **`electron-builder.yml`** — NSIS, `npmRebuild: false` ⇒ no `node-gyp`/MSVC/Windows SDK.
- **Unit tests** — 50 tests / 5 files; **e2e** — 4 tests including empirical proof of a
  renderer without Node and an IPC round trip across the sandbox boundary.
- **CI skeleton** (`.github/workflows/ci.yml`) — typecheck → unit → e2e → package (no artifact
  upload) + dependency-audit job (SEC-006, blocking at `--audit-level=critical`).
- **Release workflow** (`release.yml`) — on `v*` tags: NSIS installer + `SHA256SUMS.txt` →
  draft release.
- **CI live on GitHub** — 2 successful runs; **e2e 4/4 on `windows-latest`** ⇒ RISK-005 refuted.

#### Removed

- All of `src-tauri/` (24 files), `public/`, root `index.html`, `vite.config.ts`,
  `tsconfig.node.json`, and every Tauri dependency.

#### Fixed

- **Production CSP never applied** — `String.replace` only replaced the first occurrence and the
  `index.html` comment carried the same token first; now `replaceAll`.
- **`src/preload/index.d.ts` silently dropped by TypeScript** (basename clash with `index.ts`)
  → global `window.astra` declaration moved to `src/renderer/src/env.d.ts`.
- **Asar size 110.81 MB → 1.52 MB** — `!node_modules/**` (the renderer is Vite-bundled).

### Foundation (2026-10-14)

Project foundation: planning (PRD + vault notes) and the **code scaffold**. No app logic.

#### Added

- **PRD Astra** (English + Indonesian) in the project vault.
- **Vault note structure** — `Projact/Astra/` (Documentation, Roadmap, Development, Ideas,
  Changelog, Release, Bugs) + `Astra Index`.
- **Code scaffold** — React 19 + TypeScript + Vite; `zustand`, `@dnd-kit/*`, Monaco,
  `parse5`, `postcss`; Tailwind CSS v4, Vitest + jsdom + Testing Library, Playwright;
  path aliases; `docs/PRD.md` + `docs/PRD.id.md`.
- **Security:** `dompurify ^3.4.17` override (Monaco pinned a vulnerable version).

#### Notes

- All performance targets & estimates are **provisional**.
- The Rust toolchain install was **rolled back** (disk full) before the Electron migration
  made it moot.
