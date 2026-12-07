<div align="center">

<h1>
  <img src="docs/logo.svg" alt="Oh My RTSP Icon" width="32" align="absmiddle" />
  &nbsp;Oh My RTSP
</h1>

**Retro-styled multi-camera RTSP, WebRTC, HLS, MJPEG, and Seeed Studio reCamera AI WebSocket monitor with an integrated Node.js + FFmpeg fMP4 relay.**

<p>
  <img src="https://img.shields.io/badge/React-19-E5A632?style=for-the-badge&logo=react&logoColor=4C2215&labelColor=F2EAC5" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5%2F7-E03C30?style=for-the-badge&logo=typescript&logoColor=FAF5DC&labelColor=4C2215" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-Express%20%2B%20WS-4C2215?style=for-the-badge&logo=node.js&logoColor=F2EAC5&labelColor=E5A632" alt="Node.js Express" />
  <img src="https://img.shields.io/badge/FFmpeg-fMP4%20Relay-981D26?style=for-the-badge&logo=ffmpeg&logoColor=FAF5DC&labelColor=4C2215" alt="FFmpeg fMP4" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-v4-E5A632?style=for-the-badge&logo=tailwindcss&logoColor=4C2215&labelColor=F2EAC5" alt="Tailwind CSS v4" />
  <img src="https://img.shields.io/badge/License-Apache--2.0-4C2215?style=for-the-badge&labelColor=F2EAC5" alt="Apache-2.0 License" />
</p>

<br />

<img src="docs/preview.png" alt="Oh My RTSP Multi-Camera Monitor Preview" width="100%" />

</div>

---

## Overview

**Oh My RTSP** lets you monitor raw `rtsp://` and `rtsps://` IP cameras and **Seeed Studio reCamera** Node-RED AI WebSocket streams (`ws://<ip>:8090`) directly inside your web browser alongside WebRTC WHEP, HLS (`.m3u8`), WebSocket MSE, MJPEG, local webcams, and a built-in 30fps SMPTE diagnostic test signal—wrapped in a tactile warm-cream and dark-espresso retro studio interface.

### Key Capabilities

- **Integrated RTSP-to-MSE Relay**: Streams raw `rtsp://` cameras over WebSocket fragmented MP4 (`/ws/rtsp`) powered by FFmpeg (`frag_every_frame` zero-hold muxing, atomic `moof+mdat` box framing, keyframe-aligned startup, and automatic `libx264` ultrafast zerolatency fallback for H.265/HEVC or MJPEG).
- **Seeed Studio reCamera AI (`ws://...:8090`)**: Connects directly to reCamera Node-RED SSCMA preview WebSockets, decoding base64 JPEG frames and compositing live AI overlays (bounding boxes, track IDs, classification bars, segmentation polygons, lines, and COCO-17 pose skeletons) onto Canvas/Video.
- **Multi-Protocol Engine**: Supports integrated backend relay, **Seeed reCamera WS**, **WebRTC WHEP**, **go2rtc** (WebRTC & MSE), **MediaMTX** (WHEP & HLS), **HLS (`hls.js`)**, **HTTP MJPEG**, **Webcam (`getUserMedia`)**, and **SMPTE 30fps Canvas Test Signal**.
- **Operator Multi-Grid Workspace**: Switch seamlessly between `1x1`, `2x2`, `3x3`, and `4x4` monitor grids with one-click tile maximization, **Digital PTZ** (mouse wheel zoom + drag pan), **PNG/JPEG snapshot capture**, and client-side **WebM video recording**.
- **Live RTSP Probe & SDP Inspector**: Executes real TCP `RTSP OPTIONS` and `DESCRIBE` handshakes (supporting Basic & MD5 Digest authentication) via `POST /api/rtsp/probe` and inspects browser WebCodecs / WebRTC hardware decode capabilities.
- **Gateway YAML Configurator & Local Persistence**: Auto-generates ready-to-run `go2rtc.yaml` and `mediamtx.yml` configs from your camera directory, stores profiles in `localStorage`, and supports JSON backup import/export with Indonesian & English UI support.

