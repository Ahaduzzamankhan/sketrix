// Top application toolbar: home, undo/redo, save, export, present, editable
// document title, theme cycle, command palette, shortcuts, settings, and the
// inspector toggle. All actions call real store/service functions.

import { useEffect, useState } from 'react';
import {
  BookOpen, Contrast, Download, FileText, GraduationCap, Keyboard, Maximize, Minimize, Moon, PanelRight, Play,
  Presentation, Redo2, Save, Search, Settings, SquarePen, Sun, Undo2, Upload,
} from 'lucide-react';
import { useDocumentStore } from '../stores/documentStore';
import { useWorkspaceStore, type ThemeMode } from '../stores/workspaceStore';
import { isTauri, setPreference } from '../services/storage';
import { goHome, openFilePicker, saveCurrent, toggleFullscreen } from '../services/documentActions';
import type { WorkspaceType } from '../types';
import { Logo } from '../components/Logo';
import { IconBtn, TextBtn } from '../components/controls';

const THEME_CYCLE: ThemeMode[] = ['light', 'dark', 'high-contrast', 'system'];

function ThemeIcon({ theme }: { theme: ThemeMode }) {
  if (theme === 'dark') return <Moon size={17} />;
  if (theme === 'high-contrast') return <Contrast size={17} />;
  return <Sun size={17} />;
}

