import { create } from 'zustand';
import type { Asset, DocumentSettings, Layer, Rect, SketrixDocument, SketrixObject, SketrixPage, WorkspaceType } from '../types';
import { cloneObjects, createId, createPage } from '../document-editor/factories';
import {
  boundsOfObjects,
  objectAABB,
  syncConnectors,
  translateObject,
} from '../canvas/geometry';

export interface HistorySnapshot {
  pages: SketrixPage[];
  layers: Layer[];
  activePageId: string;
  selection: string[];
}

export interface HistoryEntry {
  label: string;
  snap: HistorySnapshot;
}

const MAX_HISTORY = 200;

interface DocumentState {
  doc: SketrixDocument | null;
  filePath: string | null;
  savedAt: number | null;
  dirty: boolean;
  activePageId: string | null;
  selection: string[];
  editingTextId: string | null;
  editingIsNew: boolean;
  textEditBefore: HistorySnapshot | null;
  past: HistoryEntry[];
  future: HistoryEntry[];
  clipboard: SketrixObject[] | null;

  loadDocument: (doc: SketrixDocument, opts?: { filePath?: string | null; dirty?: boolean }) => void;
  closeDocument: () => void;
  setTitle: (title: string) => void;
  setWorkspace: (workspace: WorkspaceType) => void;
  setSettings: (patch: Partial<DocumentSettings>) => void;
  markSaved: (filePath: string, savedAt: number) => void;
  setDirty: (dirty: boolean) => void;

  snapshot: () => HistorySnapshot | null;
  commitHistory: (label: string, before?: HistorySnapshot) => void;
  undo: () => void;
  redo: () => void;

  setActivePage: (pageId: string) => void;
  addPage: (template?: Partial<SketrixPage>, afterPageId?: string) => string | null;
  duplicatePage: (pageId: string) => void;
  deletePage: (pageId: string) => boolean;
  reorderPages: (fromIndex: number, toIndex: number) => void;
  updatePage: (pageId: string, patch: Partial<SketrixPage>, label?: string) => void;
  updatePageSilent: (pageId: string, patch: Partial<SketrixPage>, markDirty?: boolean) => void;
  setPageSize: (width: number, height: number) => void;

  addObjects: (objects: SketrixObject[], label: string, select?: boolean) => void;
  replaceActiveObjects: (objects: SketrixObject[]) => void;
  commitObjects: (before: HistorySnapshot, label: string) => void;
  updateObjects: (ids: string[], updater: (obj: SketrixObject) => SketrixObject, label: string) => void;
  deleteObjects: (ids: string[], label?: string) => void;
  deleteSelection: () => void;

  setSelection: (ids: string[]) => void;
  toggleSelection: (id: string, additive?: boolean) => void;
  selectAll: () => void;
  clearSelection: () => void;
  expandSelectionWithGroups: (ids: string[]) => string[];

  copySelection: () => void;
  cutSelection: () => void;
  paste: () => void;
  duplicateSelection: () => void;

