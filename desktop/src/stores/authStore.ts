import { create } from 'zustand';
import { apiClient } from '../services/apiClient';
import { attendanceService } from '../services/attendanceService';
import { localDataService } from '../services/localDataService';
import { useCompanionStore } from './companionStore';
import { useConversationStore } from './conversationStore';
import { gameScheduler } from '../games/shared/gameScheduler';

export interface EmployeeUser {
  id: number;
  email: string;
  username: string;
  full_name: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'EMPLOYEE';
  department: string;
  mode?: 'enterprise' | 'local';
}

const ACTIVE_EMP_KEY = 'vcamp_active_employee_id';
const AUTO_RESUME_KEY = 'vcamp_auto_resume_allowed';
const cachedEmpKey = (empId: number) => `vcamp_cached_employee_${empId}`;

function readActiveEmpId(): number | null {
  try {
    const raw = localStorage.getItem(ACTIVE_EMP_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function isAutoResumeAllowed(): boolean {
  try {
    return localStorage.getItem(AUTO_RESUME_KEY) === '1';
  } catch {
    return false;
  }
}

function persistAuthMeta(user: EmployeeUser): void {
  try {
    localStorage.setItem(ACTIVE_EMP_KEY, String(user.id));
    localStorage.setItem(AUTO_RESUME_KEY, '1');
  } catch {}
  void localDataService.saveItem(ACTIVE_EMP_KEY, user.id);
  void localDataService.saveItem(AUTO_RESUME_KEY, true);
  void localDataService.saveItem(cachedEmpKey(user.id), user);
}

async function resolveActiveEmpIdAsync(): Promise<number | null> {
  const fromLocal = readActiveEmpId();
  if (fromLocal) return fromLocal;
  const fromDisk = await localDataService.loadItem<number | null>(ACTIVE_EMP_KEY, null);
  return fromDisk && Number.isFinite(Number(fromDisk)) ? Number(fromDisk) : null;
}

async function resolveAutoResumeAllowedAsync(): Promise<boolean> {
  if (isAutoResumeAllowed()) return true;
  const fromDisk = await localDataService.loadItem<boolean>(AUTO_RESUME_KEY, false);
  return Boolean(fromDisk);
}

async function clearAutoResumeMeta(): Promise<void> {
  try {
    localStorage.setItem(AUTO_RESUME_KEY, '0');
    localStorage.removeItem(ACTIVE_EMP_KEY);
  } catch {}
  await localDataService.saveItem(AUTO_RESUME_KEY, false);
  await localDataService.deleteItem(ACTIVE_EMP_KEY);
}

interface AuthStore {
  isAuthenticated: boolean;
  employee: EmployeeUser | null;
  token: string | null;
  authMode: 'enterprise' | 'local';
  isLoading: boolean;
  error: string | null;

  login: (loginStr: string, password: string) => Promise<boolean>;
  register: (data: {
    email: string;
    username: string;
    full_name: string;
    password: string;
    department?: string;
  }) => Promise<boolean>;
  startLocalSession: (data: { full_name: string; department?: string; email?: string }) => void;
  logout: () => Promise<void>;
  checkAuth: () => Promise<boolean>;
  clearError: () => void;
}

let boundUnauthorizedListener = false;
let boundOnlineRevalidateListener = false;

const TEST_LOGIN_POPUP_PREFIX = 'vcamp_test_login_popup_';

function markTestLoginPopupKey(empId: number) {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(`${TEST_LOGIN_POPUP_PREFIX}${empId}`, '1');
    }
  } catch {}
}

function clearTestLoginPopupKeys() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const key = window.sessionStorage.key(i);
        if (key && key.startsWith(TEST_LOGIN_POPUP_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {}
}

function triggerTestInviteIfNewAuthSession(empId: number, alreadyAuthed: boolean) {
  if (alreadyAuthed) return;
  try {
    const key = `${TEST_LOGIN_POPUP_PREFIX}${empId}`;
    if (typeof window !== 'undefined' && window.sessionStorage?.getItem(key)) {
      return;
    }
    window.sessionStorage?.setItem(key, '1');
  } catch {}
  gameScheduler.markFreshTestLogin(empId);
}

export const useAuthStore = create<AuthStore>((set, get) => {
  if (typeof window !== 'undefined' && !boundUnauthorizedListener) {
    boundUnauthorizedListener = true;

    apiClient.setUnauthorizedRefresher(async (failedToken) => {
      const allowed = await resolveAutoResumeAllowedAsync();
      const empId = get().employee?.id || (await resolveActiveEmpIdAsync());
      if (!allowed || !empId) return null;
      const resumed = await attendanceService.tryResumeSessionWithDevice(empId, failedToken);
      if (!resumed) return null;
      persistAuthMeta(resumed.employee);
      set({
        isAuthenticated: true,
        employee: resumed.employee,
        token: resumed.token,
        authMode: 'enterprise',
        error: null,
      });
      return resumed.token;
    });

    window.addEventListener('vcamp:auth-unauthorized', () => {
      apiClient.setToken(null);
      set({
        isAuthenticated: false,
        employee: null,
        token: null,
        authMode: 'enterprise',
        error: 'Session expired. Please sign in again.',
      });
    });
  }

  return {
    isAuthenticated: false,
    employee: null,
    token: apiClient.getToken(),
    authMode: 'enterprise',
    isLoading: false,
    error: null,

    login: async (loginStr, password) => {
      set({ isLoading: true, error: null });
      try {
        const data = await apiClient.post('/auth/login', { login: loginStr, password });
        apiClient.setToken(data.access_token);
        const user: EmployeeUser = {
          id: data.employee_id,
          email: data.email,
          username: data.username,
          full_name: data.full_name,
          role: data.role,
          department: data.department,
          mode: 'enterprise',
        };
        persistAuthMeta(user);
        markTestLoginPopupKey(user.id);
        gameScheduler.markFreshTestLogin(user.id);
        set({
          isAuthenticated: true,
          employee: user,
          token: data.access_token,
          authMode: 'enterprise',
          isLoading: false,
          error: null,
        });
        void useCompanionStore.getState().syncFromBackendProfile();
        return true;
      } catch (err: any) {
        set({
          isLoading: false,
          error: err.message || 'Invalid credentials or unable to connect to VCamp cloud server.',
        });
        return false;
      }
    },

    register: async (registerData) => {
      set({ isLoading: true, error: null });
      try {
        const data = await apiClient.post('/auth/register', registerData);
        apiClient.setToken(data.access_token);
        const user: EmployeeUser = {
          id: data.employee_id,
          email: data.email,
          username: data.username,
          full_name: data.full_name,
          role: data.role,
          department: data.department,
          mode: 'enterprise',
        };
        persistAuthMeta(user);
        markTestLoginPopupKey(user.id);
        gameScheduler.markFreshTestLogin(user.id);
        set({
          isAuthenticated: true,
          employee: user,
          token: data.access_token,
          authMode: 'enterprise',
          isLoading: false,
          error: null,
        });
        void useCompanionStore.getState().syncFromBackendProfile();
        return true;
      } catch (err: any) {
        set({ isLoading: false, error: err.message || 'Registration failed' });
        return false;
      }
    },

    // Kept solely as a fallback for browser UI tests when no server is running
    startLocalSession: (data) => {
      const cleanName = data.full_name.trim() || 'Desktop User';
      const user: EmployeeUser = {
        id: 1,
        email: (data.email || 'local@vcamp.desktop').trim(),
        username: cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'desktop_user',
        full_name: cleanName,
        role: 'EMPLOYEE',
        department: (data.department || 'General').trim(),
        mode: 'local',
      };
      const localTok = `local_${Date.now()}`;
      apiClient.setToken(localTok);
      markTestLoginPopupKey(user.id);
      gameScheduler.markFreshTestLogin(user.id);
      set({
        isAuthenticated: true,
        employee: user,
        token: localTok,
        authMode: 'local',
        isLoading: false,
        error: null,
      });
    },

    logout: async () => {
      await attendanceService.shutdownSession('logout');
      await clearAutoResumeMeta();
      clearTestLoginPopupKeys();
      gameScheduler.clearActiveAccount();
      useConversationStore.getState().resetForAccount();
      const compState = useCompanionStore.getState();
      compState.setIsChatOpen(false);
      compState.setIsDashboardOpen(false);
      const token = apiClient.getToken();
      if (token && !token.startsWith('local_')) {
        try {
          await apiClient.post('/auth/logout');
        } catch {}
      }
      apiClient.setToken(null);
      set({
        isAuthenticated: false,
        employee: null,
        token: null,
        authMode: 'enterprise',
        error: null,
      });
    },

    checkAuth: async () => {
      const token = await apiClient.hydrateToken();
      const activeEmpId = await resolveActiveEmpIdAsync();
      const autoResume = await resolveAutoResumeAllowedAsync();

      const bindOnlineRevalidate = () => {
        if (typeof window !== 'undefined' && !boundOnlineRevalidateListener) {
          boundOnlineRevalidateListener = true;
          window.addEventListener('online', () => {
            void get().checkAuth();
          });
        }
      };

      if (token && !token.startsWith('local_')) {
        try {
          const user = await apiClient.get<EmployeeUser>('/auth/me');
          const resolvedUser: EmployeeUser = { ...user, mode: 'enterprise' };
          persistAuthMeta(resolvedUser);
          triggerTestInviteIfNewAuthSession(resolvedUser.id, get().isAuthenticated);
          set({
            isAuthenticated: true,
            employee: resolvedUser,
            token,
            authMode: 'enterprise',
            error: null,
          });
          void useCompanionStore.getState().syncFromBackendProfile();
          return true;
        } catch (err: any) {
          const msg = String(err?.message || '');
          const isNetworkDrop = /network|timed out|unable to reach/i.test(msg);
          if (isNetworkDrop && activeEmpId) {
            const cachedUser = await localDataService.loadItem<EmployeeUser | null>(
              cachedEmpKey(activeEmpId),
              null
            );
            if (cachedUser && cachedUser.id === activeEmpId) {
              triggerTestInviteIfNewAuthSession(cachedUser.id, get().isAuthenticated);
              set({
                isAuthenticated: true,
                employee: { ...cachedUser, mode: 'enterprise' },
                token,
                authMode: 'enterprise',
                error: null,
              });
              bindOnlineRevalidate();
              return true;
            }
          }
          if (!isNetworkDrop && autoResume && activeEmpId) {
            const resumed = await attendanceService.tryResumeSessionWithDevice(activeEmpId, token);
            if (resumed) {
              persistAuthMeta(resumed.employee);
              triggerTestInviteIfNewAuthSession(resumed.employee.id, get().isAuthenticated);
              set({
                isAuthenticated: true,
                employee: resumed.employee,
                token: resumed.token,
                authMode: 'enterprise',
                error: null,
              });
              void useCompanionStore.getState().syncFromBackendProfile();
              return true;
            }
          }
          if (!isNetworkDrop) {
            apiClient.setToken(null);
          }
          set({
            isAuthenticated: false,
            employee: null,
            token: isNetworkDrop ? token : null,
            authMode: 'enterprise',
            error: isNetworkDrop ? msg : 'Session expired. Please sign in again.',
          });
          return false;
        }
      }

      if (autoResume && activeEmpId) {
        const resumed = await attendanceService.tryResumeSessionWithDevice(activeEmpId, null);
        if (resumed) {
          persistAuthMeta(resumed.employee);
          triggerTestInviteIfNewAuthSession(resumed.employee.id, get().isAuthenticated);
          set({
            isAuthenticated: true,
            employee: resumed.employee,
            token: resumed.token,
            authMode: 'enterprise',
            error: null,
          });
          void useCompanionStore.getState().syncFromBackendProfile();
          return true;
        }
        const cachedUser = await localDataService.loadItem<EmployeeUser | null>(
          cachedEmpKey(activeEmpId),
          null
        );
        if (cachedUser && cachedUser.id === activeEmpId && typeof navigator !== 'undefined' && navigator.onLine === false) {
          triggerTestInviteIfNewAuthSession(cachedUser.id, get().isAuthenticated);
          set({
            isAuthenticated: true,
            employee: { ...cachedUser, mode: 'enterprise' },
            token: null,
            authMode: 'enterprise',
            error: null,
          });
          bindOnlineRevalidate();
          return true;
        }
      }

      set({
        isAuthenticated: false,
        employee: null,
        token: null,
        authMode: 'enterprise',
      });
      return false;
    },

    clearError: () => set({ error: null }),
  };
});
