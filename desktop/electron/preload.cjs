const { contextBridge, ipcRenderer } = require('electron');

// Strict allowlists for IPC security (never expose raw ipcRenderer)
const ALLOWED_INVOKE_CHANNELS = new Set([
  'get_app_data_dir',
  'save_app_data',
  'load_app_data',
  'delete_app_data',
  'get_game_scheduler_state',
  'save_game_scheduler_state',
  'save_secure_item',
  'load_secure_item',
  'delete_secure_item',
  'is_secure_storage_available',
  'get_autostart_enabled',
  'set_autostart_enabled',
  'hide_companion',
  'show_companion',
  'toggle_companion',
  'minimize_window',
  'toggle_maximize_window',
  'is_window_maximized',
  'set_window_fullscreen',
  'is_window_fullscreen',
  'set_always_on_top',
  'set_click_through',
  'set_animation_paused',
  'restore_and_focus_companion',
  'open_dashboard',
  'exit_vcamp',
  'cleanup_complete',
  'start_window_drag',
  'end_window_drag',
  'update_window_layout',
  'get_desktop_bounds',
  'get_window_position',
  'set_window_position',
  'get_cursor_position',
  'get_virtual_desktop_bounds',
  'get_available_monitors',
  'get_desktop_windows',
  'start_native_walk',
  'start_native_run',
  'start_native_vertical_walk',
  'start_native_diagonal_walk',
  'start_native_wander',
  'start_native_follow_cursor',
  'start_native_jump',
  'start_native_circle',
  'move_robot_to',
  'move_robot_relative',
  'move_robot_to_edge',
  'move_robot_home',
  'stop_native_movement',
  'get_device_identity',
  'get_system_idle_seconds',
  'show_desktop_notification',
  'get_runtime_diagnostics',
  'check_for_updates',
  'download_update',
  'install_update',
  'open_logs_folder',
]);

const ALLOWED_EVENT_CHANNELS = new Set([
  'vcamp:companion-visibility',
  'vcamp:pause-animation',
  'vcamp:resume-animation',
  'vcamp:open-settings',
  'vcamp:open-dashboard',
  'vcamp:autostart-changed',
  'vcamp:cleanup-before-exit',
  'vcamp:os-power-event',
  'vcamp:movement-step',
  'vcamp:movement-direction',
  'vcamp:movement-stopped',
  'vcamp:window-moved',
  'vcamp:window-maximized-changed',
  'vcamp:window-fullscreen-changed',
  'vcamp:backend-status',
  'vcamp:update-status',
]);

// Synchronous initial runtime info passed via Chromium additionalArguments
function readArgValue(prefix) {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : '';
}

const initialBackendUrl = readArgValue('--vcamp-backend-url=');
const initialAppVersion = readArgValue('--vcamp-app-version=') || '1.0.0';
const initialStartedMinimized = readArgValue('--vcamp-start-minimized=') === '1';
const rawGameTestModeArg = readArgValue('--vcamp-game-test-mode=');
const initialGameTestMode =
  rawGameTestModeArg === '1' ? true : rawGameTestModeArg === '0' ? false : undefined;

contextBridge.exposeInMainWorld('vcampDesktop', {
  isElectron: true,
  platform: process.platform,
  appVersion: initialAppVersion,
  startedMinimized: initialStartedMinimized,
  ...(typeof initialGameTestMode === 'boolean' ? { gameTestMode: initialGameTestMode } : {}),
  getBackendUrl: () => initialBackendUrl,
  invoke: (channel, payload) => {
    if (typeof channel !== 'string' || !ALLOWED_INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`Blocked disallowed IPC channel: ${String(channel)}`));
    }
    const safePayload =
      payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    return ipcRenderer.invoke(`vcamp:${channel}`, safePayload);
  },
  on: (channel, listener) => {
    if (typeof channel !== 'string' || !ALLOWED_EVENT_CHANNELS.has(channel) || typeof listener !== 'function') {
      return () => {};
    }
    const wrapped = (_event, data) => listener(data);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  showNotification: (title, body) => {
    ipcRenderer
      .invoke('vcamp:show_desktop_notification', {
        title: String(title || 'VDart Companion'),
        body: String(body || ''),
      })
      .catch(() => {});
  },
});
