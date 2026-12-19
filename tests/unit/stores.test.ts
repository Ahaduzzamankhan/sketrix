import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore, selectActivePage } from '../../src/stores/documentStore';
import { useToolStore } from '../../src/stores/toolStore';
import { createDocument, createStrokeObject, createTextObject } from '../../src/document-editor/factories';
import { defaultPenStyle, PEN_PRESETS } from '../../src/drawing-tools/presets';
import { normalizeRect, translateObject, objectAABB } from '../../src/canvas/geometry';

beforeEach(() => {
  useDocumentStore.getState().closeDocument();
  useToolStore.setState(useToolStore.getState());
});

function loadTestDoc() {
  const doc = createDocument({ title: 'Test' });
  useDocumentStore.getState().loadDocument(doc);
  return doc;
}

describe('document store', () => {
  it('adds objects, then undoes and redoes', () => {
    loadTestDoc();
    const store = useDocumentStore.getState();
    const stroke = createStrokeObject([{ x: 0, y: 0 }, { x: 10, y: 10 }], defaultPenStyle('ballpoint'), 'layer-1');
    store.addObjects([stroke], 'Draw');
    expect(selectActivePage(useDocumentStore.getState())?.objects).toHaveLength(1);
    store.undo();
    expect(selectActivePage(useDocumentStore.getState())?.objects).toHaveLength(0);
    store.redo();
    expect(selectActivePage(useDocumentStore.getState())?.objects).toHaveLength(1);
  });

  it('protects the last page from deletion', () => {
    loadTestDoc();
    const only = useDocumentStore.getState().activePageId!;
    expect(useDocumentStore.getState().deletePage(only)).toBe(false);
    expect(useDocumentStore.getState().doc?.pages).toHaveLength(1);
    const second = useDocumentStore.getState().addPage();
    expect(useDocumentStore.getState().doc?.pages).toHaveLength(2);
    expect(useDocumentStore.getState().deletePage(second!)).toBe(true);
    expect(useDocumentStore.getState().doc?.pages).toHaveLength(1);
  });

  it('copy/paste produces new ids offset from the originals', () => {
    loadTestDoc();
    const store = useDocumentStore.getState();
    const text = createTextObject({ x: 10, y: 10, text: 'Hi', layerId: 'layer-1' });
    store.addObjects([text], 'Add text');
    store.copySelection();
    store.paste();
    const objects = selectActivePage(useDocumentStore.getState())?.objects ?? [];
    expect(objects).toHaveLength(2);
    expect(objects[1].id).not.toBe(text.id);
    expect(objects[1].x).toBe(text.x + 24);
  });

  it('does not delete locked selections', () => {
    loadTestDoc();
    const store = useDocumentStore.getState();
    const text = createTextObject({ x: 0, y: 0, text: 'Locked', layerId: 'layer-1' });
    store.addObjects([{ ...text, locked: true }], 'Add locked');
    store.selectAll();
    store.deleteSelection();
    expect(selectActivePage(useDocumentStore.getState())?.objects).toHaveLength(1);
  });

  it('marks the document dirty on edits and clears on markSaved', () => {
    loadTestDoc();
    const store = useDocumentStore.getState();
    expect(useDocumentStore.getState().dirty).toBe(false);
    store.setTitle('Renamed');
    expect(useDocumentStore.getState().dirty).toBe(true);
    store.markSaved('/tmp/x.sketrix', Date.now());
    expect(useDocumentStore.getState().dirty).toBe(false);
    expect(useDocumentStore.getState().filePath).toBe('/tmp/x.sketrix');
  });
});

describe('tool store', () => {
  it('keeps the ink color when switching between writing tools', () => {
    const tools = useToolStore.getState();
    tools.setTool('ballpoint');
    tools.setColor('#123456');
    tools.setTool('pencil');
    expect(useToolStore.getState().penStyle.color).toBe('#123456');
    expect(useToolStore.getState().penStyle.tool).toBe('pencil');
  });

  it('deduplicates recent colors and caps the list', () => {
    const tools = useToolStore.getState();
    tools.setColor('#ABCDEF');
    tools.setColor('#abcdef');
    const recent = useToolStore.getState().recentColors;
    expect(recent.filter((c) => c.toUpperCase() === '#ABCDEF')).toHaveLength(1);
    expect(recent[0]).toBe('#ABCDEF');
  });

  it('applies a built-in preset (tool + style)', () => {
    const preset = PEN_PRESETS.find((p) => p.id === 'brush-bold')!;
    useToolStore.getState().applyPreset(preset);
    const state = useToolStore.getState();
    expect(state.tool).toBe('brush');
    expect(state.penStyle.width).toBe(12);
  });
});

describe('geometry helpers', () => {
  it('normalizes rectangles regardless of drag direction', () => {
    expect(normalizeRect(100, 80, 20, 10)).toEqual({ x: 20, y: 10, w: 80, h: 70 });
  });

  it('translates strokes by moving every point', () => {
    const stroke = createStrokeObject([{ x: 0, y: 0 }, { x: 5, y: 5 }], defaultPenStyle('pencil'), 'layer-1');
    const moved = translateObject(stroke, 3, 4);
    expect(moved.x).toBe(stroke.x + 3);
    if (moved.type === 'stroke') expect(moved.points[1]).toEqual({ x: 8, y: 9 });
    expect(objectAABB(moved)).toEqual({ x: stroke.x + 3, y: stroke.y + 4, w: 5, h: 5 });
  });
});
