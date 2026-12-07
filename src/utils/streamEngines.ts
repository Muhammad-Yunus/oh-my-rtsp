import Hls from 'hls.js';
import { GatewaySettings, StreamTelemetry } from '../types/stream';

export interface StreamSession {
  cleanup: () => void;
}

export interface EngineCallbacks {
  onTelemetry: (patch: Partial<StreamTelemetry>) => void;
  onMediaStream?: (stream: MediaStream) => void;
}

export function createInitialTelemetry(): StreamTelemetry {
  return {
    status: 'idle',
    width: 0,
    height: 0,
    fps: 0,
    bitrateKbps: null,
    latencyMs: null,
    codec: null,
    droppedFrames: 0,
    errorMessage: null,
    resolvedUrl: null,
    activeProtocol: null,
  };
}

/**
 * Connects to a WebRTC WHEP or go2rtc WebRTC HTTP signaling endpoint directly from the browser.
 */
export function connectWebRtcWhep(
  endpointUrl: string,
  videoEl: HTMLVideoElement,
  gateway: GatewaySettings,
  cb: EngineCallbacks
): StreamSession {
  let closed = false;
  let statsTimer: number | null = null;
  let lastBytesReceived = 0;
  let lastTimestamp = 0;

  const pc = new RTCPeerConnection({
    iceServers: gateway.stunServer
      ? [{ urls: gateway.stunServer }]
      : [{ urls: 'stun:stun.l.google.com:19302' }],
  });

  const mediaStream = new MediaStream();
  videoEl.srcObject = mediaStream;

  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.addTransceiver('audio', { direction: 'recvonly' });

  pc.ontrack = (event) => {
    if (closed) return;
    mediaStream.addTrack(event.track);
    if (event.streams && event.streams[0]) {
      videoEl.srcObject = event.streams[0];
      cb.onMediaStream?.(event.streams[0]);
    } else {
      videoEl.srcObject = mediaStream;
      cb.onMediaStream?.(mediaStream);
    }
    videoEl.play().catch(() => {
      // Autoplay might wait for user mute interaction
    });
  };

  pc.onconnectionstatechange = () => {
    if (closed) return;
    if (pc.connectionState === 'connected') {
      cb.onTelemetry({ status: 'live', errorMessage: null });
    } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
      cb.onTelemetry({
        status: 'error',
        errorMessage: `WebRTC ${pc.connectionState}: periksa endpoint atau firewall ICE/UDP`,
      });
    }
  };

  const startNegotiation = async () => {
    try {
      cb.onTelemetry({
        status: 'connecting',
        errorMessage: null,
        resolvedUrl: endpointUrl,
        activeProtocol: 'WebRTC',
      });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      // Wait briefly for ICE candidates (max 1.2s so LAN connections feel instant)
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === 'complete') {
          resolve();
          return;
        }
        const timeout = window.setTimeout(() => resolve(), 1200);
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') {
            window.clearTimeout(timeout);
            resolve();
          }
        };
      });

      if (closed) return;

      const localSdp = pc.localDescription?.sdp || offer.sdp || '';
      const response = await fetch(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/sdp',
        },
        body: localSdp,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`HTTP ${response.status} ${response.statusText}${text ? ` — ${text.slice(0, 120)}` : ''}`);
      }

      const answerSdp = await response.text();
      if (closed) return;

      await pc.setRemoteDescription({
        type: 'answer',
        sdp: answerSdp,
      });

      cb.onTelemetry({ status: 'live', errorMessage: null });

      statsTimer = window.setInterval(async () => {
        if (closed) return;
        try {
          const stats = await pc.getStats();
          let fps = 0;
          let width = videoEl.videoWidth || 0;
          let height = videoEl.videoHeight || 0;
          let bitrateKbps: number | null = null;
          let latencyMs: number | null = null;
          let codec: string | null = null;
          let droppedFrames = 0;

          const codecMap = new Map<string, string>();
          stats.forEach((report) => {
            if (report.type === 'codec' && report.mimeType) {
              codecMap.set(report.id, report.mimeType.replace('video/', '').toUpperCase());
            }
          });

          stats.forEach((report) => {
            if (report.type === 'inbound-rtp' && report.kind === 'video') {
              if (typeof report.framesPerSecond === 'number') {
                fps = Math.round(report.framesPerSecond * 10) / 10;
              }
              if (typeof report.frameWidth === 'number' && report.frameWidth > 0) {
                width = report.frameWidth;
              }
              if (typeof report.frameHeight === 'number' && report.frameHeight > 0) {
                height = report.frameHeight;
              }
              if (typeof report.framesDropped === 'number') {
                droppedFrames = report.framesDropped;
              }
              if (report.codecId && codecMap.has(report.codecId)) {
                codec = codecMap.get(report.codecId) || null;
              }
              if (typeof report.jitter === 'number') {
                latencyMs = Math.round(report.jitter * 1000);
              }
              if (typeof report.bytesReceived === 'number' && typeof report.timestamp === 'number') {
                if (lastTimestamp > 0 && report.timestamp > lastTimestamp) {
                  const dtSec = (report.timestamp - lastTimestamp) / 1000;
                  const deltaBytes = report.bytesReceived - lastBytesReceived;
                  if (dtSec > 0 && deltaBytes >= 0) {
                    bitrateKbps = Math.round((deltaBytes * 8) / dtSec / 1000);
                  }
                }
                lastBytesReceived = report.bytesReceived;
                lastTimestamp = report.timestamp;
              }
            }
            if (report.type === 'candidate-pair' && report.state === 'succeeded' && typeof report.currentRoundTripTime === 'number') {
              latencyMs = Math.round(report.currentRoundTripTime * 1000);
            }
          });

          cb.onTelemetry({
            width,
            height,
            fps,
            bitrateKbps,
            latencyMs,
            codec,
            droppedFrames,
          });
        } catch {
          // Ignore transient getStats error during teardown
        }
      }, 1000);
    } catch (err) {
      if (closed) return;
      const msg = err instanceof Error ? err.message : 'Gagal negosiasi WebRTC';
      cb.onTelemetry({
        status: 'error',
        errorMessage: msg.includes('Failed to fetch')
          ? `Tidak dapat menjangkau endpoint WebRTC (${endpointUrl}). Pastikan gateway aktif & mengizinkan CORS.`
          : msg,
      });
    }
  };

  startNegotiation();

  return {
    cleanup: () => {
      closed = true;
      if (statsTimer !== null) window.clearInterval(statsTimer);
      pc.close();
      videoEl.srcObject = null;
    },
  };
}