---

## Project Structure

```text
oh-my-rtsp/
├── docs/
│   ├── architecture.svg         # System architecture diagram
│   ├── logo.svg                 # Retro camera emblem
│   └── preview.png              # Application showcase banner
├── src/
│   ├── components/
│   │   ├── CameraModal.tsx      # Add/edit camera form dialog
│   │   ├── CameraTile.tsx       # Video tile, digital PTZ, snapshot & WebM recorder
│   │   ├── GatewayHelperView.tsx# Backend health & go2rtc / MediaMTX YAML generator
│   │   ├── SdpInspectorView.tsx # Live RTSP TCP probe & RFC 4566 SDP / WebCodecs inspector
│   │   └── SettingsView.tsx     # Language, snapshot format, STUN & JSON backup/restore
│   ├── types/
│   │   └── stream.ts            # Shared camera, gateway, layout, and SDP TypeScript types
│   ├── utils/
│   │   ├── i18n.ts              # Bilingual copy dictionary (Indonesian & English)
│   │   ├── rtspParser.ts        # RTSP, reCamera WS & RFC 4566 SDP parser
│   │   └── streamEngines.ts     # MSE, reCamera AI WS, WHEP, HLS.js, Webcam & Canvas engines
│   ├── App.tsx                  # Main workspace shell, sidebar directory & multi-grid state
│   ├── index.css                # Tailwind v4 theme variables & custom retro scrollbars
│   └── main.tsx                 # React 19 entry point
├── server.ts                    # Express HTTP server, RTSP TCP probe & WS FFmpeg fMP4 relay
├── index.html                   # HTML shell, Google Fonts & OpenGraph metadata
├── metadata.json                # AI Studio applet metadata
├── package.json                 # Dependencies and dev/build/start scripts
├── tsconfig.json                # TypeScript compiler configuration
└── vite.config.ts               # Vite bundler & Tailwind CSS v4 plugin setup
```

---

## Apps System Architecture

<img src="docs/architecture.svg" alt="Oh My RTSP System Architecture" width="100%" />

### Streaming & Control Data Flow

1. **Integrated RTSP Relay (`WS /ws/rtsp`)**:
   - Validates `rtsp://` / `rtsps://` targets and blocks unspecified or link-local metadata ranges (`169.254.0.0/16`, `0.0.0.0`).
   - Probes `ffmpeg -h demuxer=rtsp` at startup to automatically pick `-stimeout` (FFmpeg 4.x) or `-timeout` (FFmpeg 5.0+), then spawns `ffmpeg` without shell interpolation (`shell: false`) outputting fragmented MP4 (`empty_moov+default_base_moof+frag_every_frame` with `-avoid_negative_ts make_zero`).
   - Inspects the `avcC` atom in the initialization segment to emit exact RFC 6381 MIME strings (`video/mp4; codecs="avc1.PPCCLL"`) to the browser `MediaSource` buffer, frames atomic `moof+mdat` fragments, and skips leading undecodable P-frames before the first IDR keyframe.
   - Automatically falls back to UDP if an embedded RTSP server rejects TCP (`461 Unsupported Transport`), and falls back once from `-c:v copy` to `libx264` ultrafast zerolatency transcoding if the upstream stream fails before `moov` emission.
2. **Seeed Studio reCamera AI Stream (`ws://<ip>:8090` / `recamera://`)**:
   - Connects directly from the browser to reCamera's Node-RED SSCMA WebSocket preview endpoint (supporting both text and binary UTF-8 JSON payloads).
   - Decodes base64 JPEG frames off-thread via `createImageBitmap`, renders real-time AI overlays (`boxes`, `tracks`, `classes`, `segments`, `lines`, and COCO-17 `keypoints`) onto an offscreen canvas, and pipes `canvas.captureStream(30)` into `<video>` for unified PTZ, Snapshot, and WebM recording.
   - Use `http://localhost:3000` when connecting directly to LAN `ws://...:8090` cameras (browsers block insecure `ws://` LAN sockets from `https://` pages).
