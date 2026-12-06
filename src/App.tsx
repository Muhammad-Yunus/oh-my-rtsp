import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Menu,
  Monitor,
  Play,
  Plus,
  Search,
  Server,
  Square,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {
  AppTab,
  CameraStream,
  GatewaySettings,
  GridLayout,
} from './types/stream';
import { parseRtspUrl } from './utils/rtspParser';
import { t } from './utils/i18n';
import { CameraTile } from './components/CameraTile';
import { CameraModal } from './components/CameraModal';
import { SdpInspectorView } from './components/SdpInspectorView';
import { GatewayHelperView } from './components/GatewayHelperView';
import { SettingsView } from './components/SettingsView';

const STORAGE_CAMERAS_KEY = 'camgrid_rtsp_cameras_v1';
const STORAGE_GRID_KEY = 'camgrid_rtsp_grid_slots_v1';
const STORAGE_LAYOUT_KEY = 'camgrid_rtsp_layout_v1';
const STORAGE_GATEWAY_KEY = 'camgrid_rtsp_gateway_v2';

const DEFAULT_GATEWAY: GatewaySettings = {
  type: 'integrated-backend',
  baseUrl: 'http://localhost:1984',
  stunServer: 'stun:stun.l.google.com:19302',
  autoReconnectSec: 0,
  snapshotFormat: 'png',
  language: 'id',
};

const INITIAL_CAMERAS: CameraStream[] = [
  {
    id: 'cam-smpte-diag',
    name: 'Sinyal Uji SMPTE 30fps',
    url: 'local://test-pattern',
    protocol: 'test-pattern',
    muted: true,
    autoPlay: true,
    createdAt: 1,
  },
  {
    id: 'cam-hls-mux',
    name: 'Contoh HLS Public Stream',
    url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
    protocol: 'hls',
    muted: true,
    autoPlay: false,
    createdAt: 2,
  },
  {
    id: 'cam-rtsp-sample',
    name: 'Contoh Kamera RTSP LAN',
    url: 'rtsp://admin:password@192.168.1.64:554/Streaming/Channels/101',
    protocol: 'auto',
    muted: true,
    autoPlay: false,
    createdAt: 3,
  },
];

const GRID_CAPACITY: Record<GridLayout, number> = {
  '1x1': 1,
  '2x2': 4,
  '3x3': 9,
  '4x4': 16,
};

function safeLoadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('monitor');
  const [cameras, setCameras] = useState<CameraStream[]>(() =>
    safeLoadJson<CameraStream[]>(STORAGE_CAMERAS_KEY, INITIAL_CAMERAS)
  );
  const [gridSlots, setGridSlots] = useState<(string | null)[]>(() =>
    safeLoadJson<(string | null)[]>(STORAGE_GRID_KEY, ['cam-smpte-diag', null, null, null])
  );
  const [layout, setLayout] = useState<GridLayout>(() =>
    safeLoadJson<GridLayout>(STORAGE_LAYOUT_KEY, '2x2')
  );
  const [gateway, setGateway] = useState<GatewaySettings>(() =>
    safeLoadJson<GatewaySettings>(STORAGE_GATEWAY_KEY, DEFAULT_GATEWAY)
  );

  const [selectedSlot, setSelectedSlot] = useState<number>(0);
  const [maximizedSlot, setMaximizedSlot] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [quickUrl, setQuickUrl] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingCamera, setEditingCamera] = useState<CameraStream | null>(null);

  const [playTrigger, setPlayTrigger] = useState(0);
  const [stopTrigger, setStopTrigger] = useState(0);
  const [snapshotTrigger, setSnapshotTrigger] = useState(0);

  const lang = gateway.language;
  const dict = t(lang);

  useEffect(() => {
    localStorage.setItem(STORAGE_CAMERAS_KEY, JSON.stringify(cameras));
  }, [cameras]);

  useEffect(() => {
    localStorage.setItem(STORAGE_GRID_KEY, JSON.stringify(gridSlots));
  }, [gridSlots]);

  useEffect(() => {
    localStorage.setItem(STORAGE_LAYOUT_KEY, JSON.stringify(layout));
  }, [layout]);

  useEffect(() => {
    localStorage.setItem(STORAGE_GATEWAY_KEY, JSON.stringify(gateway));
  }, [gateway]);

  const capacity = GRID_CAPACITY[layout];

  const normalizedSlots = useMemo(() => {
    const arr: (CameraStream | null)[] = [];
    for (let i = 0; i < capacity; i++) {
      const id = gridSlots[i] || null;
      arr.push(id ? cameras.find((c) => c.id === id) || null : null);
    }
    return arr;
  }, [capacity, gridSlots, cameras]);

  const filteredCameras = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return cameras;
    return cameras.filter(
      (c) => c.name.toLowerCase().includes(q) || c.url.toLowerCase().includes(q)
    );
  }, [cameras, searchQuery]);

  const assignCameraToSlot = (cameraId: string, targetSlot = selectedSlot) => {
    const safeSlot = targetSlot < capacity ? targetSlot : 0;
    setGridSlots((prev) => {
      const next = [...prev];
      while (next.length < capacity) next.push(null);
      next[safeSlot] = cameraId;
      return next;
    });
    setSelectedSlot(safeSlot);
    setActiveTab('monitor');
    setSidebarOpen(false);
  };

  const handleSaveCamera = (
    data: Omit<CameraStream, 'id' | 'createdAt'>,
    existingId?: string
  ) => {
    if (existingId) {
      setCameras((prev) =>
        prev.map((c) => (c.id === existingId ? { ...c, ...data } : c))
      );
      return;
    }

    const newCam: CameraStream = {
      ...data,
      id: `cam-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
    };
    setCameras((prev) => [newCam, ...prev]);

    // Put in selected slot if empty, otherwise first empty slot, else selected slot
    const currentInSelected = gridSlots[selectedSlot];
    if (!currentInSelected) {
      assignCameraToSlot(newCam.id, selectedSlot);
    } else {
      const emptyIdx = Array.from({ length: capacity }).findIndex((_, idx) => !gridSlots[idx]);
      assignCameraToSlot(newCam.id, emptyIdx !== -1 ? emptyIdx : selectedSlot);
    }
  };

  const handleQuickUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = quickUrl.trim();
    if (!raw) return;
    const parsed = parseRtspUrl(raw);
    const newCam: CameraStream = {
      id: `cam-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: parsed.host ? `${parsed.host}` : 'Stream Baru',
      url: raw,
      protocol: 'auto',
      muted: true,
      autoPlay: true,
      createdAt: Date.now(),
    };
    setCameras((prev) => [newCam, ...prev]);
    assignCameraToSlot(newCam.id, selectedSlot);
    setQuickUrl('');
  };

  const loadBuiltInSource = (type: 'webcam' | 'test-pattern') => {
    const url = type === 'webcam' ? 'local://webcam' : 'local://test-pattern';
    const existing = cameras.find((c) => c.url === url);
    if (existing) {
      assignCameraToSlot(existing.id, selectedSlot);
      return;
    }
    const cam: CameraStream = {
      id: `cam-${type}-${Date.now()}`,
      name: type === 'webcam' ? dict.webcamName : dict.testSignalName,
      url,
      protocol: type,
      muted: true,
      autoPlay: true,
      createdAt: Date.now(),
    };
    setCameras((prev) => [cam, ...prev]);
    assignCameraToSlot(cam.id, selectedSlot);
  };

  const handleDeleteCamera = (id: string) => {
    setCameras((prev) => prev.filter((c) => c.id !== id));
    setGridSlots((prev) => prev.map((slotId) => (slotId === id ? null : slotId)));
  };

  const handleClearSlot = (slotIdx: number) => {
    setGridSlots((prev) => {
      const next = [...prev];
      next[slotIdx] = null;
      return next;
    });
    if (maximizedSlot === slotIdx) {
      setMaximizedSlot(null);
    }
  };

  const handleResetStorage = () => {
    localStorage.removeItem(STORAGE_CAMERAS_KEY);
    localStorage.removeItem(STORAGE_GRID_KEY);
    localStorage.removeItem(STORAGE_LAYOUT_KEY);
    localStorage.removeItem(STORAGE_GATEWAY_KEY);
    setCameras(INITIAL_CAMERAS);
    setGridSlots(['cam-smpte-diag', null, null, null]);
    setLayout('2x2');
    setGateway(DEFAULT_GATEWAY);
    setMaximizedSlot(null);
  };

  const gridColsClass =
    maximizedSlot !== null || layout === '1x1'
      ? 'grid-cols-1'
      : layout === '2x2'
      ? 'grid-cols-1 md:grid-cols-2'
      : layout === '3x3'
      ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';

  return (
    <div className="flex min-h-screen flex-col bg-[#F2EAC5] text-[#4C2215]">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-8 border-b-2 border-[#4C2215] bg-[#FAF5DC] px-4 lg:px-6">
        {/* Zone 1: Single text element wordmark */}
        <div className="flex items-center gap-3 shrink-0">
          {activeTab === 'monitor' && (
            <button
              type="button"
              onClick={() => setSidebarOpen((s) => !s)}
              aria-label="Toggle camera sidebar"
              className="flex h-9 w-9 items-center justify-center rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#E5A632] lg:hidden"
            >
              {sidebarOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          )}
          <a
            href="#monitor"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('monitor');
            }}
            className="inline-flex items-center gap-2.5 font-display text-lg font-extrabold tracking-tight text-[#4C2215] whitespace-nowrap shrink-0"
          >
            <svg
              viewBox="0 0 32 32"
              className="h-7 w-7 shrink-0"
              aria-hidden="true"
            >
              <rect x="3" y="8" width="26" height="19" rx="4" fill="#E5A632" stroke="#4C2215" strokeWidth="2.5" />
              <rect x="8" y="4" width="9" height="4" rx="1.5" fill="#FAF5DC" stroke="#4C2215" strokeWidth="2.5" />
              <circle cx="16" cy="17.5" r="6" fill="#FAF5DC" stroke="#4C2215" strokeWidth="2.5" />
              <circle cx="16" cy="17.5" r="2.5" fill="#4C2215" />
              <circle cx="24" cy="12" r="1.8" fill="#E03C30" />
            </svg>
            <span>{dict.brand}</span>
          </a>
        </div>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav className="flex items-center gap-5 md:gap-7 overflow-x-auto text-sm font-semibold">
          {(
            [
              ['monitor', dict.navMonitor],
              ['inspector', dict.navInspector],
              ['gateway', dict.navGateway],
              ['settings', dict.navSettings],
            ] as [AppTab, string][]
          ).map(([key, label]) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`relative py-3.5 text-xs sm:text-sm transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'text-[#E03C30] font-bold'
                    : 'text-[#6E3B2A] hover:text-[#4C2215]'
                }`}
              >
                {label}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-[3px] bg-[#E03C30]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary CTA */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => {
              setEditingCamera(null);
              setModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E03C30] px-3.5 py-1.5 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#C93025] active:translate-x-[1px] active:translate-y-[1px] active:shadow-[1px_1px_0px_#4C2215] transition-all whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{dict.addCamera}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      {activeTab === 'monitor' && (
        <div className="flex flex-1 overflow-hidden relative">
          {/* Left Directory Sidebar (272px) */}
          <aside
            className={`${
              sidebarOpen ? 'fixed inset-y-14 left-0 z-30 flex shadow-[4px_0px_0px_#4C2215]' : 'hidden'
            } lg:static lg:flex w-[276px] shrink-0 flex-col border-r-2 border-[#4C2215] bg-[#FAF5DC]`}
          >
            <div className="p-3.5 border-b-2 border-[#4C2215]">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#7B4734]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={dict.searchPlaceholder}
                  className="w-full rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] py-1.5 pl-8 pr-3 text-xs font-medium text-[#4C2215] placeholder:text-[#845340] focus:bg-[#FFFBF0] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-5">
              {/* Saved Camera Directory */}
              <div>
                <div className="flex items-center justify-between px-1 mb-2">
                  <h2 className="font-display text-xs font-bold text-[#4C2215]">
                    {dict.savedCameras}
                  </h2>
                  <span className="rounded border border-[#4C2215] bg-[#E5A632] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#4C2215] tabular-nums">
                    {filteredCameras.length}
                  </span>
                </div>

                {filteredCameras.length === 0 ? (
                  <p className="px-2 py-4 text-xs text-[#7B4734]">{dict.noCamerasFound}</p>
                ) : (
                  <div className="space-y-1.5">
                    {filteredCameras.map((cam) => {
                      const parsed = parseRtspUrl(cam.url);
                      const inActiveGrid = normalizedSlots.some((s) => s?.id === cam.id);
                      return (
                        <div
                          key={cam.id}
                          className={`group flex items-center justify-between gap-2 rounded-md border-2 px-2.5 py-2 transition-all ${
                            inActiveGrid
                              ? 'border-[#4C2215] bg-[#E5A632] text-[#4C2215] shadow-[2px_2px_0px_#4C2215]'
                              : 'border-transparent hover:border-[#4C2215] hover:bg-[#F2EAC5] text-[#4C2215]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => assignCameraToSlot(cam.id)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="truncate text-xs font-bold text-[#4C2215]">
                              {cam.name}
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[11px] font-medium text-[#6B3726]">
                              {parsed.host || 'local'} · {parsed.detectedProtocol.toUpperCase()}
                            </div>
                          </button>

                          <div className="flex items-center gap-0.5 opacity-85 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity shrink-0">
                            <button
                              type="button"
                              title={dict.edit}
                              onClick={() => {
                                setEditingCamera(cam);
                                setModalOpen(true);
                              }}
                              className="flex h-7 w-7 items-center justify-center rounded border border-transparent hover:border-[#4C2215] hover:bg-[#FAF5DC] text-[#4C2215] text-xs font-bold"
                            >
                              ···
                            </button>
                            <button
                              type="button"
                              title="Hapus"
                              onClick={() => handleDeleteCamera(cam.id)}
                              className="flex h-7 w-7 items-center justify-center rounded border border-transparent hover:border-[#4C2215] hover:bg-[#981D26] hover:text-[#FAF5DC] text-[#981D26]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Browser-Only Local Sources */}
              <div className="border-t-2 border-[#4C2215]/20 pt-4">
                <h2 className="px-1 mb-2 font-display text-xs font-bold text-[#4C2215]">
                  {dict.localSources}
                </h2>
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => loadBuiltInSource('webcam')}
                    className="flex w-full items-center gap-2.5 rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] px-2.5 py-2 text-left text-xs font-semibold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#E5A632] transition-colors"
                  >
                    <Video className="h-3.5 w-3.5 text-[#E03C30] shrink-0" />
                    <span className="truncate">{dict.webcamName}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => loadBuiltInSource('test-pattern')}
                    className="flex w-full items-center gap-2.5 rounded-md border-2 border-[#4C2215] bg-[#F2EAC5] px-2.5 py-2 text-left text-xs font-semibold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#E5A632] transition-colors"
                  >
                    <Monitor className="h-3.5 w-3.5 text-[#981D26] shrink-0" />
                    <span className="truncate">{dict.testSignalName}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Sidebar Gateway Footer Summary */}
            <div className="border-t-2 border-[#4C2215] p-3.5 bg-[#E9DFB2]">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('gateway');
                  setSidebarOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md border-2 border-[#4C2215] bg-[#FAF5DC] px-3 py-2 text-left shadow-[2px_2px_0px_#4C2215] hover:bg-[#E5A632] transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#4C2215]">
                    <Server className="h-3.5 w-3.5 text-[#E03C30] shrink-0" />
                    <span>Gateway RTSP</span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] font-medium text-[#6B3726]">
                    {gateway.type === 'integrated-backend'
                      ? 'Backend Aktif (FFmpeg WS)'
                      : gateway.type === 'none'
                      ? 'Direct Mode (Tanpa relay)'
                      : `${gateway.type} · ${gateway.baseUrl}`}
                  </div>
                </div>
              </button>
            </div>
          </aside>

          {/* Main Grid Viewport */}
          <main className="flex flex-1 flex-col min-w-0">
            {/* Workspace Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-[#4C2215] bg-[#FAF5DC] px-4 py-2.5">
              {/* Quick URL Input Bar */}
              <form onSubmit={handleQuickUrlSubmit} className="flex flex-1 min-w-[260px] max-w-2xl items-center gap-2">
                <input
                  type="text"
                  value={quickUrl}
                  onChange={(e) => setQuickUrl(e.target.value)}
                  placeholder={dict.quickUrlPlaceholder}
                  className="flex-1 rounded-md border-2 border-[#4C2215] bg-[#FFFBF0] px-3 py-1.5 font-mono text-xs text-[#4C2215] placeholder:text-[#845340] focus:bg-white focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-md border-2 border-[#4C2215] bg-[#E5A632] px-3 py-1.5 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#D69622] active:translate-x-[1px] active:translate-y-[1px] active:shadow-[1px_1px_0px_#4C2215] transition-all whitespace-nowrap shrink-0"
                >
                  {dict.loadToSlot} {selectedSlot + 1}
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-2">
                {/* Grid Layout Switcher */}
                <div className="flex items-center gap-0.5 rounded-md border-2 border-[#4C2215] bg-[#E9DFB2] p-0.5 shadow-[2px_2px_0px_#4C2215]">
                  {(['1x1', '2x2', '3x3', '4x4'] as GridLayout[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        setLayout(mode);
                        setMaximizedSlot(null);
                      }}
                      className={`rounded px-2.5 py-1 font-mono text-xs font-bold transition-colors whitespace-nowrap ${
                        layout === mode && maximizedSlot === null
                          ? 'bg-[#4C2215] text-[#F2EAC5]'
                          : 'text-[#4C2215] hover:bg-[#FAF5DC]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>

                {/* Global Stream Actions */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPlayTrigger((c) => c + 1)}
                    className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#E03C30] px-2.5 py-1.5 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#C93025] active:translate-x-[1px] active:translate-y-[1px] transition-all whitespace-nowrap"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span className="hidden sm:inline">{dict.playAll}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStopTrigger((c) => c + 1)}
                    className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#981D26] px-2.5 py-1.5 text-xs font-bold text-[#FAF5DC] shadow-[2px_2px_0px_#4C2215] hover:bg-[#7E171F] active:translate-x-[1px] active:translate-y-[1px] transition-all whitespace-nowrap"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    <span className="hidden sm:inline">{dict.stopAll}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSnapshotTrigger((c) => c + 1)}
                    className="inline-flex items-center gap-1.5 rounded-md border-2 border-[#4C2215] bg-[#FAF5DC] px-2.5 py-1.5 text-xs font-bold text-[#4C2215] shadow-[2px_2px_0px_#4C2215] hover:bg-[#E5A632] active:translate-x-[1px] active:translate-y-[1px] transition-all whitespace-nowrap"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{dict.snapshotAll}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Video Wall Grid */}
            <div className="flex-1 overflow-y-auto p-3.5 lg:p-5">
              <div className={`grid ${gridColsClass} gap-4 h-full min-h-[540px]`}>
                {normalizedSlots.map((cam, idx) => {
                  if (maximizedSlot !== null && maximizedSlot !== idx) {
                    return null;
                  }
                  return (
                    <CameraTile
                      key={`slot-${idx}`}
                      camera={cam}
                      slotIndex={idx}
                      isSelected={selectedSlot === idx}
                      isMaximized={maximizedSlot === idx}
                      gateway={gateway}
                      playTrigger={playTrigger}
                      stopTrigger={stopTrigger}
                      snapshotTrigger={snapshotTrigger}
                      lang={lang}
                      onSelect={setSelectedSlot}
                      onToggleMaximize={(sIdx) =>
                        setMaximizedSlot((curr) => (curr === sIdx ? null : sIdx))
                      }
                      onClearSlot={handleClearSlot}
                      onEditCamera={(c) => {
                        setEditingCamera(c);
                        setModalOpen(true);
                      }}
                      onOpenGateway={() => setActiveTab('gateway')}
                    />
                  );
                })}
              </div>
            </div>
          </main>
        </div>
      )}

      {activeTab === 'inspector' && (
        <main className="flex-1 overflow-y-auto">
          <SdpInspectorView lang={lang} />
        </main>
      )}

      {activeTab === 'gateway' && (
        <main className="flex-1 overflow-y-auto">
          <GatewayHelperView
            gateway={gateway}
            cameras={cameras}
            lang={lang}
            onUpdateGateway={setGateway}
          />
        </main>
      )}

      {activeTab === 'settings' && (
        <main className="flex-1 overflow-y-auto">
          <SettingsView
            gateway={gateway}
            cameras={cameras}
            lang={lang}
            onUpdateGateway={setGateway}
            onImportConfig={(importedCams, importedGateway) => {
              setCameras(importedCams);
              if (importedGateway) setGateway(importedGateway);
            }}
            onResetStorage={handleResetStorage}
          />
        </main>
      )}

      <CameraModal
        isOpen={modalOpen}
        editingCamera={editingCamera}
        lang={lang}
        onClose={() => setModalOpen(false)}
        onSave={handleSaveCamera}
      />
    </div>
  );
}
