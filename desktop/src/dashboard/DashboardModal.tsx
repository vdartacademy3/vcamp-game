import React, { useState, useEffect } from 'react';
import {
  Sparkles,
  Users,
  User,
  LogOut,
  X,
  Minimize2,
  Maximize2,
  Minus,
} from 'lucide-react';
import { useCompanionStore } from '../stores/companionStore';
import { useAuthStore } from '../stores/authStore';
import { isDesktopApp, listenDesktopEvent } from '../services/desktopBridge';
import {
  is_window_maximized,
  minimize_companion_window,
  toggle_maximize_window,
} from '../services/tauriHelpers';
import { MyCompanionTab } from './tabs/MyCompanionTab';
import { EmployeeAvatarTab } from './tabs/EmployeeAvatarTab';
import { EmployeeAccountTab } from './tabs/EmployeeAccountTab';

export type EmployeeWorkspaceTab = 'companion' | 'avatar' | 'account';

export const DashboardModal: React.FC = () => {
  const {
    isDashboardOpen,
    setIsDashboardOpen,
    activeDashboardTab,
    setActiveDashboardTab,
    companionNickname,
  } = useCompanionStore();
  const { employee, authMode, logout } = useAuthStore();

  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!isDesktopApp()) return;
    void is_window_maximized().then(setIsMaximized);
    let unlisten = () => {};
    void listenDesktopEvent<{ maximized?: boolean }>('vcamp:window-maximized-changed', (p) => {
      setIsMaximized(Boolean(p?.maximized));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten();
  }, []);

  if (!isDashboardOpen) return null;

  const validTabs: EmployeeWorkspaceTab[] = ['companion', 'avatar', 'account'];
  const activeTab: EmployeeWorkspaceTab = validTabs.includes(activeDashboardTab as EmployeeWorkspaceTab)
    ? (activeDashboardTab as EmployeeWorkspaceTab)
    : 'companion';

  const navItems: Array<{ id: EmployeeWorkspaceTab; label: string; icon: any }> = [
    { id: 'companion', label: 'My Companion', icon: Sparkles },
    { id: 'avatar', label: 'Avatar', icon: Users },
    { id: 'account', label: 'Account', icon: User },
  ];

  const isNativeDesktop = isDesktopApp();

  const handleLogout = async () => {
    if (isMaximized) {
      await toggle_maximize_window();
    }
    await logout();
    setIsDashboardOpen(false);
  };

  const handleExitDashboard = async () => {
    if (isMaximized) {
      await toggle_maximize_window();
    }
    setIsDashboardOpen(false);
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center ${
        isNativeDesktop ? (isMaximized ? 'bg-slate-100 p-0' : 'bg-transparent p-1 sm:p-2') : 'bg-slate-900/30 backdrop-blur-sm p-2 sm:p-4'
      }`}
    >
      <div
        className={`relative w-full bg-white border border-vcamp-border shadow-corporate flex flex-col overflow-hidden text-vcamp-text font-sans ${
          isMaximized ? 'h-full max-w-none rounded-none' : 'max-w-5xl h-[calc(100vh-16px)] max-h-[760px] rounded-2xl'
        }`}
      >
        {/* Top Header */}
        <div
          data-tauri-drag-region
          className="flex items-center justify-between px-5 py-3.5 bg-white border-b border-vcamp-border shrink-0"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-vcamp-primary flex items-center justify-center font-bold text-white shadow-sm shrink-0">
              {companionNickname.charAt(0).toUpperCase() || 'V'}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-vcamp-text truncate">
                  {companionNickname} • Personal Companion
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] bg-vcamp-secondary text-vcamp-primary font-semibold uppercase">
                  {authMode === 'enterprise' ? 'Connected' : 'Desktop'}
                </span>
              </div>
              <p className="text-[11px] text-vcamp-muted truncate">
                {employee ? employee.full_name : 'Employee Companion Settings'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleExitDashboard()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-vcamp-border bg-white hover:bg-slate-50 text-xs font-medium text-vcamp-text"
              title="Return to Compact Floating Mode"
            >
              <Minimize2 className="w-3.5 h-3.5 text-vcamp-primary" />
              <span className="hidden sm:inline">Compact Mode</span>
            </button>
            {isNativeDesktop && (
              <>
                <button
                  type="button"
                  onClick={() => void minimize_companion_window()}
                  data-testid="dashboard-minimize-btn"
                  className="p-1.5 rounded-lg text-vcamp-muted hover:text-vcamp-text hover:bg-slate-100"
                  title="Minimize Window"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void toggle_maximize_window().then(setIsMaximized)}
                  data-testid="dashboard-maximize-btn"
                  className="p-1.5 rounded-lg text-vcamp-muted hover:text-vcamp-text hover:bg-slate-100"
                  title={isMaximized ? 'Restore Window Size' : 'Maximize Window'}
                >
                  <Maximize2 className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleExitDashboard()}
              className="p-1.5 rounded-lg text-vcamp-muted hover:text-vcamp-text hover:bg-slate-100"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Minimal Employee Workspace Body */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          <nav className="w-52 bg-slate-50/70 border-r border-vcamp-border p-3 flex flex-col justify-between select-none shrink-0">
            <div className="space-y-1">
              {navItems.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`dashboard-tab-${tab.id}`}
                    onClick={() => setActiveDashboardTab(tab.id)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                      isActive
                        ? 'bg-vcamp-secondary text-vcamp-primary border border-blue-200'
                        : 'text-vcamp-muted hover:text-vcamp-text hover:bg-white'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive ? 'text-vcamp-primary' : 'text-vcamp-muted'
                      }`}
                    />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleLogout}
              data-testid="dashboard-logout-btn"
              className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold text-vcamp-error hover:bg-red-50 transition-colors"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span>Logout</span>
            </button>
          </nav>

          <main className="flex-1 p-5 sm:p-6 overflow-y-auto bg-slate-50/40">
            {activeTab === 'companion' && (
              <MyCompanionTab onNavigateAvatar={() => setActiveDashboardTab('avatar')} />
            )}
            {activeTab === 'avatar' && <EmployeeAvatarTab />}
            {activeTab === 'account' && <EmployeeAccountTab />}
          </main>
        </div>
      </div>
    </div>
  );
};
