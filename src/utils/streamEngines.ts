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
