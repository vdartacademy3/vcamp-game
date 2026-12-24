/**
 * Desktop native helper functions wrapping Electron IPC & Tauri commands cleanly.
 */
import {
  invokeDesktopCommand,
  showNativeDesktopNotification,
} from './desktopBridge';

export interface NativeDeviceIdentity {
  fingerprint_hash: string;
  device_label: string;
  os_version: string;
}

export const get_autostart_enabled = (): Promise<boolean> =>
  invokeDesktopCommand<boolean>('get_autostart_enabled', undefined, false);

export const set_autostart_enabled = (enabled: boolean): Promise<boolean> =>
  invokeDesktopCommand<boolean>('set_autostart_enabled', { enabled }, false);

export const hide_companion_window = (): Promise<void> =>
  invokeDesktopCommand<void>('hide_companion', undefined, undefined);

export const show_companion_window = (): Promise<void> =>
  invokeDesktopCommand<void>('show_companion', undefined, undefined);

export const minimize_companion_window = (): Promise<void> =>
  invokeDesktopCommand<void>('minimize_window', undefined, undefined);

export const toggle_maximize_window = (): Promise<boolean> =>
  invokeDesktopCommand<boolean>('toggle_maximize_window', undefined, false);

export const is_window_maximized = (): Promise<boolean> =>
  invokeDesktopCommand<boolean>('is_window_maximized', undefined, false);

export const set_always_on_top = (enabled: boolean): Promise<boolean> =>
  invokeDesktopCommand<boolean>('set_always_on_top', { enabled }, enabled);

export const set_click_through = (enabled: boolean): Promise<boolean> =>
  invokeDesktopCommand<boolean>('set_click_through', { enabled }, enabled);

export const set_native_animation_paused = (paused: boolean): Promise<boolean> =>
  invokeDesktopCommand<boolean>('set_animation_paused', { paused }, paused);

export const exit_vcamp_app = (): Promise<void> =>
  invokeDesktopCommand<void>('exit_vcamp', undefined, undefined);

export const get_native_device_identity = (): Promise<NativeDeviceIdentity | null> =>
  invokeDesktopCommand<NativeDeviceIdentity | null>('get_device_identity', undefined, null);

export const get_system_idle_seconds = (): Promise<number> =>
  invokeDesktopCommand<number>('get_system_idle_seconds', undefined, 0);

export const show_desktop_notification = (title: string, body: string): void =>
  showNativeDesktopNotification(title, body);
