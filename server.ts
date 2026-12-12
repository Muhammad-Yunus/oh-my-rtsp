import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MAX_CONCURRENT_STREAMS = 16;

function resolveFfmpegConfig(): {
  path: string;
  available: boolean;
  rtspTimeoutFlag: '-stimeout' | '-timeout' | null;
} {
  const candidates: string[] = [];
  if (process.env.FFMPEG_PATH) {
    candidates.push(process.env.FFMPEG_PATH);
  }
  candidates.push(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (process.platform !== 'win32') {
    candidates.push('/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg');
  }

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['-version'], { stdio: 'ignore', timeout: 3000 });
      let rtspTimeoutFlag: '-stimeout' | '-timeout' | null = null;
      try {
        const help = execFileSync(candidate, ['-hide_banner', '-h', 'demuxer=rtsp'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 3000,
        });
        if (/^\s*-stimeout\b/m.test(help)) {
          rtspTimeoutFlag = '-stimeout';
        } else if (/^\s*-timeout\b/m.test(help)) {
          rtspTimeoutFlag = '-timeout';
        }
      } catch {
        rtspTimeoutFlag = null;
      }
      return { path: candidate, available: true, rtspTimeoutFlag };
    } catch {
      // Try next candidate
    }
  }
  return {
    path: process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
    available: false,
    rtspTimeoutFlag: null,
  };
}

const resolvedFfmpeg = resolveFfmpegConfig();
const ffmpegPath = resolvedFfmpeg.path;
const ffmpegAvailable = resolvedFfmpeg.available;
const ffmpegRtspTimeoutFlag = resolvedFfmpeg.rtspTimeoutFlag;

interface ValidatedRtsp {
  ok: true;
  url: string;
  parsed: URL;
}

interface InvalidRtsp {
  ok: false;
  error: string;
}

function validateRtspUrl(raw: unknown): ValidatedRtsp | InvalidRtsp {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'URL RTSP harus berupa teks.' };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) {
    return { ok: false, error: 'Panjang URL RTSP tidak valid.' };
  }
  if (/[\r\n\0]/.test(trimmed)) {
    return { ok: false, error: 'URL mengandung karakter kontrol tidak valid.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Format URL RTSP tidak valid.' };
  }

  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== 'rtsp:' && scheme !== 'rtsps:') {
    return { ok: false, error: 'Hanya protokol rtsp:// atau rtsps:// yang diizinkan.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return { ok: false, error: 'Hostname kamera RTSP tidak ditemukan.' };
  }

  // Block link-local cloud metadata and unspecified addresses
  if (
    host === '169.254.169.254' ||
    host.startsWith('169.254.') ||
    host === '0.0.0.0' ||
    host === '[::]'
  ) {
    return { ok: false, error: 'Alamat tujuan diblokir oleh kebijakan keamanan server.' };
  }

  return { ok: true, url: trimmed, parsed };
}

/**
 * Inspects an MP4 initialization segment (moov -> avcC) to extract exact RFC 6381 avc1.PPCCLL codec string.
 */
function extractAvcCodecFromMp4(chunk: Buffer): string | null {
  const idx = chunk.indexOf(Buffer.from('avcC'));
  if (idx === -1 || idx + 8 >= chunk.length) {
    return null;
  }
  // avcC box: [4-byte size][4-byte 'avcC'][version(1)][profile(1)][compat(1)][level(1)]
  const version = chunk[idx + 4];
  if (version !== 1) return null;
  const profile = chunk[idx + 5].toString(16).padStart(2, '0');
  const compat = chunk[idx + 6].toString(16).padStart(2, '0');
  const level = chunk[idx + 7].toString(16).padStart(2, '0');
  return `video/mp4; codecs="avc1.${profile}${compat}${level}"`;
}

/**
 * Checks whether an accumulated buffer contains complete top-level MP4 boxes through `moov`.
 */
function findMoovEndOffset(buf: Buffer): number {
  let offset = 0;
  while (offset + 8 <= buf.length) {
    const size = buf.readUInt32BE(offset);
    if (size < 8) return -1;
    const boxType = buf.toString('ascii', offset + 4, offset + 8);
    if (offset + size > buf.length) {
      return -1; // Incomplete box
    }
    offset += size;
    if (boxType === 'moov') {
      return offset;
    }
  }
  return -1;
}

