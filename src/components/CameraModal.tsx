import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { CameraStream, Language, StreamProtocol } from '../types/stream';
import { parseRtspUrl } from '../utils/rtspParser';

interface CameraModalProps {
  isOpen: boolean;
  editingCamera: CameraStream | null;
  lang: Language;
  onClose: () => void;
  onSave: (data: Omit<CameraStream, 'id' | 'createdAt'>, existingId?: string) => void;
}

const URL_TEMPLATES = [
  { label: 'Seeed reCamera WS (AI)', url: 'ws://192.168.0.100:8090' },
  { label: 'Hikvision RTSP', url: 'rtsp://admin:password@192.168.1.64:554/Streaming/Channels/101' },
  { label: 'Dahua / Amcrest', url: 'rtsp://admin:password@192.168.1.108:554/cam/realmonitor?channel=1&subtype=0' },
  { label: 'TP-Link Tapo', url: 'rtsp://username:password@192.168.1.50:554/stream1' },
  { label: 'MediaMTX WHEP', url: 'http://localhost:8889/cam1/whep' },
  { label: 'go2rtc WebRTC', url: 'http://localhost:1984/api/webrtc?src=cam1' },
  { label: 'go2rtc MSE (WS)', url: 'ws://localhost:1984/api/ws?src=cam1' },
  { label: 'HLS (.m3u8)', url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8' },
];

export const CameraModal: React.FC<CameraModalProps> = ({
  isOpen,
  editingCamera,
  lang,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [protocol, setProtocol] = useState<StreamProtocol>('auto');
  const [muted, setMuted] = useState(true);
  const [autoPlay, setAutoPlay] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    if (editingCamera) {
      setName(editingCamera.name);
      setUrl(editingCamera.url);
      setProtocol(editingCamera.protocol);
      setMuted(editingCamera.muted);
      setAutoPlay(editingCamera.autoPlay);
    } else {
      setName('');
      setUrl('rtsp://admin:password@192.168.1.64:554/Streaming/Channels/101');
      setProtocol('auto');
      setMuted(true);
      setAutoPlay(true);
    }
  }, [isOpen, editingCamera]);

  const parsed = useMemo(() => parseRtspUrl(url), [url]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = url.trim();
    if (!cleanUrl) return;
    const finalName = name.trim() || parsed.host || 'Kamera RTSP';
    onSave(
      {
        name: finalName,
        url: cleanUrl,
        protocol,
        muted,
        autoPlay,
      },
      editingCamera?.id
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#4C2215]/55 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-xl rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] shadow-[6px_6px_0px_#4C2215]"
      >
        <div className="flex items-center justify-between border-b-2 border-[#4C2215] bg-[#E5A632] px-5 py-3.5 rounded-t-[6px]">
          <h2 className="font-display text-base font-extrabold text-[#4C2215]">
            {editingCamera
              ? lang === 'id'
                ? 'Ubah Konfigurasi Kamera'
                : 'Edit Camera Stream'
              : lang === 'id'
              ? 'Tambah Stream Kamera'
              : 'Add Camera Stream'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded border-2 border-[#4C2215] bg-[#FAF5DC] text-[#4C2215] hover:bg-[#981D26] hover:text-[#FAF5DC] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-bold text-[#4C2215] mb-1.5">
              {lang === 'id' ? 'Nama Kamera' : 'Camera Name'}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={lang === 'id' ? 'Contoh: Lobby Depan' : 'e.g. Front Lobby'}
              className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 text-sm font-medium text-[#4C2215] placeholder:text-[#845340] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-bold text-[#4C2215]">
                {lang === 'id' ? 'URL Stream (RTSP / WebRTC / HLS / WS / MJPEG)' : 'Stream URL'}
              </label>
              <span className="rounded border border-[#4C2215] bg-[#E5A632] px-2 py-0.5 font-mono text-[10px] font-bold text-[#4C2215]">
                {parsed.isValid ? `${parsed.detectedProtocol.toUpperCase()}` : 'URL?'}
              </span>
            </div>
            <input
              type="text"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="rtsp://user:pass@192.168.1.50:554/stream1"
              className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 font-mono text-xs text-[#4C2215] placeholder:text-[#845340] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <p className="text-xs font-semibold text-[#6E3B2A] mb-2">
              {lang === 'id' ? 'Template URL Cepat:' : 'Quick URL Templates:'}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {URL_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => {
                    setUrl(tpl.url);
                    if (!name) setName(tpl.label);
                  }}
                  className="rounded border-2 border-[#4C2215] bg-[#F2EAC5] px-2.5 py-1 text-[11px] font-bold text-[#4C2215] hover:bg-[#E5A632] transition-colors whitespace-nowrap"
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-[#4C2215] mb-1.5">
                {lang === 'id' ? 'Mode Protokol' : 'Protocol Mode'}
              </label>
              <select
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as StreamProtocol)}
                className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 text-xs font-semibold text-[#4C2215] focus:bg-white focus:outline-none"
              >
                <option value="auto">Auto Detect (Rekomendasi)</option>
                <option value="recamera-ws">Seeed reCamera AI (WebSocket :8090)</option>
                <option value="rtsp">RTSP (via Gateway / Backend)</option>
                <option value="webrtc-whep">WebRTC WHEP (HTTP POST SDP)</option>
                <option value="go2rtc-webrtc">go2rtc WebRTC</option>
                <option value="go2rtc-mse">go2rtc MSE (WebSocket fMP4)</option>
                <option value="ws-fmp4">WebSocket fMP4 Raw</option>
                <option value="hls">HLS / LL-HLS (.m3u8)</option>
                <option value="mjpeg">MJPEG (HTTP Stream)</option>
              </select>
            </div>

            <div className="flex flex-col justify-end gap-2 pb-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#4C2215] cursor-pointer">
                <input
                  type="checkbox"
                  checked={muted}
                  onChange={(e) => setMuted(e.target.checked)}
                  className="h-4 w-4 rounded border-2 border-[#4C2215] accent-[#E03C30]"
                />
                <span>{lang === 'id' ? 'Bisukan audio awal (Autoplay aman)' : 'Mute initially'}</span>
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#4C2215] cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoPlay}
                  onChange={(e) => setAutoPlay(e.target.checked)}
                  className="h-4 w-4 rounded border-2 border-[#4C2215] accent-[#E03C30]"
                />
                <span>{lang === 'id' ? 'Putar otomatis saat dimuat' : 'Auto-connect on load'}</span>
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 border-t-2 border-[#4C2215]/20 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] px-4 py-2 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#E5A632] transition-colors"
            >
              {lang === 'id' ? 'Batal' : 'Cancel'}
            </button>
            <button
              type="submit"
              className="rounded-md border-2 border-[#4C2215] bg-[#E03C30] px-4 py-2 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#C93025] transition-colors"
            >
              {editingCamera
                ? lang === 'id'
                  ? 'Simpan Perubahan'
                  : 'Save Changes'
                : lang === 'id'
                ? 'Simpan & Muat'
                : 'Save & Load'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