3. **Live RTSP Probe (`POST /api/rtsp/probe`)**:
   - Opens a raw Node.js TCP socket to the camera host/port, sends `OPTIONS` and `DESCRIBE`, handles `401 Unauthorized` retries (Basic & MD5 Digest auth), and returns the raw SDP payload to the SDP Inspector view.
4. **Direct Edge Bypass (`WebRTC WHEP` / `HLS.js` / `MJPEG` / `Local`)**:
   - Non-RTSP or externally bridged streams connect directly from the browser using `RTCPeerConnection`, `hls.js`, native `<img>` streams, `navigator.mediaDevices.getUserMedia`, or an offscreen 30fps `HTMLCanvasElement` generator.
5. **Health & Capacity (`GET /api/health`)**:
   - Reports FFmpeg binary readiness and tracks active concurrent WebSocket relays (capped at `16` streams by default).

---

## Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend UI** | React 19, TypeScript, Tailwind CSS v4, Lucide Icons | Multi-grid dashboard, retro UI components, digital PTZ |
| **Media Playback** | MSE (`MediaSource`), `Canvas 2D` + `createImageBitmap`, `hls.js`, WebRTC, `MediaRecorder` | Low-latency fMP4 & reCamera AI JPEG decoding, snapshots, WebM recording |
| **Backend Server** | Node.js 22+, Express 4, `ws` (WebSocketServer), `tsx` | Static/Vite serving, REST API, atomic WebSocket fMP4 relay |
| **Media Transmuxing** | FFmpeg (`copy` / `frag_every_frame`, UDP/TCP & `libx264` fallback) | RTSP ingestion and low-latency fragmented MP4 packaging |
| **Build Tooling** | Vite 8, `@tailwindcss/vite`, TypeScript (`tsc --noEmit`) | Fast bundling, type checking, production asset build |

---

## How to Build

### Prerequisites

- **Node.js** `v20+` (recommended `v22+` with native TypeScript execution for `npm start`)
- **FFmpeg** installed and available in system `PATH` (required for direct `rtsp://` streaming via `/ws/rtsp`)

Verify FFmpeg availability:

```bash
ffmpeg -version
```

### Install & Run Development Server

```bash
# 1. Install dependencies
npm install

# 2. Copy environment template if needed
cp .env.example .env

# 3. Start full-stack dev server (Express + WebSocket + Vite middleware on port 3000)
npm run dev
```

Open `http://localhost:3000` in your browser.

### Typecheck & Production Build

```bash
# Run TypeScript compiler checks
npm run lint

# Build client assets into dist/
npm run build

# Start production server on port 3000
NODE_ENV=production npm start
```

---

## How to Deploy

### Option 1: Docker Container (Recommended)

A single container includes Node.js, FFmpeg, and the compiled Vite bundle on port `3000`:

```dockerfile
FROM node:22-alpine

RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY package.json ./
RUN npm install

COPY . .
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3000

CMD ["npm", "start"]
```

Build and run with LAN access for local IP cameras:

```bash
docker build -t oh-my-rtsp .
docker run -d \
  --name oh-my-rtsp \
  -p 3000:3000 \
  --restart unless-stopped \
  oh-my-rtsp
```

### Option 2: Bare-Metal Linux / VM (systemd or PM2)

1. Install Node.js `22+` and `ffmpeg` (`sudo apt install -y ffmpeg`).
2. Clone the repository, run `npm install && npm run build`.
3. Run under `NODE_ENV=production node server.ts` via PM2 or `systemd`:

```bash
pm2 start server.ts --name oh-my-rtsp --interpreter node --env production
```

### Option 3: Reverse Proxy (Nginx / Caddy)

Ensure WebSocket upgrade headers are forwarded for `/ws/rtsp` and `/api/*`:

```nginx
server {
    listen 80;
    server_name rtsp.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
    }
}
```

> **Tip for Cloud Deployments:** If deploying **Oh My RTSP** on a public cloud server while your cameras reside on a private office/home LAN, expose the cameras via VPN/WireGuard or run a local `go2rtc` / `MediaMTX` gateway on the LAN and generate its config from the app's **Gateway** tab.
