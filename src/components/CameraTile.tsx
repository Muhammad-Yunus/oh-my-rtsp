import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Circle,
  Copy,
  Maximize2,
  Minimize2,
  Pencil,
  Play,
  RotateCcw,
  Scan,
  Server,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { CameraStream, GatewaySettings, Language, StreamTelemetry } from '../types/stream';
import { parseRtspUrl, resolvePlaybackEndpoint } from '../utils/rtspParser';
import {
  connectHls,
  connectReCameraWs,
  connectTestPattern,
  connectWebcam,
  connectWebRtcWhep,
  connectWsMse,
  createInitialTelemetry,
  StreamSession,
} from '../utils/streamEngines';
import { t } from '../utils/i18n';

interface CameraTileProps {
  camera: CameraStream | null;
  slotIndex: number;
  isSelected: boolean;
  isMaximized: boolean;
  gateway: GatewaySettings;
  playTrigger: number;
  stopTrigger: number;
  snapshotTrigger: number;
  lang: Language;
  onSelect: (slotIndex: number) => void;
  onToggleMaximize: (slotIndex: number) => void;
  onClearSlot: (slotIndex: number) => void;
  onEditCamera: (camera: CameraStream) => void;
  onOpenGateway: () => void;
}

export const CameraTile: React.FC<CameraTileProps> = ({
  camera,
  slotIndex,
  isSelected,
  isMaximized,
  gateway,
  playTrigger,
  stopTrigger,
  snapshotTrigger,
  lang,
  onSelect,
  onToggleMaximize,
  onClearSlot,
  onEditCamera,
  onOpenGateway,
}) => {
  const dict = t(lang);
  const tileRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const sessionRef = useRef<StreamSession | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  const [telemetry, setTelemetry] = useState<StreamTelemetry>(createInitialTelemetry);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(camera?.muted ?? true);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordSeconds, setRecordSeconds] = useState<number>(0);
  const [snapshotFeedback, setSnapshotFeedback] = useState<boolean>(false);
  const [copiedCmd, setCopiedCmd] = useState<boolean>(false);

  // Digital PTZ state
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const parsedRtsp = useMemo(() => (camera ? parseRtspUrl(camera.url) : null), [camera]);
  const resolved = useMemo(
    () => (camera ? resolvePlaybackEndpoint(camera.url, camera.protocol, gateway) : null),
    [camera, gateway]
  );

  const stopSession = useCallback(() => {
    if (sessionRef.current) {
      sessionRef.current.cleanup();
      sessionRef.current = null;
    }
    mediaStreamRef.current = null;
    setIsPlaying(false);
    setTelemetry(createInitialTelemetry());
  }, []);

  const startSession = useCallback(() => {
    if (!camera || !resolved) return;

    if (sessionRef.current) {
      sessionRef.current.cleanup();
      sessionRef.current = null;
    }

    if (resolved.needsGateway) {
      setIsPlaying(false);
      setTelemetry({
        ...createInitialTelemetry(),
        status: 'needs-gateway',
        resolvedUrl: resolved.playbackUrl,
        activeProtocol: 'RTSP',
      });
      return;
    }

    const videoEl = videoRef.current;
    const patchTelemetry = (patch: Partial<StreamTelemetry>) => {
      setTelemetry((prev) => ({ ...prev, ...patch }));
    };

    setIsPlaying(true);

    switch (resolved.effectiveProtocol) {
      case 'webrtc-whep':
      case 'go2rtc-webrtc':
        if (videoEl) {
          sessionRef.current = connectWebRtcWhep(resolved.playbackUrl, videoEl, gateway, {
            onTelemetry: patchTelemetry,
            onMediaStream: (ms) => {
              mediaStreamRef.current = ms;
            },
          });
        }
        break;
      case 'go2rtc-mse':
      case 'ws-fmp4':
        if (videoEl) {
          sessionRef.current = connectWsMse(resolved.playbackUrl, videoEl, {
            onTelemetry: patchTelemetry,
          });
        }
        break;
      case 'recamera-ws':
        if (videoEl) {
          sessionRef.current = connectReCameraWs(resolved.playbackUrl, videoEl, {
            onTelemetry: patchTelemetry,
            onMediaStream: (ms) => {
              mediaStreamRef.current = ms;
            },
          });
        }
        break;
      case 'hls':
        if (videoEl) {
          sessionRef.current = connectHls(resolved.playbackUrl, videoEl, {
            onTelemetry: patchTelemetry,
          });
        }
        break;
      case 'webcam':
        if (videoEl) {
          sessionRef.current = connectWebcam(videoEl, {
            onTelemetry: patchTelemetry,
            onMediaStream: (ms) => {
              mediaStreamRef.current = ms;
            },
          });
        }
        break;
      case 'test-pattern':
        if (videoEl) {
          sessionRef.current = connectTestPattern(videoEl, camera.name, {
            onTelemetry: patchTelemetry,
            onMediaStream: (ms) => {
              mediaStreamRef.current = ms;
            },
          });
        }
        break;
      case 'mjpeg':
        patchTelemetry({
          status: 'connecting',
          resolvedUrl: resolved.playbackUrl,
          activeProtocol: 'MJPEG',
          codec: 'MJPEG',
          errorMessage: null,
        });
        break;
      default:
        patchTelemetry({
          status: 'error',
          errorMessage: `Protokol tidak didukung: ${resolved.effectiveProtocol}`,
        });
    }
  }, [camera, resolved, gateway]);

  // Auto-connect when camera changes or gateway changes
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    if (camera) {
      setIsMuted(camera.muted);
      if (camera.autoPlay) {
        startSession();
      } else {
        stopSession();
      }
    } else {
      stopSession();
    }
    return () => {
      if (sessionRef.current) {
        sessionRef.current.cleanup();
        sessionRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera?.id, camera?.url, camera?.protocol, gateway.type, gateway.baseUrl]);

  // Global Play / Stop / Snapshot triggers
  useEffect(() => {
    if (playTrigger > 0 && camera) startSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playTrigger]);

  useEffect(() => {
    if (stopTrigger > 0 && camera) stopSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopTrigger]);

  const handleSnapshot = useCallback(() => {
    if (!camera || telemetry.status !== 'live') return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (resolved?.effectiveProtocol === 'mjpeg' && imgRef.current) {
      const img = imgRef.current;
      canvas.width = img.naturalWidth || 1280;
      canvas.height = img.naturalHeight || 720;
      try {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      } catch {
        setTelemetry((prev) => ({
          ...prev,
          errorMessage: 'CORS pada kamera MJPEG memblokir ekspor canvas snapshot.',
        }));
        return;
      }
    } else if (videoRef.current && videoRef.current.videoWidth > 0) {
      const v = videoRef.current;
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    } else {
      return;
    }

    const ext = gateway.snapshotFormat === 'jpeg' ? 'jpg' : 'png';
    const mime = gateway.snapshotFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
    const dataUrl = canvas.toDataURL(mime, 0.92);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    link.download = `${camera.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_${stamp}.${ext}`;
    link.href = dataUrl;
    link.click();
    setSnapshotFeedback(true);
    window.setTimeout(() => setSnapshotFeedback(false), 1800);
  }, [camera, telemetry.status, resolved?.effectiveProtocol, gateway.snapshotFormat]);

  useEffect(() => {
    if (snapshotTrigger > 0 && camera && telemetry.status === 'live') {
      handleSnapshot();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshotTrigger]);

  // Recording timer
  useEffect(() => {
    if (!isRecording) {
      setRecordSeconds(0);
      return;
    }
    const id = window.setInterval(() => {
      setRecordSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const toggleRecording = () => {
    if (!camera) return;
    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    const videoEl = videoRef.current;
    if (!videoEl) return;

    let streamToRecord: MediaStream | null = mediaStreamRef.current;
    if (!streamToRecord && typeof (videoEl as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream === 'function') {
      streamToRecord = (videoEl as HTMLVideoElement & { captureStream: () => MediaStream }).captureStream();
    }
    if (!streamToRecord) {
      setTelemetry((prev) => ({
        ...prev,
        errorMessage: 'Perekaman hanya tersedia untuk stream WebRTC, MSE, HLS, Webcam, atau Sinyal Uji.',
      }));
      return;
    }

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : 'video/webm';

    recordedChunksRef.current = [];
    const recorder = new MediaRecorder(streamToRecord, { mimeType });
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(recordedChunksRef.current, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      a.href = url;
      a.download = `${camera.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_${stamp}.webm`;
      a.click();
      URL.revokeObjectURL(url);
    };
    recorder.start(1000);
    mediaRecorderRef.current = recorder;
    setIsRecording(true);
  };

  // Auto-reconnect on transient error if enabled
  useEffect(() => {
    if (telemetry.status !== 'error' || gateway.autoReconnectSec <= 0 || !camera) return;
    const timer = window.setTimeout(() => {
      startSession();
    }, gateway.autoReconnectSec * 1000);
    return () => window.clearTimeout(timer);
  }, [telemetry.status, gateway.autoReconnectSec, camera, startSession]);

  // Digital PTZ handlers
  const handleWheel = (e: React.WheelEvent) => {
    if (!camera || telemetry.status !== 'live') return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setZoom((prev) => {
      const next = Math.min(5, Math.max(1, Number((prev + delta).toFixed(2))));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (zoom <= 1) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    const maxOffset = (zoom - 1) * 180;
    setPan({
      x: Math.max(-maxOffset, Math.min(maxOffset, dragRef.current.origX + dx)),
      y: Math.max(-maxOffset, Math.min(maxOffset, dragRef.current.origY + dy)),
    });
  };

  const handleMouseUp = () => {
    dragRef.current.active = false;
  };

  const handleFullscreen = () => {
    if (!tileRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      tileRef.current.requestFullscreen().catch(() => {});
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const copyGo2rtcCmd = () => {
    if (!camera) return;
    const slug = parsedRtsp?.streamSlug || 'cam1';
    const cmd = `docker run --rm -p 1984:1984 -p 8555:8555 alexxit/go2rtc go2rtc -c "{streams: {${slug}: '${camera.url}'}}"`;
    navigator.clipboard?.writeText(cmd).then(() => {
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    });
  };

  if (!camera) {
    return (
      <div
        onClick={() => onSelect(slotIndex)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onSelect(slotIndex);
        }}
        className={`relative flex flex-col items-center justify-center rounded-lg border-2 p-6 text-center transition-all cursor-pointer select-none min-h-[200px] h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E03C30] ${
          isSelected
            ? 'border-[#4C2215] bg-[#FAF5DC] shadow-[4px_4px_0px_#E03C30]'
            : 'border-[#4C2215] bg-[#FAF5DC]/85 shadow-[3px_3px_0px_#4C2215] hover:bg-[#FAF5DC]'
        }`}
      >
        <span className="mb-2.5 rounded border-2 border-[#4C2215] bg-[#E5A632] px-2 py-0.5 font-mono text-[11px] font-bold text-[#4C2215] tabular-nums">
          SLOT {String(slotIndex + 1).padStart(2, '0')}
        </span>
        <p className="font-display text-sm font-bold text-[#4C2215]">{dict.emptyGridTitle}</p>
        <p className="mt-1 max-w-xs text-xs text-[#6E3B2A] leading-relaxed">{dict.emptyGridDesc}</p>
      </div>
    );
  }

  const statusLabel =
    telemetry.status === 'live'
      ? dict.statusLive
      : telemetry.status === 'connecting'
      ? dict.statusConnecting
      : telemetry.status === 'needs-gateway'
      ? dict.statusNeedsGateway
      : telemetry.status === 'error'
      ? dict.statusError
      : dict.statusIdle;

  const statusTextColor =
    telemetry.status === 'live'
      ? 'text-[#E5A632]'
      : telemetry.status === 'connecting'
      ? 'text-[#E5A632]'
      : telemetry.status === 'error'
      ? 'text-[#FF9E99]'
      : telemetry.status === 'needs-gateway'
      ? 'text-[#E5A632]'
      : 'text-[#F2EAC5]/80';

  const isMjpeg = resolved?.effectiveProtocol === 'mjpeg';

  return (
    <div
      ref={tileRef}
      onClick={() => onSelect(slotIndex)}
      onDoubleClick={() => onToggleMaximize(slotIndex)}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      className={`group relative flex flex-col overflow-hidden rounded-lg border-2 border-[#4C2215] bg-[#24120B] transition-all min-h-[200px] h-full ${
        isSelected
          ? 'shadow-[4px_4px_0px_#E03C30]'
          : 'shadow-[3px_3px_0px_#4C2215]'
      }`}
    >
      {/* Video / Media Stage */}
      <div className="relative flex-1 overflow-hidden bg-[#1D0E08] flex items-center justify-center">
        {isMjpeg && isPlaying ? (
          <img
            ref={imgRef}
            src={resolved?.playbackUrl}
            alt={camera.name}
            crossOrigin="anonymous"
            referrerPolicy="no-referrer"
            onLoad={() =>
              setTelemetry((prev) => ({
                ...prev,
                status: 'live',
                width: imgRef.current?.naturalWidth || 0,
                height: imgRef.current?.naturalHeight || 0,
                errorMessage: null,
              }))
            }
            onError={() =>
              setTelemetry((prev) => ({
                ...prev,
                status: 'error',
                errorMessage: 'Gagal memuat stream MJPEG. Periksa URL atau jaringan kamera.',
              }))
            }
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              cursor: zoom > 1 ? 'grab' : 'default',
            }}
            className="h-full w-full object-contain transition-transform duration-100 select-none"
          />
        ) : (
          <video
            ref={videoRef}
            muted={isMuted}
            playsInline
            autoPlay
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              cursor: zoom > 1 ? 'grab' : 'default',
            }}
            className="h-full w-full object-contain transition-transform duration-100"
          />
        )}

        {/* Top Measured Contrast Scrim & Metadata (Zero-Pill Discipline) */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-3 bg-gradient-to-b from-[#1D0E08]/90 via-[#1D0E08]/45 to-transparent px-3.5 pt-2.5 pb-7">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-xs">
              <span className="truncate font-display font-bold text-[#FAF5DC] text-sm">
                {camera.name}
              </span>
              <span className="text-[#E5A632]/70" aria-hidden="true">
                ·
              </span>
              <span className="font-mono text-[11px] font-medium text-[#F2EAC5] whitespace-nowrap shrink-0">
                {telemetry.activeProtocol || resolved?.effectiveProtocol.toUpperCase()}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-[#F2EAC5]/85 tabular-nums">
              <span className={`inline-flex items-center gap-1.5 font-bold ${statusTextColor}`}>
                {telemetry.status === 'live' && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[#E5A632]" aria-hidden="true" />
                )}
                {statusLabel}
              </span>
              {telemetry.width > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {telemetry.width}×{telemetry.height}
                  </span>
                </>
              )}
              {telemetry.fps > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{telemetry.fps} fps</span>
                </>
              )}
              {telemetry.bitrateKbps !== null && telemetry.bitrateKbps > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{telemetry.bitrateKbps} kbps</span>
                </>
              )}
              {telemetry.latencyMs !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{telemetry.latencyMs} ms</span>
                </>
              )}
            </div>
          </div>

          <div className="pointer-events-auto flex items-center gap-1 shrink-0">
            {isRecording && (
              <span className="mr-2 inline-flex items-center gap-1.5 rounded border border-[#4C2215] bg-[#981D26] px-2 py-0.5 font-mono text-[11px] font-bold text-[#FAF5DC] tabular-nums">
                <Circle className="h-2.5 w-2.5 fill-[#E5A632] text-[#E5A632]" />
                REC {formatTimer(recordSeconds)}
              </span>
            )}
            {snapshotFeedback && (
              <span className="mr-2 rounded border border-[#4C2215] bg-[#E5A632] px-2 py-0.5 font-mono text-[11px] font-bold text-[#4C2215]">
                {dict.snapshotSaved}
              </span>
            )}
            {zoom > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="inline-flex items-center gap-1 rounded border-2 border-[#4C2215] bg-[#E5A632] px-2 py-1 text-[11px] font-bold text-[#4C2215] hover:bg-[#FAF5DC] whitespace-nowrap"
              >
                <RotateCcw className="h-3 w-3" />
                {zoom.toFixed(1)}×
              </button>
            )}
          </div>
        </div>

        {/* Center Diagnostic States (Warm Cream Retro Cards) */}
        {telemetry.status === 'needs-gateway' && parsedRtsp && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#F2EAC5] p-5">
            <div className="max-w-md w-full rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-4 text-left shadow-[3px_3px_0px_#4C2215]">
              <div className="flex items-center gap-2 text-[#981D26] text-xs font-bold">
                <Server className="h-4 w-4 shrink-0" />
                <span>{dict.rtspNoticeTitle}</span>
              </div>
              <p className="mt-2 text-xs text-[#4C2215] leading-relaxed">{dict.rtspNoticeBody}</p>
              <div className="mt-3 rounded border-2 border-[#4C2215] bg-[#F2EAC5] p-2.5 font-mono text-[11px] text-[#4C2215] space-y-1 tabular-nums">
                <div className="flex justify-between gap-2">
                  <span className="text-[#7B4734]">Host</span>
                  <span className="truncate font-semibold">
                    {parsedRtsp.host}:{parsedRtsp.port}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#7B4734]">Path</span>
                  <span className="truncate font-semibold">{parsedRtsp.path}</span>
                </div>
                {parsedRtsp.hasCredentials && (
                  <div className="flex justify-between gap-2">
                    <span className="text-[#7B4734]">Auth</span>
                    <span className="font-semibold">
                      {parsedRtsp.username} / {parsedRtsp.passwordMasked}
                    </span>
                  </div>
                )}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenGateway();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E03C30] px-3 py-1.5 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#C93025] transition-colors whitespace-nowrap"
                >
                  <Server className="h-3.5 w-3.5" />
                  {dict.configureGateway}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    copyGo2rtcCmd();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E5A632] px-3 py-1.5 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#D69622] transition-colors whitespace-nowrap"
                >
                  {copiedCmd ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedCmd ? dict.copied : dict.copyCommand}
                </button>
              </div>
            </div>
          </div>
        )}

        {telemetry.status === 'error' && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#F2EAC5] p-5">
            <div className="max-w-sm rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-4 text-left shadow-[3px_3px_0px_#981D26]">
              <p className="inline-block rounded border border-[#4C2215] bg-[#981D26] px-2 py-0.5 text-[11px] font-bold text-[#FAF5DC]">
                {dict.statusError}
              </p>
              <p className="mt-2 text-xs font-medium text-[#4C2215] leading-relaxed break-words">
                {telemetry.errorMessage}
              </p>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    startSession();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E03C30] px-3 py-1.5 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#C93025] transition-colors"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Coba Lagi
                </button>
              </div>
            </div>
          </div>
        )}

        {telemetry.status === 'idle' && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#F2EAC5]/85">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                startSession();
              }}
              className="inline-flex items-center gap-2 rounded-lg border-2 border-[#4C2215] bg-[#E5A632] px-4 py-2 text-xs font-bold text-[#4C2215] shadow-[3px_3px_0px_#4C2215] hover:bg-[#E03C30] hover:text-[#FAF5DC] transition-colors"
            >
              <Play className="h-4 w-4 fill-current" />
              {dict.play}
            </button>
          </div>
        )}

        {/* Bottom Scrim & Interactive Controls */}
        <div className="absolute inset-x-0 bottom-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-t from-[#1D0E08]/95 via-[#1D0E08]/55 to-transparent px-3 pt-8 pb-2.5 opacity-95 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150">
          <div className="flex items-center gap-1">
            {isPlaying ? (
              <button
                type="button"
                title={dict.stop}
                onClick={(e) => {
                  e.stopPropagation();
                  stopSession();
                }}
                className="flex h-8 w-8 items-center justify-center rounded-md text-[#FAF5DC] hover:bg-[#981D26] transition-colors"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                title={dict.play}
                onClick={(e) => {
                  e.stopPropagation();
                  startSession();
                }}
                className="flex h-8 w-8 items-center justify-center rounded-md text-[#FAF5DC] hover:bg-[#E03C30] transition-colors"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
              </button>
            )}

            <button
              type="button"
              title={isMuted ? dict.unmute : dict.mute}
              onClick={(e) => {
                e.stopPropagation();
                setIsMuted((m) => !m);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-md text-[#FAF5DC] hover:bg-[#4C2215] transition-colors"
            >
              {isMuted ? <VolumeX className="h-4 w-4 text-[#F2EAC5]/65" /> : <Volume2 className="h-4 w-4 text-[#E5A632]" />}
            </button>

            <button
              type="button"
              title={dict.snapshot}
              disabled={telemetry.status !== 'live'}
              onClick={(e) => {
                e.stopPropagation();
                handleSnapshot();
              }}
              className="flex h-8 w-8 items-center justify-center rounded-md text-[#FAF5DC] hover:bg-[#E5A632] hover:text-[#4C2215] disabled:opacity-40 transition-colors"
            >
              <Camera className="h-4 w-4" />
            </button>

            <button
              type="button"
              title={isRecording ? dict.stopRecord : dict.record}
              disabled={telemetry.status !== 'live' || isMjpeg}
              onClick={(e) => {
                e.stopPropagation();
                toggleRecording();
              }}
              className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-bold transition-colors disabled:opacity-40 ${
                isRecording
                  ? 'border border-[#FAF5DC]/40 bg-[#981D26] text-[#FAF5DC]'
                  : 'text-[#FAF5DC] hover:bg-[#981D26]'
              }`}
            >
              <Circle className={`h-3 w-3 ${isRecording ? 'fill-[#E5A632] text-[#E5A632]' : 'fill-[#E03C30] text-[#E03C30]'}`} />
              <span className="hidden sm:inline whitespace-nowrap">
                {isRecording ? dict.stopRecord : dict.record}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              title={dict.edit}
              onClick={(e) => {
                e.stopPropagation();
                onEditCamera(camera);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-md text-[#F2EAC5] hover:bg-[#E5A632] hover:text-[#4C2215] transition-colors"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title={isMaximized ? dict.restore : dict.maximize}
              onClick={(e) => {
                e.stopPropagation();
                onToggleMaximize(slotIndex);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-md text-[#F2EAC5] hover:bg-[#E5A632] hover:text-[#4C2215] transition-colors"
            >
              {isMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              title={dict.fullscreen}
              onClick={(e) => {
                e.stopPropagation();
                handleFullscreen();
              }}
              className="flex h-8 w-8 items-center justify-center rounded-md text-[#F2EAC5] hover:bg-[#E5A632] hover:text-[#4C2215] transition-colors"
            >
              <Scan className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title={dict.removeSlot}
              onClick={(e) => {
                e.stopPropagation();
                stopSession();
                onClearSlot(slotIndex);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-md text-[#F2EAC5]/80 hover:bg-[#981D26] hover:text-[#FAF5DC] transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
