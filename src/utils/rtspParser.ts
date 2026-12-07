import {
  GatewaySettings,
  ParsedRtspInfo,
  ParsedSdpMedia,
  ParsedSdpResult,
  StreamProtocol,
} from '../types/stream';

export function detectProtocolFromUrl(rawUrl: string): StreamProtocol {
  const trimmed = rawUrl.trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'local://webcam' || lower.startsWith('webcam://')) {
    return 'webcam';
  }
  if (lower === 'local://test-pattern' || lower.startsWith('test://')) {
    return 'test-pattern';
  }
  if (lower.startsWith('rtsp://') || lower.startsWith('rtsps://')) {
    return 'rtsp';
  }
  if (lower.startsWith('recamera://') || lower.startsWith('recameras://')) {
    return 'recamera-ws';
  }
  if (lower.includes('/api/webrtc')) {
    return 'go2rtc-webrtc';
  }
  if (lower.includes('/api/ws') || lower.startsWith('ws://') || lower.startsWith('wss://')) {
    if (lower.includes('/api/ws')) return 'go2rtc-mse';
    if (/^wss?:\/\/[^/?#]+:8090(?:[/?#]|$)/.test(lower) || lower.includes('recamera') || lower.includes('sscma')) {
      return 'recamera-ws';
    }
    return 'ws-fmp4';
  }
  if (lower.endsWith('/whep') || lower.includes('/whep?')) {
    return 'webrtc-whep';
  }
  if (lower.includes('.m3u8')) {
    return 'hls';
  }
  if (
    lower.includes('mjpeg') ||
    lower.includes('mjpg') ||
    lower.includes('action=stream') ||
    lower.includes('video.cgi') ||
    lower.includes('videostream.cgi')
  ) {
    return 'mjpeg';
  }
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    // Default HTTP(S) unknown paths to HLS if playlist, otherwise WHEP or direct
    return 'webrtc-whep';
  }
  return 'rtsp';
}

export function parseRtspUrl(rawUrl: string): ParsedRtspInfo {
  const trimmed = rawUrl.trim();
  const detectedProtocol = detectProtocolFromUrl(trimmed);

  const fallback: ParsedRtspInfo = {
    isValid: false,
    scheme: '',
    username: '',
    passwordMasked: '',
    hasCredentials: false,
    host: '',
    port: null,
    path: '',
    query: '',
    streamSlug: 'cam1',
    detectedProtocol,
    rawUrl: trimmed,
  };

  if (!trimmed) return fallback;

  // Handle pseudo-local protocols cleanly
  if (trimmed.startsWith('local://')) {
    return {
      ...fallback,
      isValid: true,
      scheme: 'local',
      host: 'browser',
      path: trimmed.replace('local://', '/'),
      streamSlug: trimmed.replace('local://', ''),
    };
  }

  try {
    // Normalize rtsp:// to http:// temporarily for standard URL parsing when needed
    const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
    const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : '';
    if (!scheme) return fallback;

    const normalized = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, 'http://');
    const parsed = new URL(normalized);

    const defaultPort =
      scheme === 'rtsp' ? 554 : scheme === 'rtsps' ? 322 : scheme === 'https' || scheme === 'wss' ? 443 : 80;
    const port = parsed.port ? parseInt(parsed.port, 10) : defaultPort;

    const cleanPath = parsed.pathname || '/';
    const slugSource = cleanPath.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9_-]+/g, '_');
    const streamSlug = slugSource || parsed.hostname.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'stream';

    return {
      isValid: Boolean(parsed.hostname),
      scheme,
      username: decodeURIComponent(parsed.username || ''),
      passwordMasked: parsed.password ? '•'.repeat(Math.min(parsed.password.length, 8)) : '',
      hasCredentials: Boolean(parsed.username || parsed.password),
      host: parsed.hostname,
      port,
      path: cleanPath,
      query: parsed.search,
      streamSlug,
      detectedProtocol,
      rawUrl: trimmed,
    };
  } catch {
    return fallback;
  }
}

