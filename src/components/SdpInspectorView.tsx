import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { Language } from '../types/stream';
import { parseRtspUrl, parseSdp } from '../utils/rtspParser';

interface CodecSupportRow {
  label: string;
  codecString: string;
  webCodecsSupported: boolean | null;
  hardwareAccelerated: boolean | null;
  webrtcSupported: boolean;
}

const SAMPLE_SDP = `v=0
o=- 1712049182 1 IN IP4 192.168.1.64
s=H.264 RTSP Camera MainStream
c=IN IP4 0.0.0.0
t=0 0
m=video 0 RTP/AVP 96
a=rtpmap:96 H264/90000
a=fmtp:96 packetization-mode=1;profile-level-id=640029;sprop-parameter-sets=Z2QAKawbGoCgPaE=,aO48sA==
a=control:trackID=1
m=audio 0 RTP/AVP 97
a=rtpmap:97 OPUS/48000/2
a=control:trackID=2`;

const PROBE_CODECS = [
  { label: 'H.264 Baseline L3.1', codecString: 'avc1.42e01f', rtpMatch: 'H264' },
  { label: 'H.264 Main L4.0', codecString: 'avc1.4d4028', rtpMatch: 'H264' },
  { label: 'H.264 High L4.1', codecString: 'avc1.640029', rtpMatch: 'H264' },
  { label: 'H.265 / HEVC Main', codecString: 'hvc1.1.6.L93.B0', rtpMatch: 'H265' },
  { label: 'VP8', codecString: 'vp8', rtpMatch: 'VP8' },
  { label: 'VP9 Profile 0', codecString: 'vp09.00.10.08', rtpMatch: 'VP9' },
  { label: 'AV1 Main', codecString: 'av01.0.04M.08', rtpMatch: 'AV1' },
];