/**
 * Connects to a WebSocket fMP4 / MSE stream (compatible with go2rtc /api/ws?src=... and raw fMP4 WS streams).
 */
export function connectWsMse(
  wsUrl: string,
  videoEl: HTMLVideoElement,
  cb: EngineCallbacks
): StreamSession {
  let closed = false;
  let ws: WebSocket | null = null;
  let mediaSource: MediaSource | null = null;
  let sourceBuffer: SourceBuffer | null = null;
  let objectUrl: string | null = null;
  let statsTimer: number | null = null;
  let liveSyncTimer: number | null = null;
  let bytesInWindow = 0;
  let receivedError = false;
  const queue: Uint8Array[] = [];

  cb.onTelemetry({
    status: 'connecting',
    errorMessage: null,
    resolvedUrl: wsUrl,
    activeProtocol: wsUrl.includes('/ws/rtsp') ? 'RTSP Relay' : 'WS / MSE',
  });

  if (typeof MediaSource === 'undefined') {
    cb.onTelemetry({
      status: 'error',
      errorMessage: 'Browser ini tidak mendukung MediaSource Extensions (MSE).',
    });
    return { cleanup: () => {} };
  }

  const syncLiveEdge = () => {
    if (closed || !sourceBuffer || sourceBuffer.updating) return;
    if (sourceBuffer.buffered.length === 0) return;

    const lastIdx = sourceBuffer.buffered.length - 1;
    const latestStart = sourceBuffer.buffered.start(lastIdx);
    const latestEnd = sourceBuffer.buffered.end(lastIdx);

    // Jump immediately into the latest buffered range if stuck before start (e.g. skipped leading P-frames) or inside a gap
    if (videoEl.currentTime < latestStart - 0.04 || videoEl.currentTime > latestEnd + 0.1) {
      videoEl.currentTime = Math.max(latestStart, latestEnd - 0.12);
      if (videoEl.playbackRate !== 1) videoEl.playbackRate = 1;
      if (videoEl.paused) videoEl.play().catch(() => {});
      return;
    }

    if (videoEl.paused) {
      if (videoEl.readyState >= 2) {
        videoEl.play().catch(() => {});
      }
      return;
    }

    if (videoEl.readyState < 2) {
      return;
    }

    const lag = latestEnd - videoEl.currentTime;
    if (lag > 2.2) {
      videoEl.currentTime = Math.max(latestStart, latestEnd - 0.18);
      if (videoEl.playbackRate !== 1) videoEl.playbackRate = 1;
    } else if (lag > 0.55) {
      if (videoEl.playbackRate !== 1.35) videoEl.playbackRate = 1.35;
    } else if (lag > 0.25) {
      if (videoEl.playbackRate !== 1.12) videoEl.playbackRate = 1.12;
    } else if (videoEl.playbackRate !== 1) {
      videoEl.playbackRate = 1;
    }
  };

  const handleCanPlay = () => {
    if (closed) return;
    syncLiveEdge();
    if (videoEl.paused) {
      videoEl.play().catch(() => {});
    }
  };
  videoEl.addEventListener('canplay', handleCanPlay);

  const flushQueue = () => {
    if (closed || !sourceBuffer || sourceBuffer.updating || queue.length === 0) return;
    if (!mediaSource || mediaSource.readyState !== 'open') return;
    try {
      const batch = queue.splice(0, queue.length);
      let totalBytes = 0;
      for (const item of batch) totalBytes += item.byteLength;
      if (totalBytes === 0) return;

      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const item of batch) {
        merged.set(item, offset);
        offset += item.byteLength;
      }
      sourceBuffer.appendBuffer(merged);
    } catch {
      // Buffer full or transient decode error
    }
  };

  const attachSourceBuffer = (mimeCodec: string) => {
    if (!mediaSource || mediaSource.readyState !== 'open' || sourceBuffer) return;
    const candidate = MediaSource.isTypeSupported(mimeCodec)
      ? mimeCodec
      : 'video/mp4; codecs="avc1.640029"';

    if (!MediaSource.isTypeSupported(candidate)) {
      cb.onTelemetry({
        status: 'error',
        errorMessage: `Codec MSE tidak didukung browser: ${mimeCodec}`,
      });
      return;
    }

    sourceBuffer = mediaSource.addSourceBuffer(candidate);
    sourceBuffer.mode = 'segments';
    sourceBuffer.addEventListener('updateend', () => {
      if (closed || !sourceBuffer) return;
      if (sourceBuffer.buffered.length > 0 && !sourceBuffer.updating) {
        const start0 = sourceBuffer.buffered.start(0);
        const endLast = sourceBuffer.buffered.end(sourceBuffer.buffered.length - 1);
        // Keep last 6s so multi-second GOP IDR keyframes are never evicted mid-decode
        if (endLast - start0 > 14) {
          try {
            sourceBuffer.remove(start0, endLast - 6);
            return;
          } catch {
            // ignore
          }
        }
        syncLiveEdge();
      }
      flushQueue();
    });

    cb.onTelemetry({
      status: 'live',
      codec: candidate.includes('avc1') ? 'H264' : candidate.includes('hev1') || candidate.includes('hvc1') ? 'H265' : 'fMP4',
      errorMessage: null,
    });
    videoEl.play().catch(() => {});
  };

  mediaSource = new MediaSource();
  objectUrl = URL.createObjectURL(mediaSource);
  videoEl.src = objectUrl;

  const isWsRelay = wsUrl.includes('/ws/rtsp');

  mediaSource.addEventListener('sourceopen', () => {
    if (closed) return;
    try {
      ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        if (closed || !ws) return;
        // Request go2rtc MSE stream negotiation; ignored safely by raw WS fMP4 relays
        ws.send(JSON.stringify({ type: 'mse', value: 'avc1.640029,avc1.42E01E,mp4a.40.2,opus' }));
      };

      ws.onmessage = (event) => {
        if (closed) return;
        if (typeof event.data === 'string') {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'mse' && typeof msg.value === 'string') {
              attachSourceBuffer(msg.value);
              flushQueue();
            } else if (msg.type === 'error' && msg.value) {
              receivedError = true;
              cb.onTelemetry({ status: 'error', errorMessage: String(msg.value) });
            }
          } catch {
            // Non-JSON text frame
          }
          return;
        }

        if (event.data instanceof ArrayBuffer) {
          const bytes = new Uint8Array(event.data);
          bytesInWindow += bytes.byteLength;
          if (!sourceBuffer && !isWsRelay) {
            attachSourceBuffer('video/mp4; codecs="avc1.640029"');
          }
          queue.push(bytes);
          flushQueue();
        }
      };

      ws.onerror = () => {
        if (closed || receivedError) return;
        receivedError = true;
        cb.onTelemetry({
          status: 'error',
          errorMessage: `Koneksi WebSocket gagal (${wsUrl}). Pastikan server backend atau gateway aktif.`,
        });
      };

      ws.onclose = (ev) => {
        if (closed || receivedError) return;
        if (ev.code !== 1000) {
          cb.onTelemetry({
            status: 'error',
            errorMessage: `WebSocket tertutup (kode ${ev.code}).`,
          });
        }
      };
    } catch (err) {
      cb.onTelemetry({
        status: 'error',
        errorMessage: err instanceof Error ? err.message : 'Gagal membuka WebSocket MSE',
      });
    }
  });

  liveSyncTimer = window.setInterval(() => {
    syncLiveEdge();
  }, 200);

  let prevDecoded = 0;
  let zeroFrameSeconds = 0;
  statsTimer = window.setInterval(() => {
    if (closed) return;
    const quality = videoEl.getVideoPlaybackQuality?.();
    const totalFrames = quality?.totalVideoFrames ?? 0;
    const droppedFrames = quality?.droppedVideoFrames ?? 0;
    const fps = prevDecoded > 0 ? Math.max(0, totalFrames - prevDecoded) : 0;
    prevDecoded = totalFrames;

    const bitrateKbps = Math.round((bytesInWindow * 8) / 1000);
    bytesInWindow = 0;

    let latencyMs: number | null = null;
    if (sourceBuffer && sourceBuffer.buffered.length > 0) {
      const lastIdx = sourceBuffer.buffered.length - 1;
      const latestStart = sourceBuffer.buffered.start(lastIdx);
      const latestEnd = sourceBuffer.buffered.end(lastIdx);
      latencyMs = Math.max(0, Math.round((latestEnd - videoEl.currentTime) * 1000));

      const hasUnplayedAhead =
        latestEnd - videoEl.currentTime > 0.45 || videoEl.currentTime < latestStart - 0.04;

      if (fps === 0 && !sourceBuffer.updating && hasUnplayedAhead) {
        zeroFrameSeconds++;
        if (zeroFrameSeconds >= 2) {
          zeroFrameSeconds = 0;
          videoEl.currentTime = Math.max(latestStart, latestEnd - 0.12);
          videoEl.play().catch(() => {});
        }
      } else {
        zeroFrameSeconds = 0;
      }
    }

    cb.onTelemetry({
      width: videoEl.videoWidth || 0,
      height: videoEl.videoHeight || 0,
      fps,
      bitrateKbps: bitrateKbps > 0 ? bitrateKbps : null,
      latencyMs,
      droppedFrames,
    });
  }, 1000);

  return {
    cleanup: () => {
      closed = true;
      videoEl.removeEventListener('canplay', handleCanPlay);
      if (liveSyncTimer !== null) window.clearInterval(liveSyncTimer);
      if (statsTimer !== null) window.clearInterval(statsTimer);
      if (ws && ws.readyState < WebSocket.CLOSING) {
        ws.close(1000);
      }
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
      videoEl.playbackRate = 1;
      videoEl.removeAttribute('src');
      videoEl.load();
    },
  };
}

