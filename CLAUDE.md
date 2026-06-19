# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

LoopCoach is a real-time golf swing coaching app. It has two independent UI tiers:
- **Web app** — zero-dependency static site (HTML/CSS/JS), deployed via GitHub Pages or Docker
- **iOS app** — native Swift/SwiftUI app in `ios/LoopCoach/`

The UI language is Chinese (Simplified, zh-CN). Coaching cues, labels, and audio output are all in Mandarin.

## Running Locally

There is no build step. The web app is a static site.

```bash
# Standard local dev (no camera on mobile without HTTPS)
python3 -m http.server 5173

# HTTPS dev server (required for camera access on phones)
python3 serve_https.py
```

The HTTPS server generates a self-signed cert (`.loopcoach-cert.pem` / `.loopcoach-key.pem`, both gitignored). Accept the cert warning in browser, then visit `https://<your-local-ip>:5173` on a phone.

**iOS:** Open `ios/LoopCoach/LoopCoach.xcodeproj` in Xcode and run on a device or simulator.

## Deployment

```bash
# Docker + Caddy (auto-HTTPS, recommended for VPS)
docker compose up -d

# Docker + Nginx (manual cert required)
docker build -t loopcoach . && docker run -p 80:80 loopcoach
```

GitHub Pages deploys automatically on push to `main` via `.github/workflows/pages.yml`.

## Architecture — Web App

Everything lives in three files: `index.html` (DOM structure), `styles.css` (dark theme), and `app.js` (~900 lines, no modules, no bundler). All logic runs in `app.js` against a single global `state` object.

**`state` object** is the single source of truth. It holds:
- Video source type (`camera`, `file`, `demo`)
- Motion baseline (calibrated quiet-state pose)
- Active swing window (samples, energy, spread, timestamps)
- Session stats (swing count, tempo, consistency, best tempo)
- Audio/speech state
- Refs to all DOM elements

**Analysis loop:** `beginAnalysis()` starts a `requestAnimationFrame` loop → `analyzeFrame()` → `analyzeImage()`.

**Motion analysis pipeline** (no ML required by default):
1. `analyzeImage()` — pixel-level RGB frame diff (threshold 34), energy = % changed pixels, sampled every 8px
2. `smoothSamples()` — 90-sample rolling window, 8-frame moving average
3. `updateBaseline()` — exponential moving average (α=0.06) of quiet-state
4. Optional: `getPoseSample()` — MediaPipe PoseLandmarker loaded from CDN (shoulders, hips, wrists, head, knees)

**Swing detection state machine** (`classifySwing()`):
- `armed` → triggers when energy > 16 AND spread > 0.14
- `detecting` → ends when energy drops below 0.45× config threshold OR timeout (5.5s)
- `finishSwing()` validates: duration 0.8–5.5s, peakEnergy > 14, spread > 0.28; then computes tempo/stability/range scores

**Coaching engine** (`chooseCue()`):
- Rule-based selector with 11+ heuristics (tempo drift, lateral sway, head lift, wrist range, shoulder-hip coil, vertical movement)
- Three strictness levels controlling cooldown: `少说` (7s), `平衡` (4.8s), `严格` (3s)
- Cues are only spoken after a full validated swing

**Audio:** Web Speech API with Chinese voice selection (prefers Mandarin). Fallback tone generation if speech is blocked. iOS Safari requires an audio context unlock on user gesture and a 2.5s keep-alive timer to prevent suspend.

## Architecture — iOS App

MVVM pattern with SwiftUI:

| File | Role |
|------|------|
| `LoopCoachApp.swift` | `@main` entry, launches `ContentView` |
| `ContentView.swift` | UI layout (header, camera preview, controls, stats, cue log) |
| `CameraCoachViewModel.swift` | Observable state + motion analysis (mirrors web logic) |
| `CameraPreview.swift` | `AVCaptureVideoPreviewLayer` UIKit wrapper |
| `SpeechCoach.swift` | `AVSpeechSynthesizer` with audio routing detection (headphones vs speaker) |
| `CoachModels.swift` | Data types: `CoachCue`, `MotionSample`, `SwingWindow` |

Frame processing runs on `DispatchQueue(label: "loopcoach.camera")`. The motion analysis and swing detection logic is a direct port of the web app.

## Key Constraints

- **HTTPS is required** for `getUserMedia` (camera). Any feature touching camera access must be tested over HTTPS, not plain HTTP.
- **No npm, no pip, no build step** for the web app. Don't introduce a bundler or package manager unless the feature genuinely requires it.
- **MediaPipe is optional** and loaded from CDN — the app works without pose estimation. Keep the fallback path functional.
- **iOS and web are independent codebases** — changes to coaching logic in `app.js` should be manually mirrored to `CameraCoachViewModel.swift` if parity is needed.