/**
 * Inspects a single MP4 `moof` box to determine whether sample 0 is an IDR/sync keyframe.
 */
function isMoofKeyframe(moofBox: Buffer): boolean {
  let defaultSampleFlags: number | null = null;
  let firstSampleFlags: number | null = null;

  const scanContainer = (start: number, end: number) => {
    let off = start;
    while (off + 8 <= end) {
      const size = moofBox.readUInt32BE(off);
      if (size < 8 || off + size > end) break;
      const type = moofBox.toString('ascii', off + 4, off + 8);

      if (type === 'traf') {
        scanContainer(off + 8, off + size);
      } else if (type === 'tfhd' && off + 16 <= off + size) {
        const tfFlags = moofBox.readUInt32BE(off + 8) & 0xffffff;
        let p = off + 16; // after version/flags + track_id
        if (tfFlags & 0x01) p += 8; // base_data_offset
        if (tfFlags & 0x02) p += 4; // sample_description_index
        if (tfFlags & 0x08) p += 4; // default_sample_duration
        if (tfFlags & 0x10) p += 4; // default_sample_size
        if ((tfFlags & 0x20) && p + 4 <= off + size) {
          defaultSampleFlags = moofBox.readUInt32BE(p);
        }
      } else if (type === 'trun' && off + 16 <= off + size) {
        const trFlags = moofBox.readUInt32BE(off + 8) & 0xffffff;
        let p = off + 16; // after version/flags + sample_count
        if (trFlags & 0x01) p += 4; // data_offset
        if ((trFlags & 0x04) && p + 4 <= off + size) {
          firstSampleFlags = moofBox.readUInt32BE(p);
        } else if ((trFlags & 0x400) && !(trFlags & 0x04)) {
          if (trFlags & 0x100) p += 4; // sample_duration
          if (trFlags & 0x200) p += 4; // sample_size
          if (p + 4 <= off + size) {
            firstSampleFlags = moofBox.readUInt32BE(p);
          }
        }
      }

      off += size;
    }
  };

  scanContainer(8, moofBox.length);
  const sampleFlags = firstSampleFlags ?? defaultSampleFlags;
  if (sampleFlags === null) return true;
  // ISO BMFF sample_is_non_sync_sample bit (0x00010000): 0 means sync/keyframe
  return (sampleFlags & 0x00010000) === 0;
}

/**
 * Reads the total byte size of a top-level MP4 box at `offset`, or -1 if incomplete/invalid.
 */
function getMp4BoxSize(buf: Buffer, offset: number): { size: number; type: string } | null {
  if (offset + 8 > buf.length) return null;
  const size32 = buf.readUInt32BE(offset);
  const type = buf.toString('ascii', offset + 4, offset + 8);
  if (size32 === 1) {
    if (offset + 16 > buf.length) return null;
    const size64 = Number(buf.readBigUInt64BE(offset + 8));
    if (!Number.isFinite(size64) || size64 < 16) return null;
    return { size: size64, type };
  }
  if (size32 < 8) return null;
  return { size: size32, type };
}

function buildDigestAuthHeader(
  method: string,
  uri: string,
  username: string,
  password: string,
  wwwAuth: string
): string | null {
  const realmMatch = wwwAuth.match(/realm="([^"]+)"/i);
  const nonceMatch = wwwAuth.match(/nonce="([^"]+)"/i);
  if (!realmMatch || !nonceMatch) return null;
  const realm = realmMatch[1];
  const nonce = nonceMatch[1];
  const ha1 = crypto.createHash('md5').update(`${username}:${realm}:${password}`).digest('hex');
  const ha2 = crypto.createHash('md5').update(`${method}:${uri}`).digest('hex');
  const response = crypto.createHash('md5').update(`${ha1}:${nonce}:${ha2}`).digest('hex');
  return `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"`;
}