export const SdpInspectorView: React.FC<{ lang: Language }> = ({ lang }) => {
  const [rtspInput, setRtspInput] = useState('rtsp://admin:pass@192.168.1.64:554/Streaming/Channels/101?transportmode=unicast');
  const [sdpInput, setSdpInput] = useState(SAMPLE_SDP);
  const [codecRows, setCodecRows] = useState<CodecSupportRow[]>([]);
  const [probeState, setProbeState] = useState<{
    loading: boolean;
    message: string | null;
    ok: boolean | null;
  }>({ loading: false, message: null, ok: null });

  const parsedUrl = useMemo(() => parseRtspUrl(rtspInput), [rtspInput]);
  const parsedSdp = useMemo(() => parseSdp(sdpInput), [sdpInput]);

  const handleProbeCamera = async () => {
    setProbeState({ loading: true, message: null, ok: null });
    try {
      const res = await fetch('/api/rtsp/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: rtspInput }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setProbeState({
          loading: false,
          ok: false,
          message: data.error || `HTTP ${res.status}`,
        });
        return;
      }
      if (data.sdp) {
        setSdpInput(data.sdp);
      }
      setProbeState({
        loading: false,
        ok: Boolean(data.reachable),
        message: data.reachable
          ? `RTSP ${data.statusCode} ${data.statusText}${data.serverHeader ? ` · ${data.serverHeader}` : ''}${data.methods?.length ? ` · ${data.methods.join(', ')}` : ''}`
          : data.error || `RTSP ${data.statusCode || ''} ${data.statusText || 'Tidak terjangkau'}`,
      });
    } catch (err) {
      setProbeState({
        loading: false,
        ok: false,
        message: err instanceof Error ? err.message : 'Gagal melakukan probe RTSP.',
      });
    }
  };

  useEffect(() => {
    let active = true;
    const webrtcCaps =
      typeof RTCRtpReceiver !== 'undefined' && typeof RTCRtpReceiver.getCapabilities === 'function'
        ? RTCRtpReceiver.getCapabilities('video')?.codecs.map((c) => c.mimeType.toUpperCase()) || []
        : [];

    const runProbe = async () => {
      const results: CodecSupportRow[] = [];
      for (const item of PROBE_CODECS) {
        let webCodecsSupported: boolean | null = null;
        let hardwareAccelerated: boolean | null = null;

        if (typeof VideoDecoder !== 'undefined' && typeof VideoDecoder.isConfigSupported === 'function') {
          try {
            const res = await VideoDecoder.isConfigSupported({ codec: item.codecString });
            webCodecsSupported = res.supported ?? false;
            if (res.supported) {
              const hw = await VideoDecoder.isConfigSupported({
                codec: item.codecString,
                hardwareAcceleration: 'prefer-hardware',
              });
              hardwareAccelerated = hw.supported ?? false;
            }
          } catch {
            webCodecsSupported = false;
          }
        }

        const webrtcSupported = webrtcCaps.some((m) => m.includes(item.rtpMatch));
        results.push({
          label: item.label,
          codecString: item.codecString,
          webCodecsSupported,
          hardwareAccelerated,
          webrtcSupported,
        });
      }
      if (active) setCodecRows(results);
    };

    runProbe();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="border-b-2 border-[#4C2215] pb-4">
        <h1 className="font-display text-2xl font-extrabold text-[#4C2215]">
          {lang === 'id' ? 'Inspektor RTSP URL, SDP & Codec Browser' : 'RTSP URL, SDP & Browser Codec Inspector'}
        </h1>
        <p className="mt-1 text-sm text-[#6E3B2A]">
          {lang === 'id'
            ? 'Analisis struktur URL RTSP, dekode payload SDP RFC 4566, dan uji dukungan dekoder WebCodecs/WebRTC langsung di browser Anda.'
            : 'Inspect RTSP URLs, decode RFC 4566 SDP tracks, and verify live WebCodecs and WebRTC decoder support in your browser.'}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* RTSP URL Parser */}
        <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-4 shadow-[4px_4px_0px_#4C2215]">
          <h2 className="font-display text-sm font-bold text-[#4C2215]">
            {lang === 'id' ? 'Parser & Probe RTSP Langsung (via Backend)' : 'RTSP URL Parser & Live Backend Probe'}
          </h2>
          <div className="flex gap-2">
            <input
              type="text"
              value={rtspInput}
              onChange={(e) => setRtspInput(e.target.value)}
              className="flex-1 rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 font-mono text-xs text-[#4C2215] focus:bg-white focus:outline-none"
            />
            <button
              type="button"
              disabled={probeState.loading}
              onClick={handleProbeCamera}
              className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E03C30] px-3 py-2 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#C93025] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probeState.loading ? 'animate-spin' : ''}`} />
              {lang === 'id' ? 'Probe SDP' : 'Probe SDP'}
            </button>
          </div>
          {probeState.message && (
            <p className={`font-mono text-[11px] font-bold ${probeState.ok ? 'text-[#4C2215] bg-[#E5A632] px-2.5 py-1 rounded border border-[#4C2215]' : 'text-[#981D26]'}`}>
              {probeState.message}
            </p>
          )}
          <div className="divide-y-2 divide-[#4C2215]/15 rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] font-mono text-xs tabular-nums">
            <div className="flex justify-between px-3 py-2">
              <span className="text-[#7B4734]">Scheme</span>
              <span className="font-semibold text-[#4C2215]">{parsedUrl.scheme || '-'}</span>
            </div>
            <div className="flex justify-between px-3 py-2">
              <span className="text-[#7B4734]">Host & Port</span>
              <span className="font-semibold text-[#4C2215]">
                {parsedUrl.host ? `${parsedUrl.host}:${parsedUrl.port}` : '-'}
              </span>
            </div>
            <div className="flex justify-between px-3 py-2">
              <span className="text-[#7B4734]">Path</span>
              <span className="font-semibold text-[#4C2215] truncate max-w-[260px]">{parsedUrl.path || '-'}</span>
            </div>
            <div className="flex justify-between px-3 py-2">
              <span className="text-[#7B4734]">Credentials</span>
              <span className="font-semibold text-[#4C2215]">
                {parsedUrl.hasCredentials ? `${parsedUrl.username} / ${parsedUrl.passwordMasked}` : 'None'}
              </span>
            </div>
            <div className="flex justify-between px-3 py-2">
              <span className="text-[#7B4734]">Detected Mode</span>
              <span className="font-bold text-[#E03C30]">{parsedUrl.detectedProtocol.toUpperCase()}</span>
            </div>
          </div>
        </section>

        {/* Browser Hardware Codec Capabilities */}
        <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-4 shadow-[4px_4px_0px_#4C2215]">
          <h2 className="font-display text-sm font-bold text-[#4C2215]">
            {lang === 'id' ? 'Kemampuan Dekoder Browser Saat Ini' : 'Current Browser Decoder Capabilities'}
          </h2>
          <div className="overflow-x-auto rounded-md border-2 border-[#4C2215] bg-[#FFFBF0]">
            <table className="w-full text-left text-xs">
              <thead className="border-b-2 border-[#4C2215] bg-[#E5A632] text-[#4C2215]">
                <tr>
                  <th className="px-3 py-2 font-bold">Codec</th>
                  <th className="px-3 py-2 font-bold">WebCodecs</th>
                  <th className="px-3 py-2 font-bold">WebRTC RTP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#4C2215]/15 font-mono text-[11px] tabular-nums">
                {codecRows.map((row) => (
                  <tr key={row.codecString} className="hover:bg-[#F2EAC5]/60">
                    <td className="px-3 py-2 font-sans text-[#4C2215]">
                      <div className="font-bold">{row.label}</div>
                      <div className="font-mono text-[10px] text-[#7B4734]">{row.codecString}</div>
                    </td>
                    <td className="px-3 py-2">
                      {row.webCodecsSupported === null ? (
                        <span className="text-[#7B4734]">N/A</span>
                      ) : row.webCodecsSupported ? (
                        <span className="inline-flex items-center gap-1 font-bold text-[#4C2215]">
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#E03C30]" />
                          {row.hardwareAccelerated ? 'HW' : 'SW'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[#981D26]">
                          <XCircle className="h-3.5 w-3.5" />
                          No
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {row.webrtcSupported ? (
                        <span className="inline-flex items-center gap-1 font-bold text-[#4C2215]">
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#E03C30]" />
                          Yes
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[#981D26]">
                          <XCircle className="h-3.5 w-3.5" />
                          No
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* SDP RFC 4566 Decoder */}
      <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-4 shadow-[4px_4px_0px_#4C2215]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-bold text-[#4C2215]">
              {lang === 'id' ? 'Dekoder Payload SDP (RTSP DESCRIBE / WebRTC)' : 'SDP Payload Decoder'}
            </h2>
            <p className="text-xs text-[#6E3B2A]">
              {lang === 'id'
                ? 'Tempel teks SDP untuk mengekstrak track media, clock rate, profile-level-id H.264, dan parameter FMTP.'
                : 'Paste raw SDP text to extract media tracks, clock rates, H.264 profile-level-id, and FMTP parameters.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSdpInput(SAMPLE_SDP)}
            className="rounded-md border-2 border-[#4C2215] bg-[#E5A632] px-3 py-1.5 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#D69622] transition-colors"
          >
            {lang === 'id' ? 'Muat Contoh SDP' : 'Load Sample SDP'}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <textarea
            value={sdpInput}
            onChange={(e) => setSdpInput(e.target.value)}
            rows={12}
            spellCheck={false}
            className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] p-3 font-mono text-xs text-[#4C2215] leading-relaxed focus:bg-white focus:outline-none"
          />

          <div className="space-y-3">
            <div className="rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] p-3 font-mono text-xs space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-[#7B4734]">Session (s=)</span>
                <span className="font-semibold text-[#4C2215] truncate">{parsedSdp.sessionName}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#7B4734]">Origin (o=)</span>
                <span className="text-[#4C2215] truncate">{parsedSdp.origin}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#7B4734]">Tracks</span>
                <span className="font-bold text-[#E03C30] tabular-nums">{parsedSdp.mediaTracks.length} media</span>
              </div>
            </div>

            {parsedSdp.mediaTracks.map((track, idx) => (
              <div key={idx} className="rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-bold text-[#4C2215]">
                    m={track.mediaType.toUpperCase()} · {track.codecName || 'Unknown'}
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-[#6E3B2A] tabular-nums">
                    {track.clockRate ? `${track.clockRate} Hz` : '-'} · PT {track.payloadTypes.join(',')}
                  </span>
                </div>
                {track.h264Profile && (
                  <div className="font-mono text-[11px] font-bold text-[#981D26]">
                    H.264 Profile: {track.h264Profile} ({track.webCodecsString})
                  </div>
                )}
                {track.controlUri && (
                  <div className="font-mono text-[11px] text-[#6E3B2A]">
                    Control: {track.controlUri}
                  </div>
                )}
                {Object.keys(track.fmtp).length > 0 && (
                  <div className="pt-1 border-t border-[#4C2215]/15 font-mono text-[11px] text-[#4C2215] space-y-0.5 break-all">
                    {Object.entries(track.fmtp).map(([k, v]) => (
                      <div key={k}>
                        <span className="text-[#7B4734]">{k}:</span> {v}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};
