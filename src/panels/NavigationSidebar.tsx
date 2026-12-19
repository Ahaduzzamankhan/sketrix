// Left navigation sidebar (educational IA): Home, Recent, notebooks by
// workspace, templates and favorites. Every item performs a real action:
// it filters the home library (workspace filter / sort) and shows the home
// screen, confirming first when the open document has unsaved changes.
// Trash is intentionally absent: the storage layer deletes permanently and
// has no trash/restore concept, so a Trash entry would be a fake control.

import { useMemo, useState } from 'react';
import {
  FileText, Heart, Home, LayoutTemplate, PanelLeftClose, PanelLeftOpen, Presentation, SquarePen, StickyNote,
} from 'lucide-react';
import { useWorkspaceStore, type LibraryWorkspaceFilter } from '../stores/workspaceStore';
import { useDocumentStore } from '../stores/documentStore';
import { confirmIfDirty } from '../services/documentActions';

interface NavItem {
  id: string;
  label: string;
  Icon: typeof Home;
  filter?: LibraryWorkspaceFilter;
  sort?: 'recent' | 'favorite';
  scrollToTemplates?: boolean;
}

const ITEMS: NavItem[] = [
  { id: 'home', label: 'Home', Icon: Home, filter: 'all', sort: 'recent' },
  { id: 'recent', label: 'Recent documents', Icon: StickyNote, filter: 'all', sort: 'recent' },
  { id: 'notebooks', label: 'My notebooks', Icon: FileText, filter: 'notebook' },
  { id: 'whiteboards', label: 'Whiteboards', Icon: SquarePen, filter: 'whiteboard' },
  { id: 'presentations', label: 'Presentations', Icon: Presentation, filter: 'presentation' },
  { id: 'pdfs', label: 'PDF documents', Icon: FileText, filter: 'pdf' },
  { id: 'templates', label: 'Templates', Icon: LayoutTemplate, scrollToTemplates: true },
  { id: 'favorites', label: 'Favorites', Icon: Heart, filter: 'all', sort: 'favorite' },
];

export function NavigationSidebar() {
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && window.innerWidth < 1150);
  const [activeId, setActiveId] = useState('home');
  const library = useWorkspaceStore((s) => s.library);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: library.length, favorite: library.filter((d) => d.favorite).length };
    for (const doc of library) c[doc.workspace] = (c[doc.workspace] ?? 0) + 1;
    return c;
  }, [library]);

  const countFor = (item: NavItem): number | null => {
    if (item.scrollToTemplates) return null;
    if (item.id === 'favorites') return counts.favorite ?? 0;
    if (item.filter && item.filter !== 'all') return counts[item.filter] ?? 0;
    return counts.all ?? 0;
  };

  const go = (item: NavItem) => {
    setActiveId(item.id);
    const apply = () => {
      const ws = useWorkspaceStore.getState();
      ws.setLibraryQuery('');
      if (item.filter) ws.setLibraryWorkspace(item.filter);
      if (item.sort) ws.setLibrarySort(item.sort);
      ws.setHomeRequested(true);
      if (item.scrollToTemplates) {
        window.setTimeout(() => {
          document.getElementById('templates')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 120);
      }
    };
    const ws = useWorkspaceStore.getState();
    if (ws.homeRequested || !useDocumentStore.getState().doc) {
      apply();
    } else {
      confirmIfDirty(apply, 'Leave this document to browse your library? Unsaved changes will be discarded (autosave recovery may still be available).');
    }
  };

  return (
    <nav
      aria-label="Library navigation"
      className={`flex shrink-0 flex-col border-r border-line bg-panel transition-[width] duration-150 ${collapsed ? 'w-[52px]' : 'w-[196px]'}`}
    >
      <div className="flex flex-col gap-0.5 p-2">
        {ITEMS.map((item) => {
          const Icon = item.Icon;
          const active = activeId === item.id;
          const count = countFor(item);
          return (
            <button
              key={item.id}
              type="button"
              aria-label={item.label}
              aria-current={active}
              title={collapsed ? item.label : undefined}
              onClick={() => go(item)}
              className={`flex h-9 items-center gap-2.5 rounded-md px-2 text-sm transition-colors ${
                active ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-hover hover:text-ink'
              }`}
            >
              <Icon size={17} className="shrink-0" />
              {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>}
              {!collapsed && count !== null && (
                <span className="rounded-full bg-hover px-1.5 py-px text-2xs tabular-nums text-faint">{count}</span>
              )}
            </button>
          );
        })}
      </div>
      <span className="flex-1" />
      <div className="border-t border-line p-2">
        <button
          type="button"
          aria-label={collapsed ? 'Expand navigation sidebar' : 'Collapse navigation sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((c) => !c)}
          className="flex h-9 w-full items-center justify-center gap-2 rounded-md text-muted hover:bg-hover hover:text-ink"
        >
          {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          {!collapsed && <span className="flex-1 text-left text-sm">Collapse</span>}
        </button>
      </div>
    </nav>
  );
}
