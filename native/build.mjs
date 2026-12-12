import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const nativeDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(nativeDir);

await build({
  entryPoints: [path.join(root, 'server.ts')],
  outfile: path.join(nativeDir, 'server.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  minify: true,
  legalComments: 'none',
  define: {
    'process.env.NODE_ENV': '"production"',
    'import.meta.url': '__importMetaUrl',
  },
  banner: {
    js: "const __importMetaUrl = require('url').pathToFileURL(__filename).href;",
  },
  plugins: [
    {
      name: 'stub-vite',
      setup(buildApi) {
        buildApi.onResolve({ filter: /^vite$/ }, () => ({ path: 'vite', namespace: 'stub-vite' }));
        buildApi.onLoad({ filter: /.*/, namespace: 'stub-vite' }, () => ({
          contents: 'export function createServer() { throw new Error("Vite is unavailable in the native build."); }',
          loader: 'js',
        }));
      },
    },
  ],
  logLevel: 'warning',
});

const edge = path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const chrome = path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe');
const browser = fs.existsSync(edge) ? edge : chrome;
const png = path.join(nativeDir, 'icon.png');
const page = path.join(nativeDir, 'render-icon.html');
execFileSync(browser, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  `--user-data-dir=${path.join(nativeDir, '.icon-profile')}`,
  '--default-background-color=00000000',
  '--window-size=1024,1024',
  `--screenshot=${png}`,
  pathToFileURL(page).href,
], { stdio: 'inherit' });

const icon = path.join(nativeDir, 'oh-my-rtsp.ico');
execFileSync('powershell.exe', [
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(nativeDir, 'make-icon.ps1'),
  '-SourcePath', png,
], { stdio: 'inherit' });

const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
execFileSync(csc, [
  '/nologo', '/target:winexe', '/optimize+', '/platform:anycpu',
  `/out:${path.join(nativeDir, 'OhMyRTSP.exe')}`,
  `/win32icon:${icon}`,
  `/resource:${icon},OhMyRTSP.LauncherIcon`,
  '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Net.Http.dll',
  path.join(nativeDir, 'Launcher.cs'),
], { stdio: 'inherit' });

console.log('OhMyRTSP.exe built');
