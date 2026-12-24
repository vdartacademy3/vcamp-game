/**
 * Desktop Companion Runtime & Settings Store
 * Manages visibility, animation pause/resume, overlay behavior, movement physics parameters,
 * multi-monitor selection, and detected OS application windows.
 */
import { create } from 'zustand';
import { localDataService } from '../services/localDataService';

export type MultiMonitorBehavior = 'current_monitor' | 'selected_monitor' | 'entire_desktop';
export type InteractionBehavior = 'chat' | 'wave' | 'action_panel';
export type MovementState =
  | 'IDLE'
  | 'WALKING'
  | 'RUNNING'
  | 'JUMPING'
  | 'FALLING'
  | 'LANDING'
  | 'DANCING'
  | 'TALKING'
  | 'INTERACTING';

export interface DesktopWindowInfo {
  hwnd: number;
  title: string;
  class_name: string;
  process_id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  is_minimized: boolean;
  is_active: boolean;
  z_order: number;
}

export interface WindowPlatform {
  hwnd: number;
  title: string;
  left: number;
  right: number;
  topY: number;
  bottomY: number;
  width: number;
  height: number;
  isActive: boolean;
  zOrder: number;
}

export interface MonitorDisplayInfo {
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale_factor: number;
  is_primary: boolean;
}

export interface CompanionPhysicsSnapshot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  state: MovementState;
  facingDirection: 1 | -1;
  onGround: boolean;
  standingPlatformHwnd: number | null;
  standingPlatformTitle: string | null;
}

export interface DesktopCompanionSettings {
  alwaysOnTop: boolean;
  passiveClickThrough: boolean;
  startWithWindows: boolean;
  startMinimized: boolean;
  autonomousEnabled: boolean;
  behaviorFrequency: number; // 1-10
  walkSpeed: number; // px/s (50-240)
  runSpeed: number; // px/s (180-480)
  jumpHeight: number; // px (60-240)
  animationSpeed: number; // 0.5-2.0
  windowDetectionEnabled: boolean;
  windowInteractionEnabled: boolean;
  multiMonitorBehavior: MultiMonitorBehavior;
  selectedMonitorName: string | null;
  interactionBehavior: InteractionBehavior;
}

const SETTINGS_KEY = 'vcamp_desktop_companion_settings';

export const DEFAULT_DESKTOP_SETTINGS: DesktopCompanionSettings = {
  alwaysOnTop: true,
  passiveClickThrough: false,
  startWithWindows: true,
  startMinimized: false,
  autonomousEnabled: true,
  behaviorFrequency: 5,
  walkSpeed: 110,
  runSpeed: 260,
  jumpHeight: 130,
  animationSpeed: 1.0,
  windowDetectionEnabled: true,
  windowInteractionEnabled: true,
  multiMonitorBehavior: 'current_monitor',
  selectedMonitorName: null,
  interactionBehavior: 'chat',
};

function loadPersistedSettings(): DesktopCompanionSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      return { ...DEFAULT_DESKTOP_SETTINGS, ...JSON.parse(raw) };
    }
  } catch {}
  return { ...DEFAULT_DESKTOP_SETTINGS };
}

function persistSettings(settings: DesktopCompanionSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
  void localDataService.saveItem(SETTINGS_KEY, settings);
}

interface DesktopStore {
  isCompanionVisible: boolean;
  isAnimationPaused: boolean;
  settings: DesktopCompanionSettings;
  availableMonitors: MonitorDisplayInfo[];
  detectedWindows: DesktopWindowInfo[];
  activePlatforms: WindowPlatform[];
  physics: CompanionPhysicsSnapshot;

  setCompanionVisible: (visible: boolean) => void;
  setAnimationPaused: (paused: boolean) => void;
  updateSettings: (patch: Partial<DesktopCompanionSettings>) => void;
  setAvailableMonitors: (monitors: MonitorDisplayInfo[]) => void;
  setDetectedWindows: (windows: DesktopWindowInfo[]) => void;
  setActivePlatforms: (platforms: WindowPlatform[]) => void;
  setPhysicsSnapshot: (physics: CompanionPhysicsSnapshot) => void;
  hydrateDesktopSettings: () => Promise<void>;
}

const initialSettings = loadPersistedSettings();

export const useDesktopStore = create<DesktopStore>((set, get) => ({
  isCompanionVisible: true,
  isAnimationPaused: false,
  settings: initialSettings,
  availableMonitors: [],
  detectedWindows: [],
  activePlatforms: [],
  physics: {
    x: 24,
    y: 650,
    vx: 0,
    vy: 0,
    state: 'IDLE',
    facingDirection: 1,
    onGround: true,
    standingPlatformHwnd: null,
    standingPlatformTitle: null,
  },

  setCompanionVisible: (isCompanionVisible) => set({ isCompanionVisible }),
  setAnimationPaused: (isAnimationPaused) => set({ isAnimationPaused }),

  updateSettings: (patch) => {
    const merged: DesktopCompanionSettings = {
      ...get().settings,
      ...patch,
      behaviorFrequency: Math.max(1, Math.min(10, patch.behaviorFrequency ?? get().settings.behaviorFrequency)),
      walkSpeed: Math.max(40, Math.min(260, patch.walkSpeed ?? get().settings.walkSpeed)),
      runSpeed: Math.max(140, Math.min(500, patch.runSpeed ?? get().settings.runSpeed)),
      jumpHeight: Math.max(50, Math.min(260, patch.jumpHeight ?? get().settings.jumpHeight)),
      animationSpeed: Math.max(0.5, Math.min(2.0, patch.animationSpeed ?? get().settings.animationSpeed)),
    };
    persistSettings(merged);
    set({ settings: merged });
  },

  setAvailableMonitors: (availableMonitors) => set({ availableMonitors }),
  setDetectedWindows: (detectedWindows) => set({ detectedWindows }),
  setActivePlatforms: (activePlatforms) => set({ activePlatforms }),
  setPhysicsSnapshot: (physics) => set({ physics }),

  hydrateDesktopSettings: async () => {
    const saved = await localDataService.loadItem<Partial<DesktopCompanionSettings> | null>(
      SETTINGS_KEY,
      null
    );
    if (saved) {
      const merged = { ...get().settings, ...saved };
      set({ settings: merged });
    }
  },
}));
