import { create } from 'zustand';
import { User } from '../types';

// Define the shape of your authentication state
interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  // Increments on every logout, so work started in one session can tell that it
  // has ended (even if someone else has signed in since).
  sessionEpoch: number;
  setUser: (user: User | null) => void;
  setToken: (token: string | null) => void;
  logout: () => void;
}

// Create the Zustand store
export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  token: null,
  isAuthenticated: false,
  sessionEpoch: 0,
  setUser: (user) => set({ user }),
  setToken: (token) => set({ token, isAuthenticated: !!token }),
  logout: () => set((state) => ({
    user: null,
    token: null,
    isAuthenticated: false,
    sessionEpoch: state.sessionEpoch + 1,
  })),
}));
