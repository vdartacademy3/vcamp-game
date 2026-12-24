/**
 * Window Platform Manager
 * Converts native OS window rectangles into landable, walkable virtual desktop platforms.
 * Handles top-surface collision, platform tracking delta (when user drags a window underneath
 * the companion), obstacle detection, and reachable jump targets.
 */
import type { DesktopWindowInfo, WindowPlatform } from '../stores/desktopStore';

export interface ScreenBoundsRect {
  x: number;
  y: number;
  width: number;
  height: number;
  groundY: number;
}

export class WindowPlatformManager {
  private prevPlatforms = new Map<number, WindowPlatform>();
  private currentPlatforms: WindowPlatform[] = [];

  /**
   * Filters OS windows to usable non-minimized platforms inside desktop bounds.
   * Excludes nearly fullscreen maximized windows when their titlebar sits near the very top edge
   * (less than 90px clearance), because the companion wouldn't have headroom to stand on top.
   */
  public buildPlatforms(
    windows: DesktopWindowInfo[],
    bounds: ScreenBoundsRect,
    companionWidth: number,
    companionHeight: number
  ): WindowPlatform[] {
    const minSurfaceWidth = Math.max(90, companionWidth * 0.65);
    const minHeadroom = bounds.y + Math.min(companionHeight * 0.55, 95);
    const maxPlatformY = bounds.groundY + companionHeight - 24;

    const platforms: WindowPlatform[] = [];

    for (const w of windows) {
      if (w.is_minimized) continue;
      if (w.width < minSurfaceWidth) continue;
      // Top edge must give the character visible room above it and sit above the taskbar ground
      if (w.y < minHeadroom || w.y > maxPlatformY) continue;
      // Must overlap horizontally with active monitor bounds
      const clippedLeft = Math.max(bounds.x, w.x);
      const clippedRight = Math.min(bounds.x + bounds.width, w.x + w.width);
      if (clippedRight - clippedLeft < minSurfaceWidth) continue;

      platforms.push({
        hwnd: w.hwnd,
        title: w.title,
        left: w.x,
        right: w.x + w.width,
        topY: w.y,
        bottomY: w.y + w.height,
        width: w.width,
        height: w.height,
        isActive: w.is_active,
        zOrder: w.z_order,
      });
    }

    // Prioritize top-most z-order windows
    platforms.sort((a, b) => a.zOrder - b.zOrder);
    return platforms;
  }

  public updatePlatforms(
    windows: DesktopWindowInfo[],
    bounds: ScreenBoundsRect,
    companionWidth: number,
    companionHeight: number
  ): WindowPlatform[] {
    const map = new Map<number, WindowPlatform>();
    for (const p of this.currentPlatforms) {
      map.set(p.hwnd, p);
    }
    this.prevPlatforms = map;
    this.currentPlatforms = this.buildPlatforms(windows, bounds, companionWidth, companionHeight);
    return this.currentPlatforms;
  }

  public getPlatforms(): WindowPlatform[] {
    return this.currentPlatforms;
  }

  public getPlatformByHwnd(hwnd: number | null): WindowPlatform | null {
    if (hwnd === null) return null;
    return this.currentPlatforms.find((p) => p.hwnd === hwnd) ?? null;
  }

  /**
   * Computes (dx, dy) displacement since last update if the companion is standing on `hwnd`,
   * allowing smooth riding when the user moves an application window.
   */
  public getPlatformDelta(hwnd: number | null): { dx: number; dy: number } {
    if (hwnd === null) return { dx: 0, dy: 0 };
    const prev = this.prevPlatforms.get(hwnd);
    const curr = this.getPlatformByHwnd(hwnd);
    if (!prev || !curr) return { dx: 0, dy: 0 };
    return {
      dx: curr.left - prev.left,
      dy: curr.topY - prev.topY,
    };
  }

  /**
   * Swept vertical landing check: returns the highest matching platform topY crossed while falling.
   */
  public findLandingPlatform(
    prevFeetY: number,
    nextFeetY: number,
    companionCenterX: number,
    companionHalfWidth: number,
    ignoreHwnd: number | null = null
  ): WindowPlatform | null {
    if (nextFeetY < prevFeetY) return null;

    const footMargin = companionHalfWidth * 0.45;
    let best: WindowPlatform | null = null;

    for (const p of this.currentPlatforms) {
      if (ignoreHwnd !== null && p.hwnd === ignoreHwnd) continue;
      // Companion horizontally spans platform top edge
      if (companionCenterX + footMargin < p.left || companionCenterX - footMargin > p.right) {
        continue;
      }
      // Crossed platform top surface downward (with small 8px snap tolerance)
      if (prevFeetY <= p.topY + 8 && nextFeetY >= p.topY) {
        if (!best || p.topY < best.topY) {
          best = p;
        }
      }
    }
    return best;
  }

  /**
   * Checks if companion is walking toward an upcoming window side boundary and can jump onto/over it.
   */
  public findObstacleAhead(
    companionX: number,
    companionFeetY: number,
    companionWidth: number,
    direction: 1 | -1,
    lookaheadPx = 42,
    maxJumpReachPx = 180
  ): WindowPlatform | null {
    const frontEdgeX = direction > 0 ? companionX + companionWidth : companionX;
    for (const p of this.currentPlatforms) {
      // Platform top sits higher than current feet and within jump height
      const riseNeeded = companionFeetY - p.topY;
      if (riseNeeded <= 14 || riseNeeded > maxJumpReachPx) continue;
      // Companion's body overlaps platform vertically
      if (companionFeetY < p.topY || companionFeetY - 120 > p.bottomY) continue;

      if (direction > 0) {
        const dist = p.left - frontEdgeX;
        if (dist >= -12 && dist <= lookaheadPx) return p;
      } else {
        const dist = frontEdgeX - p.right;
        if (dist >= -12 && dist <= lookaheadPx) return p;
      }
    }
    return null;
  }

  /**
   * Picks a reachable window platform nearby for autonomous window exploration.
   */
  public findNearbyTargetPlatform(
    companionCenterX: number,
    companionFeetY: number,
    currentHwnd: number | null,
    maxJumpHeight: number
  ): WindowPlatform | null {
    const candidates = this.currentPlatforms.filter((p) => {
      if (p.hwnd === currentHwnd) return false;
      const verticalNeed = companionFeetY - p.topY;
      if (verticalNeed > maxJumpHeight * 1.15) return false;
      const pCenter = (p.left + p.right) / 2;
      return Math.abs(pCenter - companionCenterX) < 620;
    });
    if (candidates.length === 0) return null;
    candidates.sort(
      (a, b) =>
        Math.abs((a.left + a.right) / 2 - companionCenterX) -
        Math.abs((b.left + b.right) / 2 - companionCenterX)
    );
    return candidates[0];
  }
}

export const windowPlatformManager = new WindowPlatformManager();
