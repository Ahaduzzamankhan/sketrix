import { describe, expect, it } from 'vitest';
import fixtureText from '../fixtures/sample.sketrix?raw';
import { migrateDocument, parseDocumentJson, serializeDocument, validateDocument } from '../../src/services/migration';
import { createDocument } from '../../src/document-editor/factories';

describe('document migration & validation', () => {
  it('parses the Rust-generated sample fixture', () => {
    const doc = parseDocumentJson(fixtureText);
    expect(doc.format).toBe('sketrix');
    expect(doc.version).toBe(2);
    expect(doc.pages.length).toBeGreaterThanOrEqual(1);
    expect(doc.layers.length).toBeGreaterThanOrEqual(1);
    expect(() => validateDocument(doc)).not.toThrow();
  });

  it('round-trips a created document through JSON', () => {
    const doc = createDocument({ title: 'Round trip' });
    const parsed = parseDocumentJson(serializeDocument(doc));
    expect(parsed.title).toBe('Round trip');
    expect(parsed.id).toBe(doc.id);
  });

  it('migrates a minimal v1 document to v2', () => {
    const doc = migrateDocument({
      format: 'sketrix',
      version: 1,
      id: 'doc-v1',
      title: 'Legacy',
      workspace: 'whiteboard',
      width: 1280,
      height: 720,
      pages: [{ id: 'page-1', objects: [] }],
      layers: [{ id: 'layer-1', name: 'Layer 1' }],
    });
    expect(doc.version).toBe(2);
    expect(doc.pages[0].background.color).toBeTruthy();
    expect(doc.pages[0].notes).toBeDefined();
  });

  it('rejects invalid JSON and foreign formats with clear errors', () => {
    expect(() => parseDocumentJson('{not json')).toThrow(/not valid JSON/);
    expect(() => migrateDocument({ format: 'other', version: 2 })).toThrow(/Unsupported document format/);
    expect(() => migrateDocument(null)).toThrow(/not a JSON object/);
  });

  it('rejects a document whose objects reference missing layers', () => {
    const doc = createDocument();
    doc.pages[0].objects = [
      {
        id: 'bad-1',
        type: 'shape',
        layerId: 'missing-layer',
        x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, locked: false,
        shape: 'rectangle',
        style: { fill: null, fillOpacity: 1, stroke: '#000000', strokeWidth: 1, opacity: 1, dash: 'solid', shadow: false },
      } as never,
    ];
    expect(() => validateDocument(doc)).toThrow(/missing layer/);
  });
});
