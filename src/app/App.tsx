// Application shell: theme resolution, preference loading, autosave and
// shortcut wiring, the editor layout (top bar, tool rail, canvas, inspector,
// page navigator, status bar), notes panel, toasts, dialogs and presenter.

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useDocumentStore, selectActivePage } from '../stores/documentStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { getPreferences, listDocuments, setPreference } from '../services/storage';
import { loadRecoveryEntries } from '../services/documentActions';
import { useShortcuts } from '../hooks/useShortcuts';
import { useAutosave } from '../hooks/useAutosave';
import { TopBar } from '../panels/TopBar';
import { NavigationSidebar } from '../panels/NavigationSidebar';
import { Toolbar } from '../panels/Toolbar';
import { Inspector } from '../panels/Inspector';
import { StatusBar } from '../panels/StatusBar';
import { PageNavigator } from '../panels/PageNavigator';
import { CanvasHost } from '../workspace/CanvasHost';
import { BoardBar } from '../workspace/BoardMode';
import { HomeScreen } from '../workspace/HomeScreen';
import { PresenterOverlay } from '../workspace/PresenterOverlay';
import { Dialogs } from '../dialogs/Dialogs';

function resolveTheme(theme: string): string {
  if (theme !== 'system') return theme;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function Toasts() {
  const toasts = useWorkspaceStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed bottom-12 right-3 z-[90] flex w-[340px] flex-col gap-2" aria-live="polite">
      {toasts.map((toast) => {
        const Icon = toast.kind === 'success' ? CheckCircle2 : toast.kind === 'error' ? XCircle : toast.kind === 'warning' ? AlertTriangle : Info;
        const color = toast.kind === 'success' ? 'text-success' : toast.kind === 'error' ? 'text-danger' : toast.kind === 'warning' ? 'text-warn' : 'text-accent';
        return (
          <div key={toast.id} className="sk-anim-toast pointer-events-auto flex items-start gap-2.5 rounded-lg border border-line bg-elevated px-3 py-2.5 shadow-float" role="status">
            <Icon size={17} className={`mt-0.5 shrink-0 ${color}`} />
            <p className="min-w-0 flex-1 text-sm text-ink">{toast.message}</p>
            <button
              type="button"
              aria-label="Dismiss notification"
              className="shrink-0 rounded p-0.5 text-muted hover:bg-hover hover:text-ink"
              onClick={() => useWorkspaceStore.getState().dismissToast(toast.id)}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function NotesPanel() {
  const page = useDocumentStore((s) => selectActivePage(s));
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft(page?.notes ?? ''), [page?.id]);
  if (!page) return null;
  return (
    <section aria-label="Page notes" className="flex h-28 shrink-0 flex-col border-t border-line bg-panel">
      <h2 className="px-3 pt-2 text-2xs font-semibold uppercase tracking-wide text-faint">Notes — {page.title?.trim() || 'this page'}</h2>
      <textarea
        aria-label="Page notes"
        className="min-h-0 flex-1 resize-none bg-transparent px-3 py-1.5 text-sm text-ink outline-none"
        placeholder="Page notes… (saved with the document)"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== page.notes) useDocumentStore.getState().updatePage(page.id, { notes: draft }, 'Edit notes');
        }}
      />
    </section>
  );
}

export function App() {
  const doc = useDocumentStore((s) => s.doc);
  const theme = useWorkspaceStore((s) => s.theme);
  const rightPanelOpen = useWorkspaceStore((s) => s.rightPanelOpen);
  const pageNavigatorOpen = useWorkspaceStore((s) => s.pageNavigatorOpen);
  const notesOpen = useWorkspaceStore((s) => s.notesOpen);
  const presenterActive = useWorkspaceStore((s) => s.presenter.active);
  const boardMode = useWorkspaceStore((s) => s.boardMode);
  const homeRequested = useWorkspaceStore((s) => s.homeRequested);
  const savedAt = useDocumentStore((s) => s.savedAt);
  const libraryQuery = useWorkspaceStore((s) => s.libraryQuery);
  const librarySort = useWorkspaceStore((s) => s.librarySort);
  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useShortcuts();
  useAutosave();

  // Theme attribute + system changes.
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(theme);
    };
    apply();
    if (theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener?.('change', apply);
    return () => mq.removeEventListener?.('change', apply);
  }, [theme]);

  // Responsive desktop behavior: on narrow windows start with the inspector
  // closed so the canvas keeps the space (it can be reopened from the top bar).
  useEffect(() => {
    if (window.innerWidth < 1150) {
      useWorkspaceStore.getState().setLayout({ rightPanelOpen: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load persisted preferences once.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const prefs = await getPreferences();
        if (!cancelled) useWorkspaceStore.getState().applyPreferences(prefs);
      } catch {
        // Defaults remain; storage errors surface on the next write.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Refresh the recent-documents library when context changes.
  const refreshLibrary = useCallback(async () => {
    try {
      const docs = await listDocuments(libraryQuery, librarySort);
      useWorkspaceStore.getState().setLibrary(docs);
    } catch {
      useWorkspaceStore.getState().setLibrary([]);
    }
  }, [libraryQuery, librarySort]);

  useEffect(() => { void refreshLibrary(); }, [refreshLibrary, savedAt, homeRequested]);
  useEffect(() => { void loadRecoveryEntries(); }, [Boolean(doc)]);

  const onResizeDown = (e: React.PointerEvent) => {
    e.preventDefault();
    resizeRef.current = { startX: e.clientX, startWidth: useWorkspaceStore.getState().rightPanelWidth };
    const move = (ev: PointerEvent) => {
      const start = resizeRef.current;
      if (!start) return;
      const next = Math.max(220, Math.min(520, start.startWidth + (start.startX - ev.clientX)));
      useWorkspaceStore.getState().setLayout({ rightPanelWidth: next });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      void setPreference('rightPanelWidth', useWorkspaceStore.getState().rightPanelWidth);
      resizeRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const showHome = !doc || homeRequested;

  return (
    <div className="flex h-full flex-col bg-app text-ink">
      {showHome ? (
        <HomeScreen />
      ) : boardMode ? (
        <main className="relative flex min-h-0 flex-1 flex-col">
          <CanvasHost />
          <BoardBar />
        </main>
      ) : (
        <>
          <TopBar />
          <div className="flex min-h-0 flex-1">
            <NavigationSidebar />
            <Toolbar />
            <main className="flex min-w-0 flex-1 flex-col">
              <CanvasHost />
              {notesOpen && <NotesPanel />}
            </main>
            {rightPanelOpen && (
              <>
                <div
                  role="separator"
                  aria-label="Resize inspector panel"
                  aria-orientation="vertical"
                  tabIndex={0}
                  className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-accent"
                  onPointerDown={onResizeDown}
                />
                <Inspector />
              </>
            )}
          </div>
          {pageNavigatorOpen && <PageNavigator />}
          <StatusBar />
        </>
      )}
      <Dialogs />
      <Toasts />
      {presenterActive && doc && <PresenterOverlay />}
    </div>
  );
}
