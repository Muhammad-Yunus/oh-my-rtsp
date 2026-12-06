import React, { useEffect, useRef, useState } from 'react';
import { Download, MonitorDown, Trash2, Upload } from 'lucide-react';
import { CameraStream, GatewaySettings, Language } from '../types/stream';

interface SettingsViewProps {
  gateway: GatewaySettings;
  cameras: CameraStream[];
  lang: Language;
  onUpdateGateway: (next: GatewaySettings) => void;
  onImportConfig: (cameras: CameraStream[], gateway?: GatewaySettings) => void;
  onResetStorage: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  gateway,
  cameras,
  lang,
  onUpdateGateway,
  onImportConfig,
  onResetStorage,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [desktopRelease, setDesktopRelease] = useState<{
    available: boolean;
    sizeBytes: number;
    downloadUrl: string;
  } | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<{
    active: boolean;
    percent: number;
    error: string | null;
  }>({ active: false, percent: 0, error: null });

  useEffect(() => {
    let active = true;
    fetch('/api/desktop/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.available) {
          setDesktopRelease(data);
        }
      })
      .catch(() => {
        // Ignore when running standalone without desktop artifact
      });
    return () => {
      active = false;
    };
  }, []);

  const handleExport = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      gateway,
      cameras,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `oh-my-rtsp-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!Array.isArray(parsed.cameras)) {
          setImportStatus(lang === 'id' ? 'Format JSON tidak valid (cameras tidak ditemukan).' : 'Invalid JSON format.');
          return;
        }
        onImportConfig(parsed.cameras, parsed.gateway);
        setImportStatus(
          lang === 'id'
            ? `Berhasil mengimpor ${parsed.cameras.length} kamera.`
            : `Imported ${parsed.cameras.length} cameras.`
        );
      } catch {
        setImportStatus(lang === 'id' ? 'Gagal membaca file JSON.' : 'Failed to parse JSON file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div className="border-b-2 border-[#4C2215] pb-4">
        <h1 className="font-display text-2xl font-extrabold text-[#4C2215]">
          {lang === 'id' ? 'Pengaturan Pemutaran & Penyimpanan Lokal' : 'Playback & Local Storage Settings'}
        </h1>
        <p className="mt-1 text-sm text-[#6E3B2A]">
          {lang === 'id'
            ? 'Semua konfigurasi kamera dan pengaturan disimpan secara lokal di localStorage browser Anda.'
            : 'All camera profiles and settings are persisted locally in your browser localStorage.'}
        </p>
      </div>

      <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-5 shadow-[4px_4px_0px_#4C2215]">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-[#4C2215] mb-1.5">
              {lang === 'id' ? 'Bahasa Antarmuka' : 'Interface Language'}
            </label>
            <select
              value={gateway.language}
              onChange={(e) => onUpdateGateway({ ...gateway, language: e.target.value as Language })}
              className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 text-xs font-semibold text-[#4C2215] focus:bg-white focus:outline-none"
            >
              <option value="id">Bahasa Indonesia</option>
              <option value="en">English</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#4C2215] mb-1.5">
              {lang === 'id' ? 'Format Unduhan Snapshot' : 'Snapshot Download Format'}
            </label>
            <select
              value={gateway.snapshotFormat}
              onChange={(e) =>
                onUpdateGateway({ ...gateway, snapshotFormat: e.target.value as 'png' | 'jpeg' })
              }
              className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 text-xs font-semibold text-[#4C2215] focus:bg-white focus:outline-none"
            >
              <option value="png">PNG (Lossless)</option>
              <option value="jpeg">JPEG (92% Quality)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#4C2215] mb-1.5">
              {lang === 'id' ? 'Auto-Reconnect saat Stream Terputus' : 'Auto-Reconnect Interval'}
            </label>
            <select
              value={gateway.autoReconnectSec}
              onChange={(e) =>
                onUpdateGateway({ ...gateway, autoReconnectSec: parseInt(e.target.value, 10) })
              }
              className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 text-xs font-semibold text-[#4C2215] focus:bg-white focus:outline-none"
            >
              <option value={0}>{lang === 'id' ? 'Nonaktif' : 'Disabled'}</option>
              <option value={5}>5 {lang === 'id' ? 'detik' : 'seconds'}</option>
              <option value={15}>15 {lang === 'id' ? 'detik' : 'seconds'}</option>
              <option value={30}>30 {lang === 'id' ? 'detik' : 'seconds'}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#4C2215] mb-1.5">
              WebRTC STUN Server
            </label>
            <input
              type="text"
              value={gateway.stunServer}
              onChange={(e) => onUpdateGateway({ ...gateway, stunServer: e.target.value })}
              placeholder="stun:stun.l.google.com:19302"
              className="w-full rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-2 font-mono text-xs text-[#4C2215] focus:bg-white focus:outline-none"
            />
          </div>
        </div>
      </section>

      <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-4 shadow-[4px_4px_0px_#4C2215]">
        <h2 className="font-display text-sm font-bold text-[#4C2215]">
          {lang === 'id' ? 'Cadangkan & Pulihkan Daftar Kamera' : 'Backup & Restore Camera List'}
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-2 rounded-md border-2 border-[#4C2215] bg-[#E5A632] px-4 py-2 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#D69622] transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            {lang === 'id' ? 'Ekspor JSON' : 'Export JSON'}
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] px-4 py-2 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#E5A632] transition-colors"
          >
            <Upload className="h-3.5 w-3.5" />
            {lang === 'id' ? 'Impor JSON' : 'Import JSON'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={onResetStorage}
            className="inline-flex items-center gap-2 rounded-md border-2 border-[#4C2215] bg-[#981D26] px-4 py-2 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#7E171F] transition-colors ml-auto"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {lang === 'id' ? 'Hapus Semua Data Lokal' : 'Reset Local Data'}
          </button>
        </div>

        {importStatus && (
          <p className="inline-block rounded border border-[#4C2215] bg-[#E5A632] px-2.5 py-1 font-mono text-xs font-bold text-[#4C2215]">
            {importStatus}
          </p>
        )}
      </section>

      {desktopRelease?.available && (
        <section className="rounded-lg border-2 border-[#4C2215] bg-[#FAF5DC] p-5 space-y-3 shadow-[4px_4px_0px_#4C2215]">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-sm font-bold text-[#4C2215]">
                {lang === 'id' ? 'Aplikasi Desktop Windows (.exe)' : 'Windows Desktop App (.exe)'}
              </h2>
              <p className="mt-1 text-xs text-[#6E3B2A]">
                {lang === 'id'
                  ? `Ekstrak ZIP dan jalankan Oh My RTSP.exe (${Math.round(desktopRelease.sizeBytes / (1024 * 1024))} MB).`
                  : `Extract the ZIP and launch Oh My RTSP.exe (${Math.round(desktopRelease.sizeBytes / (1024 * 1024))} MB).`}
              </p>
            </div>
            <button
              type="button"
              disabled={downloadProgress.active}
              onClick={async () => {
                const total = desktopRelease.sizeBytes;
                const chunkSize = 8 * 1024 * 1024;
                const chunks: BlobPart[] = [];
                setDownloadProgress({ active: true, percent: 0, error: null });
                try {
                  let offset = 0;
                  while (offset < total) {
                    const length = Math.min(chunkSize, total - offset);
                    const res = await fetch(`/api/desktop/chunk?offset=${offset}&length=${length}`);
                    if (!res.ok) {
                      throw new Error(`HTTP ${res.status}`);
                    }
                    const buf = await res.arrayBuffer();
                    chunks.push(buf);
                    offset += buf.byteLength;
                    setDownloadProgress({
                      active: true,
                      percent: Math.min(100, Math.round((offset / total) * 100)),
                      error: null,
                    });
                  }
                  const blob = new Blob(chunks, { type: 'application/zip' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = 'Oh-My-RTSP-win32-x64.zip';
                  a.click();
                  URL.revokeObjectURL(url);
                  setDownloadProgress({ active: false, percent: 100, error: null });
                } catch (err) {
                  setDownloadProgress({
                    active: false,
                    percent: 0,
                    error: err instanceof Error ? err.message : 'Download failed',
                  });
                }
              }}
              className="inline-flex items-center gap-2 rounded-md border-2 border-[#4C2215] bg-[#E03C30] px-4 py-2 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#C72F24] disabled:opacity-60 transition-colors"
            >
              <MonitorDown className="h-4 w-4" />
              {downloadProgress.active
                ? `${lang === 'id' ? 'Mengunduh' : 'Downloading'} ${downloadProgress.percent}%`
                : lang === 'id'
                ? 'Unduh Oh-My-RTSP-win32-x64.zip'
                : 'Download Oh-My-RTSP-win32-x64.zip'}
            </button>
          </div>
          {downloadProgress.error && (
            <p className="inline-block rounded border border-[#4C2215] bg-[#981D26] px-2.5 py-1 font-mono text-xs font-bold text-[#FAF5DC]">
              {downloadProgress.error}
            </p>
          )}
        </section>
      )}
    </div>
  );
};
