import { create } from 'zustand';
import type { DocumentSummary, ImportWarning, RecoveryEntry, Viewport, WorkspaceType } from '../types';

export type LibraryWorkspaceFilter = WorkspaceType | 'all';

export type ThemeMode = 'light' | 'dark' | 'high-contrast' | 'system';
export type DialogKind = 'home' | 'export' | 'settings' | 'shortcuts' | 'import-warnings' | 'command-palette' | 'backups' | 'recovery' | 'confirm' | null;
export type InspectorTab = 'style' | 'page' | 'layers';

export interface Toast {
  id: string;
  kind: 'info' | 'success' | 'error' | 'warning';
  message: string;
}

export interface PresenterState {
  active: boolean;
  index: number;
  startedAt: number;
  showNotes: boolean;
  showTimer: boolean;
  blank: boolean;
  tool: 'none' | 'laser' | 'spotlight' | 'pen';
  penColor: string;
}

export interface DialogData {
  warnings?: ImportWarning[];
  title?: string;
  message?: string;
  sourceName?: string;
  documentId?: string;
  confirmLabel?: string;
  onConfirm?: () => void;
  [key: string]: unknown;
}

interface WorkspaceState {
  theme: ThemeMode;
  leftPanelWidth: number;
  rightPanelWidth: number;
  rightPanelOpen: boolean;
  pageNavigatorOpen: boolean;
  notesOpen: boolean;
  inspectorTab: InspectorTab;
  activeLayerId: string | null;
  view: Viewport;
  showRulers: boolean;
  activeDialog: DialogKind;
  dialogData: DialogData;
  presenter: PresenterState;
  toasts: Toast[];
  library: DocumentSummary[];
  libraryLoading: boolean;
  libraryLoaded: boolean;
  libraryQuery: string;
  librarySort: 'recent' | 'title' | 'created' | 'favorite';
  libraryWorkspace: LibraryWorkspaceFilter;
  recovery: RecoveryEntry[];
  autosaveState: 'idle' | 'saving' | 'saved' | 'error';
  lastAutosaveAt: number | null;
  shortcutOverrides: Record<string, string[]>;
  isFullscreen: boolean;
  homeRequested: boolean;
  boardMode: boolean;