/**
 * Connects to an HLS (.m3u8) live stream using hls.js or native Safari HLS.
 */
export function connectHls(
  hlsUrl: string,
  videoEl: HTMLVideoElement,
  cb: EngineCallbacks
): StreamSession {
  let closed = false;
  let hls: Hls | null = null;
  let statsTimer: number | null = null;

  cb.onTelemetry({
    status: 'connecting',
    errorMessage: null,
    resolvedUrl: hlsUrl,
    activeProtocol: 'HLS',
  });

  if (Hls.isSupported()) {
    hls = new Hls({
      lowLatencyMode: true,
      enableWorker: true,
      liveSyncDurationCount: 2,
      liveMaxLatencyDurationCount: 5,
    });

    hls.loadSource(hlsUrl);
    hls.attachMedia(videoEl);

    hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
      if (closed) return;
      const firstLevel = data.levels?.[0];
      cb.onTelemetry({
        status: 'live',
        codec: firstLevel?.videoCodec || 'H264',
        errorMessage: null,
      });
      videoEl.play().catch(() => {});
    });

    hls.on(Hls.Events.FRAG_LOADED, (_e, data) => {
      if (closed) return;
      const stats = data.frag.stats;
      const duration = data.frag.duration || 1;
      const bytes = stats?.total || 0;
      const bitrateKbps = bytes > 0 ? Math.round((bytes * 8) / duration / 1000) : null;
      cb.onTelemetry({
        status: 'live',
        bitrateKbps,
      });
    });

    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (closed) return;
      if (data.fatal) {
        cb.onTelemetry({
          status: 'error',
          errorMessage: `HLS error (${data.details}): pastikan URL .m3u8 valid & mendukung CORS.`,
        });
      }
    });
  } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
    videoEl.src = hlsUrl;
    videoEl.onloadedmetadata = () => {
      if (closed) return;
      cb.onTelemetry({ status: 'live', codec: 'HLS Native', errorMessage: null });
      videoEl.play().catch(() => {});
    };
    videoEl.onerror = () => {
      if (closed) return;
      cb.onTelemetry({ status: 'error', errorMessage: 'Gagal memuat stream HLS native.' });
    };
  } else {
    cb.onTelemetry({ status: 'error', errorMessage: 'HLS tidak didukung di browser ini.' });
  }

  let prevFrames = 0;
  statsTimer = window.setInterval(() => {
    if (closed) return;
    const q = videoEl.getVideoPlaybackQuality?.();
    const total = q?.totalVideoFrames ?? 0;
    const dropped = q?.droppedVideoFrames ?? 0;
    const fps = prevFrames > 0 ? Math.max(0, total - prevFrames) : 0;
    prevFrames = total;

    cb.onTelemetry({
      width: videoEl.videoWidth || 0,
      height: videoEl.videoHeight || 0,
      fps,
      droppedFrames: dropped,
    });
  }, 1000);

  return {
    cleanup: () => {
      closed = true;
      if (statsTimer !== null) window.clearInterval(statsTimer);
      if (hls) {
        hls.destroy();
      }
      videoEl.removeAttribute('src');
      videoEl.load();
    },
  };
}

