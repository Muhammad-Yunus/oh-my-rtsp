import React, { useMemo, useState } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { CameraStream, GatewaySettings, GatewayType, Language } from '../types/stream';
import { parseRtspUrl } from '../utils/rtspParser';

interface GatewayHelperViewProps {
  gateway: GatewaySettings;
  cameras: CameraStream[];
  lang: Language;
  onUpdateGateway: (next: GatewaySettings) => void;
}

const DEFAULT_URLS: Record<GatewayType, string> = {
  'integrated-backend': '',
  none: '',
  'go2rtc-webrtc': 'http://localhost:1984',
  'go2rtc-mse': 'http://localhost:1984',
  'mediamtx-whep': 'http://localhost:8889',
  'mediamtx-hls': 'http://localhost:8888',
  'custom-ws': 'ws://localhost:8080/stream',
};

export const GatewayHelperView: React.FC<GatewayHelperViewProps> = ({
  gateway,
  cameras,
  lang,
  onUpdateGateway,
}) => {
  const [testState, setTestState] = useState<{
    checking: boolean;
    message: string | null;
    ok: boolean | null;
  }>({ checking: false, message: null, ok: null });
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const rtspCameras = useMemo(
    () => cameras.filter((c) => c.url.trim().toLowerCase().startsWith('rtsp')),
    [cameras]
  );

  const go2rtcYaml = useMemo(() => {
    const entries =
      rtspCameras.length > 0
        ? rtspCameras.map((c) => {
            const slug = parseRtspUrl(c.url).streamSlug || 'cam1';
            return `  ${slug}: ${c.url}`;
          })
        : ['  cam1: rtsp://admin:password@192.168.1.64:554/Streaming/Channels/101'];

    return `api:\n  listen: ":1984"\n  origin: "*"\n\nwebrtc:\n  listen: ":8555"\n\nstreams:\n${entries.join('\n')}`;
  }, [rtspCameras]);

  const mediamtxYaml = useMemo(() => {
    const entries =
      rtspCameras.length > 0
        ? rtspCameras.map((c) => {
            const parsed = parseRtspUrl(c.url);
            const path = parsed.path.replace(/^\/+/, '') || parsed.streamSlug || 'cam1';
            return `  ${path}:\n    source: ${c.url}`;
          })
        : ['  cam1:\n    source: rtsp://admin:password@192.168.1.64:554/Streaming/Channels/101'];

    return `webrtcAllowOrigin: "*"\nhlsAllowOrigin: "*"\n\npaths:\n${entries.join('\n')}`;
  }, [rtspCameras]);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    });
  };

  const testGatewayReachability = async () => {
    if (gateway.type === 'integrated-backend') {
      setTestState({ checking: true, message: null, ok: null });
      try {
        const res = await fetch('/api/health');
        const data = await res.json();
        setTestState({
          checking: false,
          ok: Boolean(data.ok && data.ffmpegAvailable),
          message: data.ffmpegAvailable
            ? `Backend Aktif — FFmpeg siap (${data.activeStreams}/${data.maxStreams} stream aktif).`
            : 'Backend aktif, tetapi FFmpeg tidak ditemukan di server.',
        });
      } catch (err) {
        setTestState({
          checking: false,
          ok: false,
          message: err instanceof Error ? `Gagal menghubungi /api/health (${err.message})` : 'Gagal menghubungi backend.',
        });
      }
      return;
    }

    const url = gateway.baseUrl.trim();
    if (!url || gateway.type === 'none') {
      setTestState({
        checking: false,
        ok: false,
        message: lang === 'id' ? 'Pilih tipe gateway dan isi Base URL terlebih dahulu.' : 'Select gateway type and Base URL first.',
      });
      return;
    }

    setTestState({ checking: true, message: null, ok: null });
    try {
      const target =
        gateway.type === 'go2rtc-webrtc' || gateway.type === 'go2rtc-mse'
          ? `${url.replace(/\/+$/, '')}/api`
          : url;
      const res = await fetch(target, { method: 'GET' });
      setTestState({
        checking: false,
        ok: res.ok,
        message: `HTTP ${res.status} ${res.statusText} — Gateway dapat dijangkau dari browser.`,
      });
    } catch (err) {
      setTestState({
        checking: false,
        ok: false,
        message:
          err instanceof Error
            ? `Gagal terhubung (${err.message}). Pastikan gateway berjalan & mengaktifkan header CORS.`
            : 'Gagal terhubung ke gateway.',
      });
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="border-b-2 border-[#4C2215] pb-4">
        <h1 className="font-display text-2xl font-extrabold text-[#4C2215]">
          {lang === 'id' ? 'Gateway RTSP & Relay Backend Terintegrasi' : 'Integrated RTSP Backend & Gateway'}
        </h1>
        <p className="mt-1 text-sm text-[#6E3B2A]">
          {lang === 'id'
            ? 'Secara bawaan, aplikasi ini menggunakan backend Express + FFmpeg (/ws/rtsp) untuk merelay URL rtsp:// langsung ke browser via WebSocket fMP4. Anda juga dapat beralih ke gateway eksternal (go2rtc / MediaMTX) kapan saja.'
            : 'By default, this app uses its built-in Express + FFmpeg relay (/ws/rtsp) to stream rtsp:// URLs directly to your browser via WebSocket fMP4. You can also switch to an external gateway (go2rtc / MediaMTX).'}
        </p>
      </div>

      {/* Gateway Profile Editor */}
      <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-4 shadow-[4px_4px_0px_#4C2215]">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-[#4C2215] mb-1.5">
              {lang === 'id' ? 'Mode Gateway untuk URL rtsp://' : 'Gateway Mode for rtsp:// URLs'}
            </label>
            <select
              value={gateway.type}
              onChange={(e) => {
                const nextType = e.target.value as GatewayType;
                onUpdateGateway({
                  ...gateway,
                  type: nextType,
                  baseUrl: gateway.baseUrl || DEFAULT_URLS[nextType],
                });
              }}
              className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 text-xs font-semibold text-[#4C2215] focus:bg-white focus:outline-none"
            >
              <option value="integrated-backend">Backend Terintegrasi (Express + FFmpeg WebSocket)</option>
              <option value="go2rtc-webrtc">go2rtc Eksternal WebRTC (/api/webrtc?src=...)</option>
              <option value="go2rtc-mse">go2rtc Eksternal MSE WebSocket (/api/ws?src=...)</option>
              <option value="mediamtx-whep">MediaMTX Eksternal WebRTC WHEP (/:path/whep)</option>
              <option value="mediamtx-hls">MediaMTX Eksternal LL-HLS (/:path/index.m3u8)</option>
              <option value="custom-ws">Custom WebSocket fMP4 Bridge</option>
              <option value="none">Nonaktif (Hanya WebRTC / HLS / MSE / MJPEG langsung)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#4C2215] mb-1.5">
              {lang === 'id' ? 'Base URL Gateway' : 'Gateway Base URL'}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                disabled={gateway.type === 'none' || gateway.type === 'integrated-backend'}
                value={
                  gateway.type === 'integrated-backend'
                    ? `${typeof window !== 'undefined' ? window.location.origin : ''}/ws/rtsp`
                    : gateway.baseUrl
                }
                onChange={(e) => onUpdateGateway({ ...gateway, baseUrl: e.target.value })}
                placeholder="http://localhost:1984"
                className="flex-1 rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 font-mono text-xs text-[#4C2215] disabled:bg-[#E9DFB2] focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                disabled={gateway.type === 'none' || testState.checking}
                onClick={testGatewayReachability}
                className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E5A632] px-3 py-2 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#D69622] disabled:opacity-40 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${testState.checking ? 'animate-spin' : ''}`} />
                {lang === 'id' ? 'Uji Koneksi' : 'Test Connection'}
              </button>
            </div>
          </div>
        </div>

        {testState.message && (
          <p className={`inline-block rounded border border-[#4C2215] px-2.5 py-1 font-mono text-xs font-bold ${testState.ok ? 'bg-[#E5A632] text-[#4C2215]' : 'bg-[#981D26] text-[#FAF5DC]'}`}>
            {testState.message}
          </p>
        )}
      </section>

      {/* Auto-generated config files from saved RTSP cameras */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-3 shadow-[4px_4px_0px_#4C2215]">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-bold text-[#4C2215]">go2rtc.yaml</h2>
              <p className="text-xs text-[#6E3B2A]">
                {lang === 'id'
                  ? 'Direkomendasikan: mendukung WebRTC & MSE dengan CORS siap pakai.'
                  : 'Recommended: supports WebRTC & MSE with browser CORS enabled.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('go2rtc', go2rtcYaml)}
              className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E5A632] px-3 py-1.5 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#D69622] transition-colors"
            >
              {copiedId === 'go2rtc' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedId === 'go2rtc' ? 'Tersalin' : 'Salin YAML'}
            </button>
          </div>
          <pre className="overflow-x-auto rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] p-3.5 font-mono text-xs text-[#4C2215] leading-relaxed">
            {go2rtcYaml}
          </pre>
        </section>

        <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-3 shadow-[4px_4px_0px_#4C2215]">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-bold text-[#4C2215]">mediamtx.yml</h2>
              <p className="text-xs text-[#6E3B2A]">
                {lang === 'id'
                  ? 'Alternatif populer untuk WebRTC WHEP (:8889) dan LL-HLS (:8888).'
                  : 'Popular alternative for WebRTC WHEP (:8889) and LL-HLS (:8888).'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleCopy('mediamtx', mediamtxYaml)}
              className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E5A632] px-3 py-1.5 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#D69622] transition-colors"
            >
              {copiedId === 'mediamtx' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedId === 'mediamtx' ? 'Tersalin' : 'Salin YAML'}
            </button>
          </div>
          <pre className="overflow-x-auto rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] p-3.5 font-mono text-xs text-[#4C2215] leading-relaxed">
            {mediamtxYaml}
          </pre>
        </section>
      </div>
    </div>
  );
};
