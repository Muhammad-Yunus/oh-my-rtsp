export type StreamProtocol =
  | 'auto'
  | 'webrtc-whep'
  | 'go2rtc-webrtc'
  | 'go2rtc-mse'
  | 'hls'
  | 'mjpeg'
  | 'ws-fmp4'
  | 'recamera-ws'
  | 'rtsp'
  | 'webcam'
  | 'test-pattern';

export type GatewayType =
  | 'integrated-backend'
  | 'none'
  | 'go2rtc-webrtc'
  | 'go2rtc-mse'
  | 'mediamtx-whep'
  | 'mediamtx-hls'
  | 'custom-ws';

export type GridLayout = '1x1' | '2x2' | '3x3' | '4x4';

export type AppTab = 'monitor' | 'inspector' | 'gateway' | 'settings';

export type Language = 'id' | 'en';

export interface CameraStream {
  id: string;
  name: string;
  url: string;
  protocol: StreamProtocol;
  muted: boolean;
  autoPlay: boolean;
  createdAt: number;
}

export interface StreamTelemetry {
  status: 'idle' | 'connecting' | 'live' | 'error' | 'needs-gateway';
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number | null;
  latencyMs: number | null;
  codec: string | null;
  droppedFrames: number;
  errorMessage: string | null;
  resolvedUrl: string | null;
  activeProtocol: string | null;
}

export interface GatewaySettings {
  type: GatewayType;
  baseUrl: string;
  stunServer: string;
  autoReconnectSec: number;
  snapshotFormat: 'png' | 'jpeg';
  language: Language;
}

export interface ParsedRtspInfo {
  isValid: boolean;
  scheme: string;
  username: string;
  passwordMasked: string;
  hasCredentials: boolean;
  host: string;
  port: number | null;
  path: string;
  query: string;
  streamSlug: string;
  detectedProtocol: StreamProtocol;
  rawUrl: string;
}

export interface ParsedSdpMedia {
  mediaType: string;
  port: number;
  protocol: string;
  payloadTypes: string[];
  codecName: string | null;
  clockRate: number | null;
  encodingParams: string | null;
  controlUri: string | null;
  fmtp: Record<string, string>;
  h264Profile: string | null;
  webCodecsString: string | null;
  rawAttributes: string[];
}

export interface ParsedSdpResult {
  sessionName: string;
  origin: string;
  connection: string;
  mediaTracks: ParsedSdpMedia[];
  rawLines: number;
}