async function probeRtspCamera(parsed: URL): Promise<{
  reachable: boolean;
  statusCode: number | null;
  statusText: string;
  serverHeader: string | null;
  methods: string[];
  sdp: string | null;
  error: string | null;
}> {
  const host = parsed.hostname;
  const port = parsed.port ? parseInt(parsed.port, 10) : 554;
  const cleanUrl = `${parsed.protocol}//${host}${parsed.port ? `:${port}` : ''}${parsed.pathname}${parsed.search}`;
  const username = decodeURIComponent(parsed.username || '');
  const password = decodeURIComponent(parsed.password || '');

  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    let buffer = '';
    let step: 'options' | 'describe' | 'describe-auth' = 'options';
    let cseq = 1;
    let serverHeader: string | null = null;
    let methods: string[] = [];

    const finish = (result: {
      reachable: boolean;
      statusCode: number | null;
      statusText: string;
      serverHeader: string | null;
      methods: string[];
      sdp: string | null;
      error: string | null;
    }) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(5000);
    socket.on('timeout', () => {
      finish({
        reachable: false,
        statusCode: null,
        statusText: 'Timeout',
        serverHeader: null,
        methods: [],
        sdp: null,
        error: `Koneksi TCP ke ${host}:${port} timeout setelah 5 detik.`,
      });
    });

    socket.on('error', (err) => {
      finish({
        reachable: false,
        statusCode: null,
        statusText: 'Network Error',
        serverHeader: null,
        methods: [],
        sdp: null,
        error: `Gagal terhubung ke ${host}:${port} (${err.message}).`,
      });
    });

    const sendRequest = (method: string, authHeader?: string) => {
      const lines = [
        `${method} ${cleanUrl} RTSP/1.0`,
        `CSeq: ${cseq++}`,
        'User-Agent: OhMyRTSP/1.0',
      ];
      if (method === 'DESCRIBE') {
        lines.push('Accept: application/sdp');
      }
      if (authHeader) {
        lines.push(`Authorization: ${authHeader}`);
      }
      lines.push('', '');
      socket.write(lines.join('\r\n'));
    };

    socket.on('connect', () => {
      sendRequest('OPTIONS');
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;

      const headerBlock = buffer.slice(0, headerEnd);
      const headerLines = headerBlock.split('\r\n');
      const statusLine = headerLines[0] || '';
      const statusMatch = statusLine.match(/^RTSP\/\d+\.\d+\s+(\d+)\s*(.*)$/i);
      const statusCode = statusMatch ? parseInt(statusMatch[1], 10) : null;
      const statusText = statusMatch ? statusMatch[2].trim() : statusLine;

      const headers: Record<string, string> = {};
      for (let i = 1; i < headerLines.length; i++) {
        const colon = headerLines[i].indexOf(':');
        if (colon !== -1) {
          headers[headerLines[i].slice(0, colon).trim().toLowerCase()] = headerLines[i]
            .slice(colon + 1)
            .trim();
        }
      }

      if (headers['server']) serverHeader = headers['server'];
      if (headers['public']) {
        methods = headers['public']
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean);
      }

      const contentLength = headers['content-length'] ? parseInt(headers['content-length'], 10) : 0;
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + contentLength) {
        return; // wait for full SDP body
      }

      const body = buffer.slice(bodyStart, bodyStart + contentLength);
      buffer = buffer.slice(bodyStart + contentLength);

      if (step === 'options') {
        step = 'describe';
        sendRequest('DESCRIBE');
        return;
      }

      if (step === 'describe' && statusCode === 401 && (username || password)) {
        const wwwAuth = headers['www-authenticate'] || '';
        let authHeader: string | null = null;
        if (/digest/i.test(wwwAuth)) {
          authHeader = buildDigestAuthHeader('DESCRIBE', cleanUrl, username, password, wwwAuth);
        } else if (/basic/i.test(wwwAuth)) {
          authHeader = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
        }
        if (authHeader) {
          step = 'describe-auth';
          sendRequest('DESCRIBE', authHeader);
          return;
        }
      }

      finish({
        reachable: statusCode !== null && statusCode < 400,
        statusCode,
        statusText,
        serverHeader,
        methods,
        sdp: body.trim() ? body.trim() : null,
        error: statusCode !== null && statusCode >= 400 ? `RTSP ${statusCode} ${statusText}` : null,
      });
    });

    socket.connect(port, host);
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  const activeStreams = new Set<WebSocket>();

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      ffmpegAvailable,
      activeStreams: activeStreams.size,
      maxStreams: MAX_CONCURRENT_STREAMS,
      mode: 'integrated-backend',
    });
  });

  app.post('/api/rtsp/probe', async (req, res) => {
    const validated = validateRtspUrl(req.body?.url);
    if (!validated.ok) {
      res.status(400).json({ ok: false, error: validated.error });
      return;
    }
    const result = await probeRtspCamera(validated.parsed);
    res.json({ ok: true, ...result });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws, req) => {
    if (!ffmpegAvailable) {
      ws.send(JSON.stringify({ type: 'error', value: 'FFmpeg tidak ditemukan di server backend.' }));
      ws.close(1011);
      return;
    }

    if (activeStreams.size >= MAX_CONCURRENT_STREAMS) {
      ws.send(JSON.stringify({ type: 'error', value: 'Batas maksimum stream aktif backend tercapai.' }));
      ws.close(1013);
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const rawRtsp = reqUrl.searchParams.get('url');
    const mode = reqUrl.searchParams.get('mode') === 'transcode' ? 'transcode' : 'copy';

    const validated = validateRtspUrl(rawRtsp);
    if (!validated.ok) {
      ws.send(JSON.stringify({ type: 'error', value: validated.error }));
      ws.close(1008);
      return;
    }

    activeStreams.add(ws);

    let closed = false;
    let currentProc: ReturnType<typeof spawn> | null = null;
    let receivedMoov = false;
    let headerSent = false;
    let seenKeyframe = false;
    let skippedBeforeKeyframe = 0;
    let streamStartedAt = Date.now();
    let initBuffer: Buffer = Buffer.alloc(0);
    let fragmentBuffer: Buffer = Buffer.alloc(0);
    let stderrTail = '';
    let attemptedTranscodeFallback = mode === 'transcode';
    let attemptedUdpFallback = false;

    const launchFfmpeg = (transport: 'tcp' | 'udp', useTranscode: boolean) => {
      if (closed) return;
      receivedMoov = false;
      headerSent = false;
      seenKeyframe = false;
      skippedBeforeKeyframe = 0;
      streamStartedAt = Date.now();
      initBuffer = Buffer.alloc(0);
      fragmentBuffer = Buffer.alloc(0);
      stderrTail = '';

      const videoArgs = useTranscode
        ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-g', '30', '-keyint_min', '15']
        : ['-c:v', 'copy'];

      const timeoutArgs = ffmpegRtspTimeoutFlag ? [ffmpegRtspTimeoutFlag, '7000000'] : [];

      const args = [
        '-hide_banner',
        '-loglevel',
        'warning',
        '-rtsp_transport',
        transport,
        ...timeoutArgs,
        '-analyzeduration',
        '300000',
        '-probesize',
        '262144',
        '-fflags',
        '+nobuffer+flush_packets',
        '-flags',
        'low_delay',
        '-i',
        validated.url,
        '-an',
        ...videoArgs,
        '-flush_packets',
        '1',
        '-avoid_negative_ts',
        'make_zero',
        '-f',
        'mp4',
        '-movflags',
        'empty_moov+default_base_moof+frag_every_frame',
        'pipe:1',
      ];

      const proc = spawn(ffmpegPath, args, { shell: false });
      currentProc = proc;

      proc.stdout.on('data', (chunk: Buffer) => {
        if (closed || ws.readyState !== WebSocket.OPEN) return;

        if (!headerSent) {
          initBuffer = Buffer.concat([initBuffer, chunk]);
          const moovEnd = findMoovEndOffset(initBuffer);
          if (moovEnd === -1) {
            if (initBuffer.length < 256 * 1024) {
              return; // Wait until full ftyp+moov init segment arrives
            }
          }

          const splitAt = moovEnd !== -1 ? moovEnd : initBuffer.length;
          const initSegment = initBuffer.subarray(0, splitAt);
          const trailing = initBuffer.subarray(splitAt);
          initBuffer = Buffer.alloc(0);

          const detectedCodec = extractAvcCodecFromMp4(initSegment) || 'video/mp4; codecs="avc1.640029"';
          receivedMoov = true;
          headerSent = true;
          ws.send(JSON.stringify({ type: 'mse', value: detectedCodec }));
          ws.send(initSegment, { binary: true });

          if (trailing.length === 0) {
            return;
          }
          fragmentBuffer = Buffer.from(trailing);
        } else {
          fragmentBuffer = fragmentBuffer.length > 0 ? Buffer.concat([fragmentBuffer, chunk]) : chunk;
        }

        // Frame atomic top-level MP4 boxes (`moof` + `mdat` together) so MSE never appends half-fragments
        let offset = 0;
        while (offset + 8 <= fragmentBuffer.length) {
          const firstBox = getMp4BoxSize(fragmentBuffer, offset);
          if (!firstBox) {
            // Invalid box header guard: flush raw to avoid stalling
            ws.send(fragmentBuffer.subarray(offset), { binary: true });
            offset = fragmentBuffer.length;
            break;
          }
          if (offset + firstBox.size > fragmentBuffer.length) {
            break; // Wait for remainder of this box
          }

          if (firstBox.type === 'moof') {
            const mdatOffset = offset + firstBox.size;
            const secondBox = getMp4BoxSize(fragmentBuffer, mdatOffset);
            if (!secondBox || mdatOffset + secondBox.size > fragmentBuffer.length) {
              break; // Wait until paired `mdat` arrives completely
            }

            const fragmentEnd = mdatOffset + secondBox.size;
            if (!seenKeyframe) {
              const moofSlice = fragmentBuffer.subarray(offset, mdatOffset);
              if (
                isMoofKeyframe(moofSlice) ||
                skippedBeforeKeyframe >= 60 ||
                Date.now() - streamStartedAt > 2500
              ) {
                seenKeyframe = true;
                ws.send(fragmentBuffer.subarray(offset, fragmentEnd), { binary: true });
              } else {
                skippedBeforeKeyframe++;
              }
            } else {
              ws.send(fragmentBuffer.subarray(offset, fragmentEnd), { binary: true });
            }
            offset = fragmentEnd;
          } else {
            // Other complete top-level box (e.g. sidx/prft/free)
            ws.send(fragmentBuffer.subarray(offset, offset + firstBox.size), { binary: true });
            offset += firstBox.size;
          }
        }

        fragmentBuffer = offset > 0 ? Buffer.from(fragmentBuffer.subarray(offset)) : fragmentBuffer;
      });

      proc.stderr.on('data', (errChunk: Buffer) => {
        stderrTail = (stderrTail + errChunk.toString('utf8')).slice(-800);
      });

      proc.on('close', (code) => {
        if (closed) return;
        // Fallback to UDP if embedded RTSP server rejects TCP transport (e.g., 461 Unsupported Transport)
        if (
          !receivedMoov &&
          transport === 'tcp' &&
          !attemptedUdpFallback &&
          /461|unsupported transport|protocol not supported/i.test(stderrTail)
        ) {
          attemptedUdpFallback = true;
          launchFfmpeg('udp', useTranscode);
          return;
        }
        // If copy mode failed before sending frames (e.g. missing SPS/PPS extradata, H.265, or MJPEG), fallback once to H.264 transcode
        if (!receivedMoov && !attemptedTranscodeFallback) {
          attemptedTranscodeFallback = true;
          launchFfmpeg(transport, true);
          return;
        }

        const cleanErr = stderrTail.trim().split('\n').slice(-2).join(' ') || `FFmpeg berhenti (kode ${code ?? 'unknown'})`;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'error', value: cleanErr }));
          ws.close(1011);
        }
      });

      proc.on('error', (err) => {
        if (closed) return;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'error', value: `Gagal menjalankan FFmpeg: ${err.message}` }));
          ws.close(1011);
        }
      });
    };

    launchFfmpeg('tcp', mode === 'transcode');

    ws.on('close', () => {
      closed = true;
      activeStreams.delete(ws);
      if (currentProc && !currentProc.killed) {
        currentProc.kill('SIGKILL');
      }
    });

    ws.on('error', () => {
      closed = true;
      activeStreams.delete(ws);
      if (currentProc && !currentProc.killed) {
        currentProc.kill('SIGKILL');
      }
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname === '/ws/rtsp') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    }
    // Other upgrade paths (e.g. Vite) fall through cleanly
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distCandidates = [
      path.resolve(__dirname, 'dist'),
      path.resolve(process.cwd(), 'dist'),
      path.resolve(__dirname, '..', 'dist'),
    ];
    const distDir = distCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html'))) ?? distCandidates[0];
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build dist/index.html tidak ditemukan.');
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Oh My RTSP server running on http://0.0.0.0:${PORT} (ffmpeg: ${ffmpegAvailable ? 'ready' : 'missing'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Oh My RTSP server:', err);
  process.exit(1);
});