  setTheme: (theme: ThemeMode) => void;
  setLayout: (patch: Partial<Pick<WorkspaceState, 'leftPanelWidth' | 'rightPanelWidth' | 'rightPanelOpen' | 'pageNavigatorOpen' | 'notesOpen' | 'showRulers'>>) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setActiveLayerId: (id: string | null) => void;
  setView: (view: Viewport) => void;
  openDialog: (dialog: DialogKind, data?: DialogData) => void;
  closeDialog: () => void;
  toast: (kind: Toast['kind'], message: string) => void;
  dismissToast: (id: string) => void;
  setLibrary: (docs: DocumentSummary[]) => void;
  setLibraryQuery: (query: string) => void;
  setLibrarySort: (sort: WorkspaceState['librarySort']) => void;
  setLibraryWorkspace: (filter: LibraryWorkspaceFilter) => void;
  setRecovery: (entries: RecoveryEntry[]) => void;
  setAutosaveState: (state: WorkspaceState['autosaveState'], at?: number | null) => void;
  setShortcutOverrides: (overrides: Record<string, string[]>) => void;
  startPresenter: (index?: number) => void;
  stopPresenter: () => void;
  setPresenterIndex: (index: number) => void;
  patchPresenter: (patch: Partial<PresenterState>) => void;
  setFullscreen: (fullscreen: boolean) => void;
  setBoardMode: (v: boolean) => void;
  setHomeRequested: (v: boolean) => void;
  applyPreferences: (prefs: Record<string, unknown>) => void;
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => ({
  theme: 'light',
  leftPanelWidth: 48,
  rightPanelWidth: 288,
  rightPanelOpen: true,
  pageNavigatorOpen: true,
  notesOpen: true,
  inspectorTab: 'style',
  activeLayerId: null,
  view: { x: 0, y: 0, scale: 1 },
  showRulers: false,
  activeDialog: null,
  dialogData: {},
  presenter: { active: false, index: 0, startedAt: 0, showNotes: false, showTimer: true, blank: false, tool: 'none', penColor: '#EF4444' },
  toasts: [],
  library: [],
  libraryLoading: false,
  libraryLoaded: false,
  libraryQuery: '',
  librarySort: 'recent',
  libraryWorkspace: 'all',
  recovery: [],
  autosaveState: 'idle',
  lastAutosaveAt: null,
  shortcutOverrides: {},
  isFullscreen: false,
  homeRequested: false,
  boardMode: false,

  setTheme: (theme) => set({ theme }),
  setLayout: (patch) => set(patch),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setActiveLayerId: (activeLayerId) => set({ activeLayerId }),
  setView: (view) => {
    const prev = get().view;
    if (Math.abs(prev.x - view.x) < 0.01 && Math.abs(prev.y - view.y) < 0.01 && Math.abs(prev.scale - view.scale) < 0.0001) return;
    set({ view });
  },
  openDialog: (dialog, data = {}) => set({ activeDialog: dialog, dialogData: data }),
  closeDialog: () => set({ activeDialog: null, dialogData: {} }),
  toast: (kind, message) => {
    const id = `toast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    set({ toasts: [...get().toasts.slice(-3), { id, kind, message }] });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4200);
    }
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  setLibrary: (library) => set({ library, libraryLoaded: true, libraryLoading: false }),
  setLibraryQuery: (libraryQuery) => set({ libraryQuery }),
  setLibrarySort: (librarySort) => set({ librarySort }),
  setLibraryWorkspace: (libraryWorkspace) => set({ libraryWorkspace }),
  setRecovery: (recovery) => set({ recovery }),
  setAutosaveState: (autosaveState, at) => set({ autosaveState, ...(at !== undefined ? { lastAutosaveAt: at } : {}) }),
  setShortcutOverrides: (shortcutOverrides) => set({ shortcutOverrides }),
  startPresenter: (index = 0) =>
    set({ presenter: { ...get().presenter, active: true, index, startedAt: Date.now(), blank: false, tool: 'none', showNotes: false } }),
  stopPresenter: () => set({ presenter: { ...get().presenter, active: false, blank: false, tool: 'none' } }),
  setPresenterIndex: (index) => set({ presenter: { ...get().presenter, index, blank: false } }),
  patchPresenter: (patch) => set({ presenter: { ...get().presenter, ...patch } }),
  setFullscreen: (isFullscreen) => set({ isFullscreen }),
  setBoardMode: (boardMode) => set({ boardMode }),
  setHomeRequested: (homeRequested) => set({ homeRequested }),
  applyPreferences: (prefs) => {
    const patch: Partial<WorkspaceState> = {};
    if (typeof prefs.theme === 'string' && ['light', 'dark', 'high-contrast', 'system'].includes(prefs.theme)) patch.theme = prefs.theme as ThemeMode;
    if (typeof prefs.rightPanelWidth === 'number') patch.rightPanelWidth = Math.max(220, Math.min(520, prefs.rightPanelWidth));
    if (typeof prefs.rightPanelOpen === 'boolean') patch.rightPanelOpen = prefs.rightPanelOpen;
    if (typeof prefs.pageNavigatorOpen === 'boolean') patch.pageNavigatorOpen = prefs.pageNavigatorOpen;
    if (typeof prefs.showRulers === 'boolean') patch.showRulers = prefs.showRulers;
    if (typeof prefs.notesOpen === 'boolean') patch.notesOpen = prefs.notesOpen;
    if (prefs.shortcutOverrides && typeof prefs.shortcutOverrides === 'object') patch.shortcutOverrides = prefs.shortcutOverrides as Record<string, string[]>;
    set(patch);
  },
}));