/**
 * Connects to the user's local camera via WebRTC getUserMedia (100% browser-only).
 */
export function connectWebcam(
  videoEl: HTMLVideoElement,
  cb: EngineCallbacks
): StreamSession {
  let closed = false;
  let stream: MediaStream | null = null;
  let statsTimer: number | null = null;

  cb.onTelemetry({
    status: 'connecting',
    errorMessage: null,
    resolvedUrl: 'local://webcam',
    activeProtocol: 'Webcam',
  });

  if (!navigator.mediaDevices?.getUserMedia) {
    cb.onTelemetry({
      status: 'error',
      errorMessage: 'API kamera (getUserMedia) tidak tersedia di konteks browser ini.',
    });
    return { cleanup: () => {} };
  }

  navigator.mediaDevices
    .getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
    .then((media) => {
      if (closed) {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = media;
      videoEl.srcObject = media;
      cb.onMediaStream?.(media);
      const track = media.getVideoTracks()[0];
      const settings = track?.getSettings();
      cb.onTelemetry({
        status: 'live',
        width: settings?.width || 0,
        height: settings?.height || 0,
        fps: settings?.frameRate ? Math.round(settings.frameRate) : 30,
        codec: 'LOCAL RAW',
        errorMessage: null,
      });
      videoEl.play().catch(() => {});
    })
    .catch((err) => {
      if (closed) return;
      cb.onTelemetry({
        status: 'error',
        errorMessage: `Izin kamera ditolak atau perangkat tidak ditemukan (${err?.message || 'Error'}).`,
      });
    });

  statsTimer = window.setInterval(() => {
    if (closed) return;
    if (videoEl.videoWidth > 0) {
      cb.onTelemetry({
        width: videoEl.videoWidth,
        height: videoEl.videoHeight,
      });
    }
  }, 1000);

  return {
    cleanup: () => {
      closed = true;
      if (statsTimer !== null) window.clearInterval(statsTimer);
      stream?.getTracks().forEach((t) => t.stop());
      videoEl.srcObject = null;
    },
  };
}

/**
 * Generates a live 30fps SMPTE-style diagnostic test pattern inside the browser via Canvas + captureStream.
 */
export function connectTestPattern(
  videoEl: HTMLVideoElement,
  label: string,
  cb: EngineCallbacks
): StreamSession {
  let closed = false;
  let rafId = 0;
  let frameCount = 0;

  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');

  const colors = ['#cbd5e1', '#eab308', '#06b6d4', '#22c55e', '#d946ef', '#ef4444', '#3b82f6'];
  const startTime = performance.now();

  const drawFrame = () => {
    if (closed || !ctx) return;
    const now = performance.now();
    const elapsed = (now - startTime) / 1000;
    frameCount++;

    // Background
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Top SMPTE color bars
    const barW = canvas.width / colors.length;
    colors.forEach((col, i) => {
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.82;
      ctx.fillRect(i * barW, 0, barW + 1, 430);
    });
    ctx.globalAlpha = 1;

    // Lower technical grid band
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 430, canvas.width, 290);

    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= canvas.width; x += 80) {
      ctx.beginPath();
      ctx.moveTo(x, 430);
      ctx.lineTo(x, 720);
      ctx.stroke();
    }

    // Moving motion-verification sweep bar
    const sweepX = ((elapsed * 260) % (canvas.width - 140)) + 20;
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(sweepX, 456, 100, 14);

    // Live timecode & frame counter
    const dateStr = new Date().toISOString().replace('T', ' ').slice(0, 23);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 34px "JetBrains Mono", monospace';
    ctx.fillText(`SIGNAL TEST · ${label.toUpperCase()}`, 48, 535);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 24px "JetBrains Mono", monospace';
    ctx.fillText(`UTC ${dateStr}   FRAME #${String(frameCount).padStart(6, '0')}   1280x720 @ 30fps`, 48, 588);

    ctx.fillStyle = '#38bdf8';
    ctx.font = '500 18px "JetBrains Mono", monospace';
    ctx.fillText('BROWSER DIAGNOSTIC STREAM · NO EXTERNAL SERVER REQUIRED', 48, 636);

    rafId = window.setTimeout(() => {
      requestAnimationFrame(drawFrame);
    }, 33);
  };

  drawFrame();

  const stream = canvas.captureStream(30);
  videoEl.srcObject = stream;
  cb.onMediaStream?.(stream);
  videoEl.play().catch(() => {});

  cb.onTelemetry({
    status: 'live',
    width: 1280,
    height: 720,
    fps: 30,
    bitrateKbps: 2400,
    latencyMs: 1,
    codec: 'CANVAS 30FPS',
    droppedFrames: 0,
    errorMessage: null,
    resolvedUrl: 'local://test-pattern',
    activeProtocol: 'Test Signal',
  });

  return {
    cleanup: () => {
      closed = true;
      window.clearTimeout(rafId);
      stream.getTracks().forEach((t) => t.stop());
      videoEl.srcObject = null;
    },
  };
}

