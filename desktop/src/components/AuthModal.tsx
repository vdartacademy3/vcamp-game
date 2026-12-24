import React, { useEffect, useState } from 'react';
import { useAuthStore } from '../stores/authStore';
import { apiClient, CloudHealthResult } from '../services/apiClient';
import { isDesktopApp } from '../services/desktopBridge';
import { exit_vcamp_app, hide_companion_window } from '../services/tauriHelpers';
import {
  ArrowRight,
  KeyRound,
  Loader2,
  Mail,
  Minimize2,
  Power,
  RefreshCw,
  Server,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';

interface AuthModalProps {
  onSuccess?: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({ onSuccess }) => {
  const { login, register, isLoading, error, clearError } = useAuthStore();
  const isNativeDesktop = isDesktopApp();
  const [isRegister, setIsRegister] = useState(false);
  const [showAdvancedServer, setShowAdvancedServer] = useState(false);

  const [serverUrl, setServerUrl] = useState(apiClient.getBaseUrl());
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [department, setDepartment] = useState('Engineering');

  const [health, setHealth] = useState<CloudHealthResult>({
    reachable: false,
    status: 'connecting',
    message: 'Checking cloud connection...',
  });
  const [checkingHealth, setCheckingHealth] = useState(false);

  const verifyConnection = async () => {
    setCheckingHealth(true);
    apiClient.setBaseUrl(serverUrl);
    const res = await apiClient.checkCloudHealth();
    setHealth(res);
    setCheckingHealth(false);
  };

  useEffect(() => {
    void verifyConnection();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    apiClient.setBaseUrl(serverUrl);

    if (isRegister) {
      if (!loginIdentifier || !password || !fullName || !username) return;
      const ok = await register({
        email: loginIdentifier.trim(),
        username: username.trim(),
        full_name: fullName.trim(),
        password,
        department: department.trim() || 'Engineering',
      });
      if (ok) onSuccess?.();
    } else {
      if (!loginIdentifier || !password) return;
      const ok = await login(loginIdentifier.trim(), password);
      if (ok) onSuccess?.();
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-2 ${
        isNativeDesktop ? 'bg-transparent' : 'bg-slate-900/25 backdrop-blur-sm p-4'
      }`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[440px] max-h-[calc(100vh-16px)] overflow-y-auto bg-white border border-vcamp-border rounded-2xl p-5 shadow-corporate text-vcamp-text space-y-4"
      >
        {/* Draggable Desktop Header */}
        <div
          data-tauri-drag-region
          className="flex items-center justify-between gap-3 cursor-move select-none"
          title="Drag to move window"
        >
          <div data-tauri-drag-region className="flex items-center gap-3 pointer-events-none">
            <div className="w-10 h-10 rounded-xl bg-vcamp-primary text-white font-bold text-lg flex items-center justify-center shadow-sm shrink-0">
              V
            </div>
            <div>
              <h2 className="text-base font-bold text-vcamp-text leading-tight">
                VCamp Desktop
              </h2>
              <p className="text-xs text-vcamp-muted">
                VDart Workplace Companion • Cloud Sign In
              </p>
            </div>
          </div>

          {isNativeDesktop && (
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => void hide_companion_window()}
                className="p-1.5 rounded-lg text-vcamp-muted hover:text-vcamp-text hover:bg-slate-100 transition-colors"
                title="Minimize to Tray"
              >
                <Minimize2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void exit_vcamp_app()}
                className="p-1.5 rounded-lg text-vcamp-muted hover:text-vcamp-error hover:bg-red-50 transition-colors"
                title="Quit VCamp"
              >
                <Power className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Cloud Connection Status */}
        <div
          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-[11px] ${
            health.reachable
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : health.status === 'connecting'
              ? 'bg-vcamp-secondary border-blue-200 text-vcamp-primary'
              : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}
        >
          <span className="flex items-center gap-1.5 font-medium truncate">
            {health.reachable ? (
              <Wifi className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">
              {health.reachable
                ? `Connected to VCamp Cloud (${health.latencyMs ?? 0}ms)`
                : health.message || 'Connecting to VCamp Cloud...'}
            </span>
          </span>
          <button
            type="button"
            onClick={() => void verifyConnection()}
            disabled={checkingHealth}
            className="p-1 rounded hover:bg-white/60 shrink-0"
            title="Check Cloud Connection"
          >
            <RefreshCw className={`w-3 h-3 ${checkingHealth ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {error && (
          <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-vcamp-error text-xs flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-vcamp-error shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div className="flex p-1 bg-slate-100 rounded-xl border border-vcamp-border">
            <button
              type="button"
              onClick={() => {
                setIsRegister(false);
                clearError();
              }}
              className={`flex-1 py-1.5 rounded-lg font-semibold ${
                !isRegister ? 'bg-white text-vcamp-primary shadow-sm' : 'text-vcamp-muted'
              }`}
            >
              Employee Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setIsRegister(true);
                clearError();
              }}
              className={`flex-1 py-1.5 rounded-lg font-semibold ${
                isRegister ? 'bg-white text-vcamp-primary shadow-sm' : 'text-vcamp-muted'
              }`}
            >
              Register Account
            </button>
          </div>

          {isRegister && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-vcamp-text font-semibold mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  placeholder="Full Name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-vcamp-border rounded-xl text-vcamp-text outline-none focus:border-vcamp-primary"
                />
              </div>
              <div>
                <label className="block text-vcamp-text font-semibold mb-1">Username</label>
                <input
                  type="text"
                  required
                  placeholder="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-vcamp-border rounded-xl text-vcamp-text outline-none focus:border-vcamp-primary"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-vcamp-text font-semibold mb-1">
              {isRegister ? 'Work Email' : 'Email or Username'}
            </label>
            <div className="flex items-center gap-2 px-3 py-2 bg-white border border-vcamp-border rounded-xl focus-within:border-vcamp-primary">
              <Mail className="w-3.5 h-3.5 text-vcamp-primary shrink-0" />
              <input
                type={isRegister ? 'email' : 'text'}
                required
                placeholder={isRegister ? 'name@company.com' : 'email or username'}
                value={loginIdentifier}
                onChange={(e) => setLoginIdentifier(e.target.value)}
                className="w-full bg-transparent text-vcamp-text outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-vcamp-text font-semibold mb-1">Password</label>
            <div className="flex items-center gap-2 px-3 py-2 bg-white border border-vcamp-border rounded-xl focus-within:border-vcamp-primary">
              <KeyRound className="w-3.5 h-3.5 text-vcamp-primary shrink-0" />
              <input
                type="password"
                required
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-transparent text-vcamp-text outline-none"
              />
            </div>
          </div>

          {isRegister && (
            <div>
              <label className="block text-vcamp-text font-semibold mb-1">Department</label>
              <input
                type="text"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-vcamp-border rounded-xl text-vcamp-text outline-none focus:border-vcamp-primary"
              />
            </div>
          )}

          <div>
            <button
              type="button"
              onClick={() => setShowAdvancedServer((prev) => !prev)}
              className="text-[11px] text-vcamp-muted hover:text-vcamp-primary flex items-center gap-1"
            >
              <Server className="w-3 h-3" />
              <span>{showAdvancedServer ? 'Hide Server Endpoint' : 'Cloud Server Endpoint'}</span>
            </button>
            {showAdvancedServer && (
              <input
                type="url"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                className="mt-1.5 w-full px-3 py-1.5 bg-slate-50 border border-vcamp-border rounded-lg text-[11px] text-vcamp-text outline-none focus:border-vcamp-primary"
              />
            )}
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-2.5 px-4 rounded-xl bg-vcamp-primary hover:bg-vcamp-primaryHover disabled:opacity-50 text-white font-semibold transition-colors flex items-center justify-center gap-2"
          >
            {isLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <>
                <span>{isRegister ? 'Create Account & Sign In' : 'Sign In'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </form>

        <div className="pt-2 border-t border-vcamp-border flex items-center justify-between text-[11px] text-vcamp-muted">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-vcamp-success" />
            DPAPI Protected Session
          </span>
          <span className="font-medium text-vcamp-primary">VCamp Cloud</span>
        </div>
      </div>
    </div>
  );
};