  groupSelection: () => void;
  ungroupSelection: () => void;
  lockSelection: (locked: boolean) => void;
  alignSelection: (mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom') => void;
  distributeSelection: (axis: 'horizontal' | 'vertical') => void;
  reorderSelection: (order: 'front' | 'back' | 'forward' | 'backward') => void;
  nudgeSelection: (dx: number, dy: number) => void;

  beginTextEdit: (id: string, isNew?: boolean) => void;
  beginNewText: (obj: SketrixObject) => void;
  updateEditingObject: (updater: (obj: SketrixObject) => SketrixObject) => void;
  endTextEdit: (commit: boolean) => void;

  addLayer: () => string | null;
  removeLayer: (id: string) => void;
  updateLayer: (id: string, patch: Partial<Layer>, label?: string) => void;
  reorderLayer: (id: string, direction: -1 | 1) => void;
  addAsset: (asset: Asset) => void;
}

function snapshotOf(state: { doc: SketrixDocument | null; activePageId: string | null; selection: string[] }): HistorySnapshot | null {
  if (!state.doc || !state.activePageId) return null;
  return { pages: state.doc.pages, layers: state.doc.layers, activePageId: state.activePageId, selection: state.selection };
}

function activePageOf(state: { doc: SketrixDocument | null; activePageId: string | null }): SketrixPage | null {
  if (!state.doc || !state.activePageId) return null;
  return state.doc.pages.find((p) => p.id === state.activePageId) ?? null;
}

function moveIndices(ids: string[], activeId: string): Set<string> {
  return new Set(ids);
}

export const useDocumentStore = create<DocumentState>()((set, get) => {
  const pushHistory = (before: HistorySnapshot, label: string, next: Partial<DocumentState>) => {
    const s = get();
    if (!s.doc) return;
    const doc = next.doc ?? s.doc;
    const past = [...s.past.slice(-(MAX_HISTORY - 1)), { label, snap: before }];
    set({
      ...next,
      doc: { ...doc, meta: { ...doc.meta, updatedAt: Date.now() } },
      past,
      future: [],
      dirty: true,
    });
  };

  const mutateActivePage = (before: HistorySnapshot, label: string, updater: (page: SketrixPage) => SketrixPage, extra?: Partial<DocumentState>) => {
    const s = get();
    if (!s.doc || !s.activePageId) return;
    const pages = s.doc.pages.map((p) => (p.id === s.activePageId ? updater(p) : p));
    pushHistory(before, label, { doc: { ...s.doc, pages }, ...extra });
  };

  const applySilentObjects = (objects: SketrixObject[]) => {
    const s = get();
    if (!s.doc || !s.activePageId) return;
    const pages = s.doc.pages.map((p) => (p.id === s.activePageId ? { ...p, objects: syncConnectors(objects) } : p));
    set({ doc: { ...s.doc, pages, meta: { ...s.doc.meta, updatedAt: Date.now() } }, dirty: true });
  };

  const selectedObjects = (): SketrixObject[] => {
    const s = get();
    const page = activePageOf(s);
    if (!page) return [];
    const sel = new Set(s.selection);
    return page.objects.filter((o) => sel.has(o.id));
  };

  return {
    doc: null,
    filePath: null,
    savedAt: null,
    dirty: false,
    activePageId: null,
    selection: [],
    editingTextId: null,
    editingIsNew: false,
    textEditBefore: null,
    past: [],
    future: [],
    clipboard: null,

    loadDocument: (doc, opts) =>
      set({
        doc,
        filePath: opts?.filePath ?? null,
        savedAt: opts?.filePath ? Date.now() : null,
        dirty: opts?.dirty ?? false,
        activePageId: doc.pages[0]?.id ?? null,
        selection: [],
        editingTextId: null,
        editingIsNew: false,
        textEditBefore: null,
        past: [],
        future: [],
      }),

    closeDocument: () =>
      set({
        doc: null,
        filePath: null,
        savedAt: null,
        dirty: false,
        activePageId: null,
        selection: [],
        editingTextId: null,
        editingIsNew: false,
        textEditBefore: null,
        past: [],
        future: [],
      }),

    setTitle: (title) => {
      const s = get();
      if (!s.doc) return;
      set({ doc: { ...s.doc, title }, dirty: true });
    },

    setWorkspace: (workspace) => {
      const s = get();
      if (!s.doc || s.doc.workspace === workspace) return;
      set({
        doc: { ...s.doc, workspace, infinite: workspace === 'whiteboard' ? true : false },
        dirty: true,
      });
    },

    setSettings: (patch) => {
      const s = get();
      if (!s.doc) return;
      set({ doc: { ...s.doc, settings: { ...s.doc.settings, ...patch } }, dirty: true });
    },

    markSaved: (filePath, savedAt) => set({ filePath, savedAt, dirty: false }),
    setDirty: (dirty) => set({ dirty }),

    snapshot: () => snapshotOf(get()),

    commitHistory: (label, before) => {
      const s = get();
      if (!s.doc) return;
      const snap = before ?? snapshotOf(s);
      if (!snap) return;
      pushHistory(snap, label, {});
    },

    undo: () => {
      const s = get();
      if (!s.doc || s.past.length === 0 || s.editingTextId) return;
      const entry = s.past[s.past.length - 1];
      const current = snapshotOf(s);
      if (!current) return;
      const restored = entry.snap;
      const activePageId = restored.pages.some((p) => p.id === restored.activePageId) ? restored.activePageId : restored.pages[0].id;
      const page = restored.pages.find((p) => p.id === activePageId);
      set({
        doc: { ...s.doc, pages: restored.pages, layers: restored.layers, meta: { ...s.doc.meta, updatedAt: Date.now() } },
        activePageId,
        selection: restored.selection.filter((id) => page?.objects.some((o) => o.id === id)),
        past: s.past.slice(0, -1),
        future: [...s.future, { label: entry.label, snap: current }],
        dirty: true,
      });
    },

    redo: () => {
      const s = get();
      if (!s.doc || s.future.length === 0 || s.editingTextId) return;
      const entry = s.future[s.future.length - 1];
      const current = snapshotOf(s);
      if (!current) return;
      const restored = entry.snap;
      const activePageId = restored.pages.some((p) => p.id === restored.activePageId) ? restored.activePageId : restored.pages[0].id;
      const page = restored.pages.find((p) => p.id === activePageId);
      set({
        doc: { ...s.doc, pages: restored.pages, layers: restored.layers, meta: { ...s.doc.meta, updatedAt: Date.now() } },
        activePageId,
        selection: restored.selection.filter((id) => page?.objects.some((o) => o.id === id)),
        past: [...s.past.slice(-(MAX_HISTORY - 1)), { label: entry.label, snap: current }],
        future: s.future.slice(0, -1),
        dirty: true,
      });
    },

    // ------------------------------------------------------------------ pages

    setActivePage: (pageId) => {
      const s = get();
      if (!s.doc || !s.doc.pages.some((p) => p.id === pageId)) return;
      if (s.activePageId === pageId) return;
      set({ activePageId: pageId, selection: [], editingTextId: null, editingIsNew: false, textEditBefore: null });
    },

    addPage: (template, afterPageId) => {
      const s = get();
      if (!s.doc) return null;
      const before = snapshotOf(s);
      if (!before) return null;
      const current = activePageOf(s);
      const page = createPage({
        background: { ...(current?.background ?? { color: '#FFFFFF', pattern: 'none', gridSize: 24, gridColor: '#D4D4D8' }) },
        ...template,
      });
      const index = afterPageId ? s.doc.pages.findIndex((p) => p.id === afterPageId) + 1 : s.doc.pages.findIndex((p) => p.id === s.activePageId) + 1;
      const pages = [...s.doc.pages];
      pages.splice(index > 0 ? index : pages.length, 0, page);
      pushHistory(before, 'Add page', { doc: { ...s.doc, pages }, activePageId: page.id, selection: [] });
      return page.id;
    },

    duplicatePage: (pageId) => {
      const s = get();
      if (!s.doc) return;
      const before = snapshotOf(s);
      const source = s.doc.pages.find((p) => p.id === pageId);
      if (!before || !source) return;
      const copy: SketrixPage = {
        ...source,
        id: createId('page'),
        title: source.title ? `${source.title} copy` : '',
        background: { ...source.background },
        objects: cloneObjects(source.objects, 0, 0),
        notes: source.notes,
        pdf: source.pdf ? { ...source.pdf } : source.pdf,
      };
      const index = s.doc.pages.findIndex((p) => p.id === pageId);
      const pages = [...s.doc.pages];
      pages.splice(index + 1, 0, copy);
      pushHistory(before, 'Duplicate page', { doc: { ...s.doc, pages }, activePageId: copy.id, selection: [] });
    },

    deletePage: (pageId) => {
      const s = get();
      if (!s.doc || s.doc.pages.length <= 1) return false;
      const before = snapshotOf(s);
      if (!before) return false;
      const index = s.doc.pages.findIndex((p) => p.id === pageId);
      if (index < 0) return false;
      const pages = s.doc.pages.filter((p) => p.id !== pageId);
      const nextActive = s.activePageId === pageId ? pages[Math.min(index, pages.length - 1)].id : s.activePageId;
      pushHistory(before, 'Delete page', { doc: { ...s.doc, pages }, activePageId: nextActive, selection: s.activePageId === pageId ? [] : s.selection });
      return true;
    },

    reorderPages: (fromIndex, toIndex) => {
      const s = get();
      if (!s.doc) return;
      if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= s.doc.pages.length || toIndex >= s.doc.pages.length) return;
      const before = snapshotOf(s);
      if (!before) return;
      const pages = [...s.doc.pages];
      const [moved] = pages.splice(fromIndex, 1);
      pages.splice(toIndex, 0, moved);
      pushHistory(before, 'Reorder pages', { doc: { ...s.doc, pages } });
    },

    updatePage: (pageId, patch, label = 'Edit page') => {
      const s = get();
      if (!s.doc) return;
      const before = snapshotOf(s);
      if (!before) return;
      const pages = s.doc.pages.map((p) => (p.id === pageId ? { ...p, ...patch } : p));
      pushHistory(before, label, { doc: { ...s.doc, pages } });
    },

    updatePageSilent: (pageId, patch, markDirty = true) => {
      const s = get();
      if (!s.doc) return;
      const pages = s.doc.pages.map((p) => (p.id === pageId ? { ...p, ...patch } : p));
      set({ doc: { ...s.doc, pages, meta: markDirty ? { ...s.doc.meta, updatedAt: Date.now() } : s.doc.meta }, ...(markDirty ? { dirty: true } : {}) });
    },

    setPageSize: (width, height) => {
      const s = get();
      if (!s.doc) return;
      const before = snapshotOf(s);
      if (!before) return;
      pushHistory(before, 'Resize pages', { doc: { ...s.doc, width: Math.max(100, width), height: Math.max(100, height) } });
    },

    // ------------------------------------------------------------------ objects

    addObjects: (objects, label, select = true) => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page) return;
      const before = snapshotOf(s);
      if (!before) return;
      const combined = syncConnectors([...page.objects, ...objects]);
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects: combined } : p));
      const selection = select ? objects.map((o) => o.id) : s.selection;
      pushHistory(before, label, { doc: { ...s.doc, pages }, selection });
    },

    replaceActiveObjects: (objects) => {
      applySilentObjects(objects);
    },

    commitObjects: (before, label) => {
      const s = get();
      if (!s.doc) return;
      pushHistory(before, label, {});
    },

    updateObjects: (ids, updater, label) => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page) return;
      const before = snapshotOf(s);
      if (!before) return;
      const idSet = new Set(ids);
      const objects = syncConnectors(page.objects.map((o) => (idSet.has(o.id) ? updater(o) : o)));
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects } : p));
      pushHistory(before, label, { doc: { ...s.doc, pages } });
    },

    deleteObjects: (ids, label = 'Delete') => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page || ids.length === 0) return;
      const before = snapshotOf(s);
      if (!before) return;
      const idSet = new Set(ids);
      const objects = syncConnectors(page.objects.filter((o) => !idSet.has(o.id)));
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects } : p));
      pushHistory(before, label, { doc: { ...s.doc, pages }, selection: s.selection.filter((id) => !idSet.has(id)) });
    },

    deleteSelection: () => {
      const s = get();
      const page = activePageOf(s);
      if (!page) return;
      const locked = new Set(s.doc?.layers.filter((l) => l.locked).map((l) => l.id) ?? []);
      const removable = selectedObjects()
        .filter((o) => !o.locked && !locked.has(o.layerId))
        .map((o) => o.id);
      if (removable.length > 0) get().deleteObjects(removable);
    },

    setSelection: (ids) => set({ selection: ids }),

    toggleSelection: (id, additive = false) => {
      const s = get();
      if (!additive) {
        set({ selection: s.selection.length === 1 && s.selection[0] === id ? [] : [id] });
        return;
      }
      const has = s.selection.includes(id);
      set({ selection: has ? s.selection.filter((x) => x !== id) : [...s.selection, id] });
    },

    selectAll: () => {
      const s = get();
      const page = activePageOf(s);
      if (!page) return;
      const hiddenLayers = new Set(s.doc?.layers.filter((l) => !l.visible || l.locked).map((l) => l.id) ?? []);
      set({ selection: page.objects.filter((o) => !o.locked && !hiddenLayers.has(o.layerId)).map((o) => o.id) });
    },

    clearSelection: () => set({ selection: [] }),

    expandSelectionWithGroups: (ids) => {
      const page = activePageOf(get());
      if (!page) return ids;
      const out = new Set(ids);
      const groupIds = new Set(page.objects.filter((o) => out.has(o.id) && o.groupId).map((o) => o.groupId));
      if (groupIds.size === 0) return ids;
      for (const obj of page.objects) {
        if (obj.groupId && groupIds.has(obj.groupId)) out.add(obj.id);
      }
      return [...out];
    },

    copySelection: () => {
      const objs = selectedObjects();
      if (objs.length === 0) return;
      set({ clipboard: JSON.parse(JSON.stringify(objs)) as SketrixObject[] });
    },

    cutSelection: () => {
      get().copySelection();
      get().deleteSelection();
    },

    paste: () => {
      const s = get();
      if (!s.clipboard || s.clipboard.length === 0) return;
      const clones = cloneObjects(s.clipboard, 24, 24);
      get().addObjects(clones, 'Paste', true);
    },

    duplicateSelection: () => {
      const page = activePageOf(get());
      if (!page) return;
      const ids = new Set(get().selection);
      const selected = page.objects.filter((o) => ids.has(o.id));
      if (selected.length === 0) return;
      get().addObjects(cloneObjects(selected, 16, 16), 'Duplicate', true);
    },

    groupSelection: () => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page) return;
      const expanded = get().expandSelectionWithGroups(s.selection);
      if (expanded.length < 2) return;
      const before = snapshotOf(s);
      if (!before) return;
      const groupId = createId('grp');
      const idSet = new Set(expanded);
      const objects = page.objects.map((o) => (idSet.has(o.id) ? { ...o, groupId } : o));
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects } : p));
      pushHistory(before, 'Group', { doc: { ...s.doc, pages }, selection: expanded });
    },

    ungroupSelection: () => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page) return;
      const expanded = get().expandSelectionWithGroups(s.selection);
      const idSet = new Set(expanded);
      const groupIds = new Set(page.objects.filter((o) => idSet.has(o.id) && o.groupId).map((o) => o.groupId));
      if (groupIds.size === 0) return;
      const before = snapshotOf(s);
      if (!before) return;
      const objects = page.objects.map((o) => (o.groupId && groupIds.has(o.groupId) ? { ...o, groupId: null } : o));
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects } : p));
      pushHistory(before, 'Ungroup', { doc: { ...s.doc, pages } });
    },

    lockSelection: (locked) => {
      const ids = get().selection;
      if (ids.length === 0) return;
      get().updateObjects(ids, (o) => ({ ...o, locked }), locked ? 'Lock' : 'Unlock');
    },

    alignSelection: (mode) => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page) return;
      const ids = new Set(s.selection);
      const selected = page.objects.filter((o) => ids.has(o.id) && !o.locked);
      if (selected.length < 2) return;
      const bounds = boundsOfObjects(selected);
      if (!bounds) return;
      const before = snapshotOf(s);
      if (!before) return;
      const objects = page.objects.map((obj) => {
        if (!ids.has(obj.id) || obj.locked) return obj;
        const b = objectAABB(obj);
        let dx = 0;
        let dy = 0;
        switch (mode) {
          case 'left':
            dx = bounds.x - b.x;
            break;
          case 'hcenter':
            dx = bounds.x + bounds.w / 2 - (b.x + b.w / 2);
            break;
          case 'right':
            dx = bounds.x + bounds.w - (b.x + b.w);
            break;
          case 'top':
            dy = bounds.y - b.y;
            break;
          case 'vcenter':
            dy = bounds.y + bounds.h / 2 - (b.y + b.h / 2);
            break;
          case 'bottom':
            dy = bounds.y + bounds.h - (b.y + b.h);
            break;
        }
        return dx || dy ? translateObject(obj, dx, dy) : obj;
      });
      const synced = syncConnectors(objects);
      // Aligning objects on the same active page with the same selection.
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects: synced } : p));
      pushHistory(before, 'Align', { doc: { ...s.doc, pages } });
    },

    distributeSelection: (axis) => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page) return;
      const ids = new Set(s.selection);
      const selected = page.objects.filter((o) => ids.has(o.id) && !o.locked);
      if (selected.length < 3) return;
      const before = snapshotOf(s);
      if (!before) return;
      const items = selected.map((o) => ({ o, b: objectAABB(o) }));
      items.sort((a, b) => (axis === 'horizontal' ? a.b.x - b.b.x : a.b.y - b.b.y));
      const first = items[0].b;
      const last = items[items.length - 1].b;
      const span = axis === 'horizontal' ? last.x + last.w - first.x : last.y + last.h - first.y;
      const totalSize = items.reduce((sum, it) => sum + (axis === 'horizontal' ? it.b.w : it.b.h), 0);
      const gap = (span - totalSize) / (items.length - 1);
      let cursor = axis === 'horizontal' ? first.x : first.y;
      const moved = new Map<string, SketrixObject>();
      for (let i = 0; i < items.length; i += 1) {
        const { o, b } = items[i];
        if (i > 0 && i < items.length - 1) {
          const size = axis === 'horizontal' ? b.w : b.h;
          const dx = axis === 'horizontal' ? cursor - b.x : 0;
          const dy = axis === 'vertical' ? cursor - b.y : 0;
          moved.set(o.id, translateObject(o, dx, dy));
        }
        cursor += (axis === 'horizontal' ? b.w : b.h) + gap;
      }
      const objects = page.objects.map((o) => moved.get(o.id) ?? o);
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects: syncConnectors(objects) } : p));
      pushHistory(before, 'Distribute', { doc: { ...s.doc, pages } });
    },

    reorderSelection: (order) => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page) return;
      const ids = new Set(s.selection);
      if (ids.size === 0) return;
      const before = snapshotOf(s);
      if (!before) return;
      let objects = [...page.objects];
      if (order === 'front') {
        objects = [...objects.filter((o) => !ids.has(o.id)), ...objects.filter((o) => ids.has(o.id))];
      } else if (order === 'back') {
        objects = [...objects.filter((o) => ids.has(o.id)), ...objects.filter((o) => !ids.has(o.id))];
      } else if (order === 'forward') {
        for (let i = objects.length - 2; i >= 0; i -= 1) {
          if (ids.has(objects[i].id) && !ids.has(objects[i + 1].id)) {
            [objects[i], objects[i + 1]] = [objects[i + 1], objects[i]];
          }
        }
      } else {
        for (let i = 1; i < objects.length; i += 1) {
          if (ids.has(objects[i].id) && !ids.has(objects[i - 1].id)) {
            [objects[i], objects[i - 1]] = [objects[i - 1], objects[i]];
          }
        }
      }
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects } : p));
      pushHistory(before, 'Arrange', { doc: { ...s.doc, pages } });
    },

    nudgeSelection: (dx, dy) => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page || s.selection.length === 0) return;
      const ids = new Set(s.selection);
      const before = snapshotOf(s);
      if (!before) return;
      const objects = page.objects.map((o) => (ids.has(o.id) && !o.locked ? translateObject(o, dx, dy) : o));
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects: syncConnectors(objects) } : p));
      pushHistory(before, 'Move', { doc: { ...s.doc, pages } });
    },

    // ------------------------------------------------------------------ text editing

    beginTextEdit: (id, isNew = false) => {
      const s = get();
      if (!s.doc) return;
      const before = snapshotOf(s);
      set({ editingTextId: id, editingIsNew: isNew, textEditBefore: before, selection: [id] });
    },

    beginNewText: (obj) => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page) return;
      const before = snapshotOf(s);
      if (!before) return;
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects: syncConnectors([...p.objects, obj]) } : p));
      set({
        doc: { ...s.doc, pages },
        activePageId: page.id,
        selection: [obj.id],
        editingTextId: obj.id,
        editingIsNew: true,
        textEditBefore: before,
        dirty: true,
      });
    },

    updateEditingObject: (updater) => {
      const s = get();
      const page = activePageOf(s);
      if (!s.doc || !page || !s.editingTextId) return;
      const id = s.editingTextId;
      const objects = page.objects.map((o) => (o.id === id ? updater(o) : o));
      const pages = s.doc.pages.map((p) => (p.id === page.id ? { ...p, objects } : p));
      set({ doc: { ...s.doc, pages } });
    },

    endTextEdit: (commit) => {
      const s = get();
      if (!s.editingTextId) return;
      const id = s.editingTextId;
      const before = s.textEditBefore;
      const page = activePageOf(s);
      const obj = page?.objects.find((o) => o.id === id);
      if (!commit || !before || !page) {
        // Discard edits by restoring the snapshot pages (without adding history).
        if (before && s.doc) {
          set({ doc: { ...s.doc, pages: before.pages, layers: before.layers }, activePageId: before.activePageId, selection: before.selection, editingTextId: null, editingIsNew: false, textEditBefore: null });
        } else {
          set({ editingTextId: null, editingIsNew: false, textEditBefore: null });
        }
        return;
      }
      if (s.editingIsNew && obj && obj.type === 'text') {
        const text = obj.content.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('').trim();
        if (!text) {
          // Empty new text box: drop it entirely.
          if (s.doc) {
            set({ doc: { ...s.doc, pages: before.pages, layers: before.layers }, activePageId: before.activePageId, selection: before.selection, editingTextId: null, editingIsNew: false, textEditBefore: null });
          }
          return;
        }
      }
      set({ editingTextId: null, editingIsNew: false, textEditBefore: null });
      pushHistory(before, s.editingIsNew ? 'Add text' : 'Edit text', { selection: [id] });
    },

    // ------------------------------------------------------------------ layers

    addLayer: () => {
      const s = get();
      if (!s.doc) return null;
      const before = snapshotOf(s);
      if (!before) return null;
      const layer: Layer = { id: createId('layer'), name: `Layer ${s.doc.layers.length + 1}`, visible: true, locked: false, opacity: 1 };
      pushHistory(before, 'Add layer', { doc: { ...s.doc, layers: [...s.doc.layers, layer] } });
      return layer.id;
    },

    removeLayer: (id) => {
      const s = get();
      if (!s.doc || s.doc.layers.length <= 1) return;
      const before = snapshotOf(s);
      const fallback = s.doc.layers.find((l) => l.id !== id)?.id;
      if (!before || !fallback) return;
      const layers = s.doc.layers.filter((l) => l.id !== id);
      const pages = s.doc.pages.map((p) => ({ ...p, objects: p.objects.filter((o) => o.layerId !== id).map((o) => (o.layerId === id ? { ...o, layerId: fallback } : o)) }));
      const validIds = new Set(pages.flatMap((p) => p.objects.map((o) => o.id)));
      pushHistory(before, 'Delete layer', { doc: { ...s.doc, layers, pages }, selection: s.selection.filter((x) => validIds.has(x)) });
    },

    updateLayer: (id, patch, label = 'Edit layer') => {
      const s = get();
      if (!s.doc) return;
      const before = snapshotOf(s);
      if (!before) return;
      const layers = s.doc.layers.map((l) => (l.id === id ? { ...l, ...patch } : l));
      const hiddenOrLocked = new Set(layers.filter((l) => !l.visible || l.locked).map((l) => l.id));
      const page = activePageOf(s);
      const selection = s.selection.filter((objId) => {
        const obj = page?.objects.find((o) => o.id === objId);
        return obj ? !hiddenOrLocked.has(obj.layerId) : false;
      });
      pushHistory(before, label, { doc: { ...s.doc, layers }, selection });
    },

    reorderLayer: (id, direction) => {
      const s = get();
      if (!s.doc) return;
      const layers = [...s.doc.layers];
      const index = layers.findIndex((l) => l.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= layers.length) return;
      const before = snapshotOf(s);
      if (!before) return;
      [layers[index], layers[target]] = [layers[target], layers[index]];
      pushHistory(before, 'Reorder layers', { doc: { ...s.doc, layers } });
    },

    addAsset: (asset) => {
      const s = get();
      if (!s.doc) return;
      set({ doc: { ...s.doc, assets: { ...s.doc.assets, [asset.id]: asset } } });
    },
  };
});

export function selectActivePage(state: { doc: SketrixDocument | null; activePageId: string | null }): SketrixPage | null {
  if (!state.doc || !state.activePageId) return null;
  return state.doc.pages.find((p) => p.id === state.activePageId) ?? null;
}

export function selectActiveLayer(state: { doc: SketrixDocument | null }): Layer | null {
  if (!state.doc) return null;
  return state.doc.layers[0] ?? null;
}