interface ReCameraPayload {
  resolution?: [number, number];
  image?: string;
  labels?: string[];
  tracks?: (string | number)[];
  lines?: number[][];
  boxes?: number[][];
  classes?: [number, number][];
  segments?: [number[] | undefined, number[] | undefined][];
  keypoints?: [number[] | undefined, number[][]][];
}

const RECAMERA_COLORS = [
  '#FF0000',
  '#FF4500',
  '#FF6347',
  '#FF8C00',
  '#FFA500',
  '#FFD700',
  '#32CD32',
  '#006400',
  '#4169E1',
  '#0000FF',
  '#1E90FF',
  '#00FFFF',
  '#00CED1',
  '#20B2AA',
  '#FF1493',
  '#FF69B4',
  '#800080',
  '#8A2BE2',
  '#9400D3',
  '#9932CC',
];

function getReCameraColor(index: number, opacity = 1): string {
  const safeIdx = Math.abs(Math.floor(index)) % RECAMERA_COLORS.length;
  const hex = RECAMERA_COLORS[safeIdx];
  if (opacity < 1 && opacity >= 0) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${opacity})`;
  }
  return hex;
}

const COCO_SKELETON: [number, number, number][] = [
  [0, 1, 0],
  [0, 2, 0],
  [1, 3, 0],
  [2, 4, 0],
  [3, 5, 0],
  [4, 6, 0],
  [5, 6, 1],
  [5, 11, 2],
  [6, 12, 2],
  [11, 12, 2],
  [5, 7, 1],
  [7, 9, 1],
  [6, 8, 6],
  [8, 10, 1],
  [11, 13, 3],
  [13, 15, 3],
  [12, 14, 3],
  [14, 16, 3],
];

function decodeBase64JpegBytes(rawBase64: string): Uint8Array<ArrayBuffer> {
  const clean = rawBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const bin = atob(clean);
  const len = bin.length;
  const bytes = new Uint8Array(new ArrayBuffer(len));
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function drawReCameraOverlays(
  ctx: CanvasRenderingContext2D,
  data: ReCameraPayload,
  width: number,
  height: number
) {
  const fontSize = Math.max(12, Math.round(height / 24));
  const strokeW = Math.max(2, Math.round(height / 360));
  const labelHeight = fontSize + 6;

  const drawBox = (box: number[], idx: number) => {
    if (!Array.isArray(box) || box.length < 6) return;
    const [cx, cy, w, h, score, tar] = box;
    const color = getReCameraColor(tar);
    const tarStr = data.labels?.[idx] ?? `NA-${tar}`;
    const labelText = data.tracks?.[idx] !== undefined
      ? `#${data.tracks[idx]}: ${tarStr}(${score})`
      : `${tarStr}(${score})`;

    const left = cx - w / 2;
    const top = cy - h / 2;

    ctx.strokeStyle = color;
    ctx.lineWidth = strokeW;
    ctx.strokeRect(left, top, w, h);

    ctx.font = `600 ${fontSize}px Arial, sans-serif`;
    const measuredW = ctx.measureText(labelText).width + 10;
    const labelW = Math.max(w, measuredW);
    const labelY = top < labelHeight ? top : top - labelHeight;

    ctx.fillStyle = color;
    ctx.fillRect(left, labelY, labelW, labelHeight);

    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, left + 5, labelY + labelHeight / 2);
  };

  // Lines
  if (Array.isArray(data.lines)) {
    data.lines.forEach((line, i) => {
      if (!Array.isArray(line) || line.length < 4) return;
      ctx.strokeStyle = getReCameraColor(i);
      ctx.lineWidth = Math.max(1.5, strokeW * 0.75);
      ctx.beginPath();
      ctx.moveTo(line[0] * 0.01 * width, line[1] * 0.01 * height);
      ctx.lineTo(line[2] * 0.01 * width, line[3] * 0.01 * height);
      ctx.stroke();
    });
  }

  // Boxes
  if (Array.isArray(data.boxes)) {
    data.boxes.forEach((box, i) => drawBox(box, i));
  }

  // Classification bars
  if (Array.isArray(data.classes) && data.classes.length > 0) {
    const rectW = width / data.classes.length;
    ctx.font = `700 ${fontSize}px Arial, sans-serif`;
    ctx.textBaseline = 'middle';
    data.classes.forEach(([score, tar], i) => {
      const tarStr = data.labels?.[i] ?? `NA-${tar}`;
      const rectX = Math.min(rectW * i, width - rectW);
      ctx.fillStyle = getReCameraColor(tar, 0.35);
      ctx.fillRect(rectX, 0, rectW, labelHeight);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(`${tarStr}: ${score}`, Math.max(5, rectX + 5), labelHeight / 2);
    });
  }

  // Segmentation polygons + boxes
  if (Array.isArray(data.segments)) {
    data.segments.forEach((segment, i) => {
      const box = segment?.[0];
      const polygon = segment?.[1];
      let color = getReCameraColor(i);
      let rgba = getReCameraColor(i, 0.3);
      if (Array.isArray(box) && box.length === 6) {
        const tar = box[5];
        color = getReCameraColor(tar);
        rgba = getReCameraColor(tar, 0.3);
        drawBox(box, i);
      }
      if (Array.isArray(polygon) && polygon.length >= 6) {
        ctx.beginPath();
        ctx.moveTo(polygon[0], polygon[1]);
        for (let p = 2; p < polygon.length; p += 2) {
          ctx.lineTo(polygon[p], polygon[p + 1]);
        }
        ctx.closePath();
        ctx.fillStyle = rgba;
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = strokeW;
        ctx.stroke();
      }
    });
  }

  // Keypoints / Human pose skeleton
  if (Array.isArray(data.keypoints)) {
    data.keypoints.forEach((entry, i) => {
      const box = entry?.[0];
      const pts = entry?.[1];
      if (Array.isArray(box) && box.length === 6) {
        drawBox(box, i);
      }
      if (!Array.isArray(pts) || pts.length === 0) return;

      const validPts = new Set<number>();
      for (let j = 0; j < pts.length; j++) {
        const pt = pts[j];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const px = pt[0];
        const py = pt[1];
        const target = pt[3] !== undefined ? pt[3] : j;
        if (Array.isArray(box) && box.length >= 4) {
          if (
            px > box[0] - box[2] / 2 &&
            px < box[0] + box[2] / 2 &&
            py > box[1] - box[3] / 2 &&
            py < box[1] + box[3] / 2
          ) {
            validPts.add(target);
          }
        } else {
          validPts.add(target);
        }
      }

      if (pts.length === 17) {
        ctx.lineWidth = strokeW;
        for (const [a, b, colorIdx] of COCO_SKELETON) {
          if (validPts.has(a) && validPts.has(b) && pts[a] && pts[b]) {
            ctx.strokeStyle = getReCameraColor(colorIdx);
            ctx.beginPath();
            ctx.moveTo(pts[a][0], pts[a][1]);
            ctx.lineTo(pts[b][0], pts[b][1]);
            ctx.stroke();
          }
        }
      }

      const radius = Math.max(3, Math.round(height / 200));
      for (let j = 0; j < pts.length; j++) {
        const pt = pts[j];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const target = pt[3] !== undefined ? pt[3] : j;
        if (!validPts.has(target)) continue;
        const color = getReCameraColor(target);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(pt[0], pt[1], radius, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }
}

/**
 * Connects to a Seeed Studio reCamera Node-RED SSCMA WebSocket stream (default ws://<ip>:8090)
 * delivering base64 JPEG frames and real-time AI detection overlays.
 */
export function connectReCameraWs(
  wsUrl: string,
  videoEl: HTMLVideoElement,
  cb: EngineCallbacks
): StreamSession {
  let closed = false;
  let ws: WebSocket | null = null;
  let statsTimer: number | null = null;
  let bytesInWindow = 0;
  let framesInWindow = 0;
  let lastRenderMs: number | null = null;
  let decoding = false;
  let pendingPayload: ReCameraPayload | null = null;
  let isFirstFrame = true;

  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#1D0E08';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  const stream = canvas.captureStream(30);
  videoEl.srcObject = stream;
  cb.onMediaStream?.(stream);
  videoEl.play().catch(() => {});

  cb.onTelemetry({
    status: 'connecting',
    errorMessage: null,
    resolvedUrl: wsUrl,
    activeProtocol: 'reCamera AI (WS)',
  });

  const textDecoder = new TextDecoder();

  const renderPayload = async (payload: ReCameraPayload) => {
    if (closed || !ctx) return;
    if (decoding) {
      pendingPayload = payload;
      return;
    }

    decoding = true;
    const t0 = performance.now();
    try {
      let targetW = canvas.width;
      let targetH = canvas.height;
      if (
        Array.isArray(payload.resolution) &&
        Number.isFinite(payload.resolution[0]) &&
        Number.isFinite(payload.resolution[1]) &&
        payload.resolution[0] > 0 &&
        payload.resolution[1] > 0
      ) {
        targetW = payload.resolution[0];
        targetH = payload.resolution[1];
      }

      if (payload.image) {
        const jpegBytes = decodeBase64JpegBytes(payload.image);
        const blob = new Blob([jpegBytes], { type: 'image/jpeg' });
        const bitmap = await createImageBitmap(blob);
        try {
          if (closed) return;
          if (!payload.resolution && bitmap.width > 0 && bitmap.height > 0) {
            targetW = bitmap.width;
            targetH = bitmap.height;
          }
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
          }
          ctx.drawImage(bitmap, 0, 0, targetW, targetH);
        } finally {
          bitmap.close();
        }
      } else {
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        ctx.fillStyle = '#110906';
        ctx.fillRect(0, 0, targetW, targetH);
        const warnSize = Math.max(14, Math.round(targetH / 26));
        ctx.fillStyle = '#E5A632';
        ctx.font = `600 ${warnSize}px Arial, sans-serif`;
        ctx.textBaseline = 'top';
        ctx.fillText(
          'Debug mode node model belum aktif (hanya overlay AI yang dikirim).',
          16,
          Math.max(16, Math.round(targetH * 0.08))
        );
      }

      drawReCameraOverlays(ctx, payload, targetW, targetH);

      framesInWindow++;
      lastRenderMs = Math.max(1, Math.round(performance.now() - t0));

      if (isFirstFrame) {
        isFirstFrame = false;
        cb.onTelemetry({
          status: 'live',
          width: targetW,
          height: targetH,
          codec: payload.image ? 'JPEG + AI' : 'AI OVERLAY',
          errorMessage: null,
        });
        videoEl.play().catch(() => {});
      }
    } catch {
      // Ignore malformed individual frames
    } finally {
      decoding = false;
      if (!closed && pendingPayload) {
        const next = pendingPayload;
        pendingPayload = null;
        void renderPayload(next);
      }
    }
  };

  try {
    if (
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      wsUrl.toLowerCase().startsWith('ws://')
    ) {
      throw new Error(
        `Browser memblokir WebSocket ws:// (${wsUrl}) dari halaman HTTPS. Jalankan aplikasi secara lokal di http://localhost:3000 atau gunakan wss://.`
      );
    }

    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      if (closed) return;
      cb.onTelemetry({
        status: 'live',
        codec: 'reCamera WS',
        errorMessage: null,
      });
    };

    ws.onmessage = (event) => {
      if (closed) return;
      try {
        let jsonText = '';
        if (typeof event.data === 'string') {
          jsonText = event.data;
          bytesInWindow += jsonText.length;
        } else if (event.data instanceof ArrayBuffer) {
          const bytes = new Uint8Array(event.data);
          bytesInWindow += bytes.byteLength;
          jsonText = textDecoder.decode(bytes);
        } else {
          return;
        }

        const parsed = JSON.parse(jsonText) as { data?: ReCameraPayload } & ReCameraPayload;
        const payload: ReCameraPayload = parsed?.data ? parsed.data : parsed;
        void renderPayload(payload);
      } catch {
        // Ignore non-JSON frame
      }
    };

    ws.onerror = () => {
      if (closed) return;
      cb.onTelemetry({
        status: 'error',
        errorMessage: `Gagal terhubung ke WebSocket reCamera (${wsUrl}). Pastikan port 8090 aktif di Node-RED/reCamera & satu jaringan LAN.`,
      });
    };

    ws.onclose = (ev) => {
      if (closed) return;
      if (ev.code !== 1000) {
        cb.onTelemetry({
          status: 'error',
          errorMessage: `Koneksi reCamera terputus (kode ${ev.code}).`,
        });
      }
    };
  } catch (err) {
    cb.onTelemetry({
      status: 'error',
      errorMessage: err instanceof Error ? err.message : 'Gagal membuka WebSocket reCamera.',
    });
  }

  statsTimer = window.setInterval(() => {
    if (closed) return;
    const fps = framesInWindow;
    framesInWindow = 0;
    const bitrateKbps = Math.round((bytesInWindow * 8) / 1000);
    bytesInWindow = 0;

    cb.onTelemetry({
      width: canvas.width || videoEl.videoWidth || 0,
      height: canvas.height || videoEl.videoHeight || 0,
      fps,
      bitrateKbps: bitrateKbps > 0 ? bitrateKbps : null,
      latencyMs: lastRenderMs,
    });
  }, 1000);

  return {
    cleanup: () => {
      closed = true;
      pendingPayload = null;
      if (statsTimer !== null) window.clearInterval(statsTimer);
      if (ws && ws.readyState < WebSocket.CLOSING) {
        ws.close(1000);
      }
      stream.getTracks().forEach((t) => t.stop());
      videoEl.srcObject = null;
    },
  };
}
