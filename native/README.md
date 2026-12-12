# Oh My RTSP Native Launcher

Native Windows launcher for the local Oh My RTSP web app.

## What it does
- Starts the bundled local server (`server.cjs`) on `http://localhost:3100` (default)
- Waits for `/api/health`
- Opens the app in Edge/Chrome app mode
- Sits in the system tray (Open / Exit)
- Shuts down the server when the app window closes or Exit is chosen

## Build
From the repo root:

```powershell
npm run build
node native/build.mjs
```

Outputs in `native/`:
- `server.cjs` (bundled production server)
- `icon.png`, `oh-my-rtsp.ico`
- `OhMyRTSP.exe`

## Notes
- Requires Node.js installed (`node.exe` in PATH) to run the server.
- FFmpeg must be installed/in PATH for RTSP relay streaming (`/ws/rtsp`), same as the web app.
- The launcher expects `dist/` next to the executable (or in the parent folder when running from `native/`).
- Default port is `3100` (separate from SerialRouter's `3000`). Override with `OHMYRTSP_PORT` or `PORT` env var.