export function resolvePlaybackEndpoint(
  rawUrl: string,
  explicitProtocol: StreamProtocol,
  gateway: GatewaySettings
): {
  effectiveProtocol: StreamProtocol;
  playbackUrl: string;
  needsGateway: boolean;
  streamNameSlug: string;
} {
  const parsed = parseRtspUrl(rawUrl);
  const effectiveProtocol =
    explicitProtocol === 'auto' ? parsed.detectedProtocol : explicitProtocol;

  if (effectiveProtocol === 'recamera-ws') {
    let wsUrl = rawUrl.trim();
    const hadExplicitPort = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]+:\d+/.test(wsUrl);
    const isRecameraScheme = /^recameras?:\/\//i.test(wsUrl);
    wsUrl = wsUrl
      .replace(/^recamera:\/\//i, 'ws://')
      .replace(/^recameras:\/\//i, 'wss://')
      .replace(/^http:\/\//i, 'ws://')
      .replace(/^https:\/\//i, 'wss://');
    if (isRecameraScheme && !hadExplicitPort) {
      try {
        const u = new URL(wsUrl.replace(/^ws/i, 'http'));
        u.port = '8090';
        wsUrl = u.toString().replace(/^http/i, wsUrl.toLowerCase().startsWith('wss://') ? 'wss' : 'ws');
      } catch {
        // leave as-is
      }
    }
    return {
      effectiveProtocol: 'recamera-ws',
      playbackUrl: wsUrl,
      needsGateway: false,
      streamNameSlug: parsed.streamSlug,
    };
  }

  if (effectiveProtocol !== 'rtsp') {
    return {
      effectiveProtocol,
      playbackUrl: rawUrl.trim(),
      needsGateway: false,
      streamNameSlug: parsed.streamSlug,
    };
  }

  // Raw rtsp:// or rtsps:// URL — requires integrated backend or an external WebRTC/WS/HLS gateway
  if (gateway.type === 'integrated-backend') {
    const wsProto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = typeof window !== 'undefined' ? window.location.host : 'localhost:3000';
    return {
      effectiveProtocol: 'ws-fmp4',
      playbackUrl: `${wsProto}//${host}/ws/rtsp?url=${encodeURIComponent(rawUrl.trim())}`,
      needsGateway: false,
      streamNameSlug: parsed.streamSlug,
    };
  }

  const base = gateway.baseUrl.trim().replace(/\/+$/, '');
  if (gateway.type === 'none' || !base) {
    return {
      effectiveProtocol: 'rtsp',
      playbackUrl: rawUrl.trim(),
      needsGateway: true,
      streamNameSlug: parsed.streamSlug,
    };
  }

  const encodedSrc = encodeURIComponent(rawUrl.trim());

  switch (gateway.type) {
    case 'go2rtc-webrtc':
      return {
        effectiveProtocol: 'go2rtc-webrtc',
        playbackUrl: `${base}/api/webrtc?src=${encodedSrc}`,
        needsGateway: false,
        streamNameSlug: parsed.streamSlug,
      };
    case 'go2rtc-mse': {
      const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
      return {
        effectiveProtocol: 'go2rtc-mse',
        playbackUrl: `${wsBase}/api/ws?src=${encodedSrc}`,
        needsGateway: false,
        streamNameSlug: parsed.streamSlug,
      };
    }
    case 'mediamtx-whep': {
      const streamPath = parsed.path.replace(/^\/+/, '') || parsed.streamSlug;
      return {
        effectiveProtocol: 'webrtc-whep',
        playbackUrl: `${base}/${streamPath}/whep`,
        needsGateway: false,
        streamNameSlug: streamPath,
      };
    }
    case 'mediamtx-hls': {
      const streamPath = parsed.path.replace(/^\/+/, '') || parsed.streamSlug;
      return {
        effectiveProtocol: 'hls',
        playbackUrl: `${base}/${streamPath}/index.m3u8`,
        needsGateway: false,
        streamNameSlug: streamPath,
      };
    }
    case 'custom-ws': {
      const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
      const finalUrl = wsBase.includes('{url}')
        ? wsBase.replace('{url}', encodedSrc)
        : `${wsBase}${wsBase.includes('?') ? '&' : '?'}src=${encodedSrc}`;
      return {
        effectiveProtocol: 'ws-fmp4',
        playbackUrl: finalUrl,
        needsGateway: false,
        streamNameSlug: parsed.streamSlug,
      };
    }
    default:
      return {
        effectiveProtocol: 'rtsp',
        playbackUrl: rawUrl.trim(),
        needsGateway: true,
        streamNameSlug: parsed.streamSlug,
      };
  }
}

export function decodeH264ProfileLevelId(profileLevelId: string): {
  label: string;
  webCodecs: string;
} {
  const clean = profileLevelId.trim().toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(clean)) {
    return { label: `Custom (${profileLevelId})`, webCodecs: `avc1.${clean}` };
  }
  const profileIdc = parseInt(clean.slice(0, 2), 16);
  const levelIdc = parseInt(clean.slice(4, 6), 16);

  const profileMap: Record<number, string> = {
    66: 'Baseline',
    77: 'Main',
    88: 'Extended',
    100: 'High',
    110: 'High 10',
    122: 'High 4:2:2',
    244: 'High 4:4:4',
  };
  const profileName = profileMap[profileIdc] || `Profile 0x${clean.slice(0, 2)}`;
  const levelStr = (levelIdc / 10).toFixed(1);

  return {
    label: `${profileName} @ Level ${levelStr}`,
    webCodecs: `avc1.${clean}`,
  };
}

export function parseSdp(sdpText: string): ParsedSdpResult {
  const lines = sdpText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let sessionName = '-';
  let origin = '-';
  let connection = '-';
  const mediaTracks: ParsedSdpMedia[] = [];
  let current: ParsedSdpMedia | null = null;

  for (const line of lines) {
    if (line.startsWith('s=')) {
      sessionName = line.slice(2).trim() || '-';
    } else if (line.startsWith('o=')) {
      origin = line.slice(2).trim() || '-';
    } else if (line.startsWith('c=') && !current) {
      connection = line.slice(2).trim() || '-';
    } else if (line.startsWith('m=')) {
      const parts = line.slice(2).trim().split(/\s+/);
      current = {
        mediaType: parts[0] || 'unknown',
        port: parseInt(parts[1] || '0', 10) || 0,
        protocol: parts[2] || '',
        payloadTypes: parts.slice(3),
        codecName: null,
        clockRate: null,
        encodingParams: null,
        controlUri: null,
        fmtp: {},
        h264Profile: null,
        webCodecsString: null,
        rawAttributes: [],
      };
      mediaTracks.push(current);
    } else if (line.startsWith('a=') && current) {
      const attr = line.slice(2);
      current.rawAttributes.push(attr);

      if (attr.startsWith('rtpmap:')) {
        // e.g. rtpmap:96 H264/90000
        const match = attr.match(/^rtpmap:\d+\s+([^/\s]+)\/(\d+)(?:\/(.+))?/i);
        if (match) {
          current.codecName = match[1].toUpperCase();
          current.clockRate = parseInt(match[2], 10);
          current.encodingParams = match[3] || null;
          if (current.codecName === 'VP8') current.webCodecsString = 'vp8';
          if (current.codecName === 'VP9') current.webCodecsString = 'vp09.00.10.08';
          if (current.codecName === 'AV1') current.webCodecsString = 'av01.0.04M.08';
          if (current.codecName === 'H265' || current.codecName === 'HEVC') {
            current.webCodecsString = 'hvc1.1.6.L93.B0';
          }
          if (current.codecName === 'OPUS') current.webCodecsString = 'opus';
          if (current.codecName === 'MPEG4-GENERIC' || current.codecName === 'MP4A-LATM') {
            current.webCodecsString = 'mp4a.40.2';
          }
        }
      } else if (attr.startsWith('fmtp:')) {
        const spaceIdx = attr.indexOf(' ');
        if (spaceIdx !== -1) {
          const paramsStr = attr.slice(spaceIdx + 1);
          for (const kv of paramsStr.split(';')) {
            const eq = kv.indexOf('=');
            if (eq !== -1) {
              const k = kv.slice(0, eq).trim();
              const v = kv.slice(eq + 1).trim();
              current.fmtp[k] = v;
              if (k === 'profile-level-id') {
                const decoded = decodeH264ProfileLevelId(v);
                current.h264Profile = decoded.label;
                current.webCodecsString = decoded.webCodecs;
              }
            }
          }
        }
      } else if (attr.startsWith('control:')) {
        current.controlUri = attr.slice('control:'.length).trim();
      }
    }
  }

  return {
    sessionName,
    origin,
    connection,
    mediaTracks,
    rawLines: lines.length,
  };
}