export function TopBar() {
  const docTitle = useDocumentStore((s) => s.doc?.title ?? '');
  const workspace = useDocumentStore((s) => s.doc?.workspace ?? 'whiteboard');
  const dirty = useDocumentStore((s) => s.dirty);
  const canUndo = useDocumentStore((s) => s.past.length > 0);
  const canRedo = useDocumentStore((s) => s.future.length > 0);
  const undo = useDocumentStore((s) => s.undo);
  const redo = useDocumentStore((s) => s.redo);
  const setTitle = useDocumentStore((s) => s.setTitle);
  const theme = useWorkspaceStore((s) => s.theme);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const rightPanelOpen = useWorkspaceStore((s) => s.rightPanelOpen);
  const setLayout = useWorkspaceStore((s) => s.setLayout);
  const openDialog = useWorkspaceStore((s) => s.openDialog);
  const startPresenter = useWorkspaceStore((s) => s.startPresenter);
  const pageIndex = useDocumentStore((s) => {
    const idx = s.doc?.pages.findIndex((p) => p.id === s.activePageId) ?? 0;
    return Math.max(0, idx);
  });

  const [titleText, setTitleText] = useState(docTitle);
  useEffect(() => setTitleText(docTitle), [docTitle]);

  const commitTitle = () => {
    const next = titleText.trim();
    if (next && next !== docTitle) setTitle(next);
    else setTitleText(docTitle);
  };

  const isFullscreen = useWorkspaceStore((s) => s.isFullscreen);

  // Keep the store in sync when full screen is entered/exited outside the button
  // (browser F11/Esc, OS window controls, Tauri window events).
  useEffect(() => {
    const onChange = () => {
      useWorkspaceStore.getState().setFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const cycleTheme = () => {
    const next = THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length];
    setTheme(next);
    void setPreference('theme', next);
  };

  const savedAt = useDocumentStore((s) => s.savedAt);
  const setWorkspace = useDocumentStore((s) => s.setWorkspace);
  const canPresent = workspace === 'presentation' || workspace === 'pdf';

  const switchTargets: { id: WorkspaceType; label: string; Icon: typeof SquarePen }[] = [
    { id: 'whiteboard', label: 'Whiteboard', Icon: SquarePen },
    { id: 'notebook', label: 'Notebook', Icon: BookOpen },
    { id: 'presentation', label: 'Presentation', Icon: Presentation },
    { id: 'pdf', label: 'PDF', Icon: FileText },
  ];

  const triggerImport = () => {
    if (isTauri()) {
      void openFilePicker();
    } else {
      window.dispatchEvent(new Event('sketrix:open-import'));
    }
  };

  return (
    <header className="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-surface px-2">
      <button
        type="button"
        aria-label="Sketrix home"
        title="Home — new, recent and import"
        className="mr-1 flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-hover"
        onClick={goHome}
      >
        <Logo size={24} />
        <span className="hidden text-sm font-semibold text-ink xl:inline">Sketrix</span>
      </button>
      <div className="mx-1 h-6 w-px bg-line" />
      <IconBtn label="Undo (Ctrl+Z)" onClick={undo} disabled={!canUndo}>
        <Undo2 size={16} />
      </IconBtn>
      <IconBtn label="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!canRedo}>
        <Redo2 size={16} />
      </IconBtn>
      <div className="mx-1 h-6 w-px bg-line" />
      <button
        type="button"
        aria-label="Save (Ctrl+S)"
        title="Save (Ctrl+S)"
        onClick={() => void saveCurrent(false)}
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm text-ink transition-colors hover:bg-hover"
      >
        <Save size={15} />
        <span className="hidden md:inline">Save</span>
        {dirty && <span aria-label="Unsaved changes" className="h-2 w-2 rounded-full bg-warn" />}
      </button>
      <TextBtn onClick={() => void saveCurrent(true)} title="Save as a new file">
        <span className="hidden md:inline">Save as…</span>
      </TextBtn>
      <TextBtn onClick={triggerImport} title="Import PDF, presentation, images, text or Sketrix documents">
        <Upload size={15} /> <span className="hidden md:inline">Import</span>
      </TextBtn>
      <TextBtn onClick={() => openDialog('export')} title="Export document">
        <Download size={15} /> <span className="hidden md:inline">Export</span>
      </TextBtn>
      <span className="ml-1 hidden text-xs text-faint xl:inline" aria-live="polite">
        {dirty ? 'Unsaved' : savedAt ? `Saved ${new Date(savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
      </span>
      <div className="mx-1 hidden h-6 w-px bg-line lg:block" />
      <div className="hidden items-center rounded-md border border-line bg-panel p-0.5 lg:flex" role="group" aria-label="Workspace mode">
        {switchTargets.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            aria-label={`Switch to ${label} workspace`}
            aria-pressed={workspace === id}
            title={`${label} workspace`}
            onClick={() => setWorkspace(id)}
            className={`flex h-7 items-center gap-1.5 rounded px-2 text-xs transition-colors ${
              workspace === id ? 'bg-accent font-medium text-accent-ink' : 'text-muted hover:bg-hover hover:text-ink'
            }`}
          >
            <Icon size={14} />
            <span className="hidden xl:inline">{label}</span>
          </button>
        ))}
      </div>
      {canPresent && (
        <TextBtn
          onClick={() => startPresenter(pageIndex)}
          title="Present (F5)"
        >
          <Play size={15} /> <span className="hidden md:inline">Present</span>
        </TextBtn>
      )}
      <div className="min-w-0 flex-1 px-2">
        <input
          type="text"
          aria-label="Document title"
          value={titleText}
          onChange={(e) => setTitleText(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          className="mx-auto h-8 w-full max-w-[420px] rounded-md border border-transparent bg-transparent px-2 text-center text-sm font-medium text-ink hover:border-line focus:border-line focus:bg-panel"
        />
      </div>
      <IconBtn
        label="Teach board mode — distraction-free full-screen canvas (Esc to exit)"
        onClick={() => useWorkspaceStore.getState().setBoardMode(true)}
      >
        <GraduationCap size={17} />
      </IconBtn>
      <IconBtn label={`Theme: ${theme}. Click to change.`} onClick={cycleTheme}>
        <ThemeIcon theme={theme} />
      </IconBtn>
      <IconBtn label="Command palette (Ctrl+K)" onClick={() => openDialog('command-palette')}>
        <Search size={16} />
      </IconBtn>
      <IconBtn label="Keyboard shortcuts" onClick={() => openDialog('shortcuts')}>
        <Keyboard size={16} />
      </IconBtn>
      <IconBtn label="Settings" onClick={() => openDialog('settings')}>
        <Settings size={16} />
      </IconBtn>
      <IconBtn
        label={isFullscreen ? 'Exit full screen (F11)' : 'Full screen (F11)'}
        active={isFullscreen}
        onClick={() => void toggleFullscreen()}
      >
        {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
      </IconBtn>
      <IconBtn
        label={rightPanelOpen ? 'Hide inspector panel' : 'Show inspector panel'}
        active={rightPanelOpen}
        onClick={() => {
          setLayout({ rightPanelOpen: !rightPanelOpen });
          void setPreference('rightPanelOpen', !rightPanelOpen);
        }}
      >
        <PanelRight size={16} />
      </IconBtn>
    </header>
  );
}
