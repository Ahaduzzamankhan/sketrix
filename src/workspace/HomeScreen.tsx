// Start screen: brand header, create-from-template cards, import entry
// points, recent documents (search/sort/favorite/delete/open) and recovery
// notice. Shown when no document is open or the user returns Home.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow, FilePlus2, FolderOpen, Heart, History, Presentation, RefreshCw, Search, SquarePen, Trash2, Upload,
} from 'lucide-react';
import { DOCUMENT_TEMPLATES } from '../document-editor/factories';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { useDocumentStore } from '../stores/documentStore';
import { listDocuments } from '../services/storage';
import { createFromTemplate, deleteSummary, importFiles, loadRecoveryEntries, openFilePicker, openSummary, toggleFavorite } from '../services/documentActions';
import { Logo } from '../components/Logo';
import { IconBtn, PrimaryBtn, TextBtn } from '../components/controls';
import type { DocumentSummary } from '../types';

const WORKSPACE_ICON: Record<string, typeof SquarePen> = {
  whiteboard: SquarePen,
  notebook: FilePlus2,
  presentation: Presentation,
  pdf: FilePlus2,
};

function formatDate(at: number): string {
  return new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export function HomeScreen() {
  const library = useWorkspaceStore((s) => s.library);
  const loading = useWorkspaceStore((s) => s.libraryLoading);
  const query = useWorkspaceStore((s) => s.libraryQuery);
  const sort = useWorkspaceStore((s) => s.librarySort);
  const setLibrary = useWorkspaceStore((s) => s.setLibrary);
  const setQuery = useWorkspaceStore((s) => s.setLibraryQuery);
  const setSort = useWorkspaceStore((s) => s.setLibrarySort);
  const workspaceFilter = useWorkspaceStore((s) => s.libraryWorkspace);
  const setWorkspaceFilter = useWorkspaceStore((s) => s.setLibraryWorkspace);
  const openDocTitle = useDocumentStore((s) => s.doc?.title ?? null);
  const setHomeRequested = useWorkspaceStore((s) => s.setHomeRequested);
  const recovery = useWorkspaceStore((s) => s.recovery);
  const openDialog = useWorkspaceStore((s) => s.openDialog);
  const [title, setTitle] = useState('');
  const importInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const docs = await listDocuments(query, sort);
      setLibrary(docs);
    } catch {
      setLibrary([]);
    }
  }, [query, sort, setLibrary]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { void loadRecoveryEntries(); }, []);

  const visible = useMemo(() => {
    let list = library;
    if (workspaceFilter !== 'all') {
      list = list.filter((d) => d.workspace === workspaceFilter);
    }
    if (!query.trim()) return list;
    const q = query.trim().toLowerCase();
    return list.filter((d) => d.title.toLowerCase().includes(q) || d.path.toLowerCase().includes(q) || d.workspace.includes(q));
  }, [library, query, workspaceFilter]);

  const triggerImport = () => {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      void openFilePicker();
    } else {
      importInputRef.current?.click();
    }
  };

  return (
    <div className="sk-scroll h-full overflow-y-auto bg-app">
      <div className="mx-auto max-w-[980px] px-6 py-8">
        <header className="mb-8 flex flex-wrap items-center gap-4">
          <Logo size={56} />
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">Sketrix</h1>
            <p className="text-sm text-muted">Whiteboard · Notebook · Presentations · PDF annotation — offline, on your machine.</p>
          </div>
          <input
            ref={importInputRef}
            type="file"
            className="hidden"
            multiple
            accept=".sketrix,.json,.pdf,.png,.jpg,.jpeg,.webp,.gif,.svg,.bmp,.pptx,.ppt,.pptm,.potx,.docx,.txt,.md,.markdown,.html"
            aria-label="Import file"
            onChange={(e) => {
              const files = e.target.files;
              e.target.value = '';
              if (files && files.length > 0) {
                void importFiles(files);
              }
            }}
          />
          {openDocTitle && (
            <TextBtn onClick={() => setHomeRequested(false)} title="Return to the document you were editing">
              Resume “{openDocTitle}”
            </TextBtn>
          )}
          <PrimaryBtn onClick={triggerImport}>
            <Upload size={15} /> Import file…
          </PrimaryBtn>
        </header>

        {recovery.length > 0 && (
          <div className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border border-warn/50 bg-warn/10 px-4 py-3" role="status">
            <History size={18} className="text-warn" />
            <p className="min-w-0 flex-1 text-sm text-ink">
              {recovery.length} unsaved {recovery.length === 1 ? 'document has' : 'documents have'} autosave recovery data.
            </p>
            <TextBtn onClick={() => openDialog('recovery')}>Review recovery</TextBtn>
          </div>
        )}

        <section id="templates" aria-label="Create new document" className="scroll-mt-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-ink">New document</h2>
            <input
              type="text"
              aria-label="New document title (optional)"
              placeholder="Title (optional)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-8 w-52 rounded-md border border-line bg-surface px-2 text-sm text-ink"
            />
            <span className="text-xs text-faint">Pick a template — or type a title first.</span>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {DOCUMENT_TEMPLATES.map((template) => {
              const Icon = WORKSPACE_ICON[template.workspace] ?? SquarePen;
              return (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => createFromTemplate(template.id, title.trim() || undefined)}
                  className="group rounded-lg border border-line bg-surface p-4 text-left shadow-panel transition-colors hover:border-accent"
                >
                  <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-md bg-accent-soft text-accent">
                    <Icon size={20} />
                  </span>
                  <span className="block text-sm font-medium text-ink group-hover:text-accent">{template.name}</span>
                  <span className="mt-0.5 block text-xs text-muted">{template.description}</span>
                  <span className="mt-2 block font-mono text-2xs uppercase text-faint">{template.workspace} · {template.width}×{template.height}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section aria-label="Recent documents" className="mt-8">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-ink">Recent documents</h2>
            {workspaceFilter !== 'all' && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent">
                {workspaceFilter === 'pdf' ? 'PDF documents' : `${workspaceFilter.charAt(0).toUpperCase()}${workspaceFilter.slice(1)}s`}
                <button type="button" aria-label="Clear workspace filter" className="rounded-full px-0.5 hover:bg-accent/20" onClick={() => setWorkspaceFilter('all')}>×</button>
              </span>
            )}
            <span className="flex-1" />
            <label className="flex items-center gap-1.5 rounded-md border border-line bg-surface px-2">
              <Search size={14} className="text-faint" />
              <input
                type="search"
                aria-label="Search documents"
                placeholder="Search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-8 w-40 bg-transparent text-sm text-ink outline-none"
              />
            </label>
            <label className="flex items-center gap-1.5 rounded-md border border-line bg-surface px-2">
              <ArrowDownWideNarrow size={14} className="text-faint" />
              <select aria-label="Sort documents" className="h-8 bg-transparent text-sm text-ink outline-none" value={sort}
                onChange={(e) => setSort(e.target.value as typeof sort)}>
                <option value="recent">Recently opened</option>
                <option value="title">Title</option>
                <option value="created">Created</option>
                <option value="favorite">Favorites first</option>
              </select>
            </label>
            <IconBtn label="Refresh document list" onClick={() => void refresh()}><RefreshCw size={15} /></IconBtn>
          </div>

          {loading ? (
            <p className="rounded-lg border border-line bg-surface px-4 py-8 text-center text-sm text-muted">Loading documents…</p>
          ) : visible.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line bg-surface px-4 py-10 text-center">
              <FolderOpen size={28} className="mx-auto mb-2 text-faint" />
              <p className="text-sm font-medium text-ink">
                {query ? 'No documents match your search.' : workspaceFilter !== 'all' ? `No saved ${workspaceFilter} documents yet.` : 'No saved documents yet.'}
              </p>
              <p className="mt-1 text-xs text-muted">Create a document from a template above, or import a file (PDF, PPTX, images…). Saved documents appear here.</p>
            </div>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface shadow-panel">
              {visible.map((doc: DocumentSummary) => (
                <li key={doc.id} className="flex items-center gap-3 px-4 py-2.5">
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => void openSummary(doc)}
                    aria-label={`Open ${doc.title}`}
                  >
                    <span className="block truncate text-sm font-medium text-ink hover:text-accent">{doc.title}</span>
                    <span className="block truncate text-xs text-faint">
                      {doc.workspace} · {doc.pageCount} page{doc.pageCount === 1 ? '' : 's'} · {formatDate(doc.updatedAt)} · {doc.path}
                    </span>
                    {doc.preview && <span className="block truncate text-xs italic text-muted">“{doc.preview}”</span>}
                  </button>
                  <IconBtn
                    label={doc.favorite ? `Remove ${doc.title} from favorites` : `Mark ${doc.title} as favorite`}
                    active={doc.favorite}
                    onClick={() => { void toggleFavorite(doc.id, !doc.favorite).then(() => void refresh()); }}
                  >
                    <Heart size={15} fill={doc.favorite ? 'currentColor' : 'none'} />
                  </IconBtn>
                  <TextBtn onClick={() => void openSummary(doc)}>Open</TextBtn>
                  <IconBtn
                    label={`Delete ${doc.title}`}
                    danger
                    onClick={() => openDialog('confirm', {
                      message: `Delete '${doc.title}' permanently? This cannot be undone from Sketrix.`,
                      confirmLabel: 'Delete document',
                      onConfirm: () => { void deleteSummary(doc.id, doc.title).then(() => void refresh()); },
                    })}
                  >
                    <Trash2 size={15} />
                  </IconBtn>
                </li>
              ))}
            </ul>
          )}
        </section>

        <footer className="mt-10 border-t border-line pt-4 text-center text-xs text-faint">
          Sketrix is offline-first — documents stay on this device. Press <kbd className="rounded border border-line bg-surface px-1">Ctrl+K</kbd> in the editor for actions.
        </footer>
      </div>
    </div>
  );
}
