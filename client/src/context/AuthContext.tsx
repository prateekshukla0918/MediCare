import React, { createContext, useContext, useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { User, UserRole } from '../types';

interface AuthContextType {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  demoEnabled: boolean;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (data: any) => Promise<void>;
  logout: () => Promise<boolean>;
  switchDemoUser: (role: UserRole) => Promise<boolean>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  // Existing fetch callers use this value to detect an active session. The credential stays in the HttpOnly cookie.
  const token = user ? 'cookie-session' : null;
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const refreshUser = async () => {
    try {
      const res = await fetch('/api/auth/me');
      if (res.ok) {
        const data = await res.json();
        setUser(data.user);
      } else {
        setUser(null);
      }
    } catch (err) {
      console.error('Error fetching current user:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    localStorage.removeItem('mediconnect_token');
    void refreshUser();
    if (!import.meta.env.DEV) return;
    const controller = new AbortController();
    fetch('/api/auth/demo-status', { signal: controller.signal })
      .then(async (response) => response.ok && (await response.json()).enabled === true)
      .then(setDemoEnabled)
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const login = async (email: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MediConnect-Session': 'cookie' },
      body: JSON.stringify({ email, password }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to login');
    }

    setUser(data.user);
  };

  const register = async (formData: any) => {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MediConnect-Session': 'cookie' },
      body: JSON.stringify(formData),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to register');
    }

    setUser(data.user);
  };

  const logout = async () => {
    try {
      const res = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'X-MediConnect-Session': 'cookie' },
      });
      if (!res.ok) throw new Error('Logout failed');
      queryClient.clear();
      setUser(null);
      return true;
    } catch {
      window.alert('Could not sign out. Please try again.');
      return false;
    }
  };

  // Instant 1-click test persona switcher
  const switchDemoUser = async (role: UserRole) => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/switch-demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MediConnect-Session': 'cookie' },
        body: JSON.stringify({ role }),
      });

      if (!res.ok) {
        throw new Error('Failed to switch demo account');
      }

      const data = await res.json();
      queryClient.clear();
      setUser(data.user);
      return true;
    } catch (err) {
      console.error('Demo switch error:', err);
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: !!user,
        demoEnabled,
        isLoading,
        login,
        register,
        logout,
        switchDemoUser,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
