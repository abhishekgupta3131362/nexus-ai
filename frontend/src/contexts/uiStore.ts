import { create } from 'zustand';

interface UiState {
  sidebarOpen: boolean;
  darkMode: boolean;
  agentActivity: {
    searching: 'idle' | 'active' | 'done';
    retrieving: 'idle' | 'active' | 'done';
    generating: 'idle' | 'active' | 'done';
  };
  topRagSource: { title: string; relevance: number; documentId?: string } | null;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  toggleDarkMode: () => void;
  setAgentActivity: (activity: UiState['agentActivity']) => void;
  setTopRagSource: (source: UiState['topRagSource']) => void;
}

export const useUiStore = create<UiState>((set) => ({
  sidebarOpen: false,
  darkMode: false,
  agentActivity: {
    searching: 'done',
    retrieving: 'done',
    generating: 'idle',
  },
  topRagSource: null,
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
  toggleDarkMode: () => set((state) => ({ darkMode: !state.darkMode })),
  setAgentActivity: (agentActivity) => set({ agentActivity }),
  setTopRagSource: (topRagSource) => set({ topRagSource }),
}));
