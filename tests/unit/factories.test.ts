import { describe, expect, it } from 'vitest';
import {
  cloneObjects,
  createDocument,
  createLayer,
  createPage,
  createStrokeObject,
  createTextObject,
  DOCUMENT_TEMPLATES,
  plainTextFromParagraphs,
} from '../../src/document-editor/factories';
import { defaultPenStyle } from '../../src/drawing-tools/presets';

describe('document factories', () => {
  it('creates an infinite whiteboard from the default template', () => {
    const doc = createDocument();
    expect(doc.format).toBe('sketrix');
    expect(doc.version).toBe(2);
    expect(doc.workspace).toBe('whiteboard');
    expect(doc.infinite).toBe(true);
    expect(doc.pages).toHaveLength(1);
    expect(doc.layers).toHaveLength(1);
  });

  it('creates a 16:9 presentation from its template', () => {
    const doc = createDocument({ templateId: 'presentation-16-9', title: 'Deck' });
    expect(doc.workspace).toBe('presentation');
    expect(doc.infinite).toBe(false);
    expect(doc.width).toBe(1280);
    expect(doc.height).toBe(720);
    expect(doc.title).toBe('Deck');
    expect(doc.pages[0].title).toBe('Title slide');
  });

  it('every template declares a workspace and positive dimensions', () => {
    for (const template of DOCUMENT_TEMPLATES) {
      expect(template.width).toBeGreaterThan(0);
      expect(template.height).toBeGreaterThan(0);
      expect(['whiteboard', 'notebook', 'presentation']).toContain(template.workspace);
    }
  });

  it('clones objects with fresh ids and offsets stroke points', () => {
    const stroke = createStrokeObject(
      [{ x: 10, y: 20 }, { x: 30, y: 40 }],
      defaultPenStyle('ballpoint'),
      'layer-1',
    );
    const [copy] = cloneObjects([stroke], 5, 7);
    expect(copy.id).not.toBe(stroke.id);
    expect(copy.x).toBe(stroke.x + 5);
    if (copy.type === 'stroke' && stroke.type === 'stroke') {
      expect(copy.points[0]).toEqual({ x: 15, y: 27 });
      expect(copy.points[1]).toEqual({ x: 35, y: 47 });
    } else {
      throw new Error('expected stroke copy');
    }
  });

  it('builds text objects whose plain text round-trips', () => {
    const text = createTextObject({ x: 0, y: 0, text: 'Hello\nWorld', layerId: 'layer-1' });
    expect(plainTextFromParagraphs(text.content.paragraphs)).toBe('Hello\nWorld');
    expect(text.content.paragraphs).toHaveLength(2);
  });

  it('creates pages and layers with unique ids', () => {
    const a = createPage();
    const b = createPage();
    expect(a.id).not.toBe(b.id);
    expect(createLayer('Ink').name).toBe('Ink');
  });
});
