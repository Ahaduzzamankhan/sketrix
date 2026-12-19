// Right inspector with Style / Page / Layers tabs.
// Style edits the active tool defaults, or the selected objects when a
// selection exists (applied silently during a drag and committed to history
// on release, so one drag = one undo step). Page edits background/size/notes
// and document settings. Layers manages visibility/lock/opacity/order and
// the active layer that new objects are added to.

import { useEffect, useRef, useState } from 'react';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal,
  AlignStartVertical, Bold, BringToFront, ChevronDown, ChevronUp, Copy, Eye, EyeOff, FileText, Group,
  Italic, Layers, Lock, LockOpen, Paintbrush, Plus, SendToBack, Trash2, Underline, Ungroup, X,
} from 'lucide-react';
import { useDocumentStore, selectActivePage, type HistorySnapshot } from '../stores/documentStore';
import { useToolStore, allPalettes } from '../stores/toolStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import {
  COLOR_PALETTES, DASH_OPTIONS, FONT_FAMILIES, PEN_PRESETS, STICKY_COLORS, TEXT_ALIGN_OPTIONS,
  isLineTool, isWritingTool, shapeFromTool,
} from '../drawing-tools/presets';
import { plainTextFromParagraphs, paragraphsFromPlainText } from '../document-editor/factories';
import { rotateObjectAround, scaleObject, translateObject } from '../canvas/geometry';
import { ColorField, IconBtn, NumberField, SectionTitle, SliderField, Swatch, TextBtn, ToggleRow } from '../components/controls';
import type { ShapeStyle, SketrixObject, TextStyle } from '../types';

function useSilentCommit() {
  const snapRef = useRef<HistorySnapshot | null>(null);
  const begin = () => {
    if (!snapRef.current) snapRef.current = useDocumentStore.getState().snapshot();
  };
  const commit = (label: string) => {
    const snap = snapRef.current;
    snapRef.current = null;
    if (snap) useDocumentStore.getState().commitObjects(snap, label);
  };
  const silentUpdate = (ids: string[], updater: (o: SketrixObject) => SketrixObject) => {
    const store = useDocumentStore.getState();
    const page = selectActivePage(store);
    if (!page) return;
    const idSet = new Set(ids);
    store.replaceActiveObjects(page.objects.map((o) => (idSet.has(o.id) ? updater(o) : o)));
  };
  return { begin, commit, silentUpdate };
}

// ---------------------------------------------------------------------------
// Style tab
// ---------------------------------------------------------------------------

function StyleTab() {
  const tool = useToolStore((s) => s.tool);
  const penStyle = useToolStore((s) => s.penStyle);
  const setPenStyle = useToolStore((s) => s.setPenStyle);
  const shapeStyle = useToolStore((s) => s.shapeStyle);
  const setShapeStyle = useToolStore((s) => s.setShapeStyle);
  const connectorStyle = useToolStore((s) => s.connectorStyle);
  const setConnectorStyle = useToolStore((s) => s.setConnectorStyle);
  const textStyle = useToolStore((s) => s.textStyle);
  const setTextStyle = useToolStore((s) => s.setTextStyle);
  const stickyStyle = useToolStore((s) => s.stickyStyle);
  const setStickyStyle = useToolStore((s) => s.setStickyStyle);
  const setColor = useToolStore((s) => s.setColor);
  const applyPreset = useToolStore((s) => s.applyPreset);
  const customPresets = useToolStore((s) => s.customPresets);
  const saveCustomPreset = useToolStore((s) => s.saveCustomPreset);
  const deleteCustomPreset = useToolStore((s) => s.deleteCustomPreset);
  const recentColors = useToolStore((s) => s.recentColors);
  const customPalettes = useToolStore((s) => s.customPalettes);
  const addPalette = useToolStore((s) => s.addPalette);
  const removePalette = useToolStore((s) => s.removePalette);
  const eraserSize = useToolStore((s) => s.eraserSize);
  const setEraserSize = useToolStore((s) => s.setEraserSize);
  const lassoMode = useToolStore((s) => s.lassoMode);
  const setLassoMode = useToolStore((s) => s.setLassoMode);
  const shapeFillEnabled = useToolStore((s) => s.shapeFillEnabled);
  const setShapeFillEnabled = useToolStore((s) => s.setShapeFillEnabled);
  const shapeStrokeEnabled = useToolStore((s) => s.shapeStrokeEnabled);
  const setShapeStrokeEnabled = useToolStore((s) => s.setShapeStrokeEnabled);
  const connectorRouting = useToolStore((s) => s.connectorRouting);
  const setConnectorRouting = useToolStore((s) => s.setConnectorRouting);
  const connectorArrowStart = useToolStore((s) => s.connectorArrowStart);
  const connectorArrowEnd = useToolStore((s) => s.connectorArrowEnd);
  const setConnectorArrows = useToolStore((s) => s.setConnectorArrows);
  const spotlightRadius = useToolStore((s) => s.spotlightRadius);
  const setSpotlightRadius = useToolStore((s) => s.setSpotlightRadius);
  const laserColor = useToolStore((s) => s.laserColor);
  const setLaserColor = useToolStore((s) => s.setLaserColor);

  const selection = useDocumentStore((s) => s.selection);
  const editingTextId = useDocumentStore((s) => s.editingTextId);
  const doc = useDocumentStore((s) => s.doc);
  const { begin, commit, silentUpdate } = useSilentCommit();
  const [presetName, setPresetName] = useState('');
  const [paletteName, setPaletteName] = useState('');

  const activePageId = useDocumentStore((s) => s.activePageId);
  const page = doc ? doc.pages.find((p) => p.id === activePageId) ?? null : null;
  const selected = page ? page.objects.filter((o) => selection.includes(o.id)) : [];
  const editingObj = editingTextId && page ? page.objects.find((o) => o.id === editingTextId) ?? null : null;
  const firstShape = selected.find((o) => o.type === 'shape');
  const firstConnector = selected.find((o) => o.type === 'connector');

  const currentColor = isWritingTool(tool)
    ? penStyle.color
    : tool === 'connector' || isLineTool(tool)
      ? connectorStyle.color
      : tool === 'text'
        ? textStyle.color
        : tool === 'sticky'
          ? stickyStyle.fill
          : shapeStyle.fill ?? shapeStyle.stroke ?? '#2563EB';

  const applyShapeStyle = (patch: Partial<ShapeStyle>) => {
    if (firstShape) {
      const ids = selected.filter((o) => o.type === 'shape').map((o) => o.id);
      silentUpdate(ids, (o) => (o.type === 'shape' ? { ...o, style: { ...o.style, ...patch } } : o));
    } else {
      setShapeStyle(patch);
    }
  };
  const shapeValues = firstShape && firstShape.type === 'shape' ? firstShape.style : shapeStyle;

  const applyConnectorStyle = (patch: Partial<typeof connectorStyle>) => {
    if (firstConnector) {
      const ids = selected.filter((o) => o.type === 'connector').map((o) => o.id);
      silentUpdate(ids, (o) => (o.type === 'connector' ? { ...o, style: { ...o.style, ...patch } } : o));
    } else {
      setConnectorStyle(patch);
    }
  };

  const textTarget =
    editingObj && (editingObj.type === 'text' || editingObj.type === 'sticky')
      ? editingObj
      : selected.find((o) => o.type === 'text') ?? null;
  const activeTextStyle: TextStyle =
    textTarget && textTarget.type === 'text' ? textTarget.style : textStyle;
  const applyTextStyle = (patch: Partial<TextStyle>) => {
    if (editingObj?.type === 'text') {
      useDocumentStore.getState().updateEditingObject((o) => (o.type === 'text' ? { ...o, style: { ...o.style, ...patch } } : o));
    } else if (textTarget?.type === 'text') {
      silentUpdate([textTarget.id], (o) => (o.type === 'text' ? { ...o, style: { ...o.style, ...patch } } : o));
    } else {
      setTextStyle(patch);
    }
  };

  const stickyTarget =
    editingObj?.type === 'sticky' ? editingObj : selected.find((o) => o.type === 'sticky') ?? null;
  const activeSticky = stickyTarget && stickyTarget.type === 'sticky' ? stickyTarget.style : stickyStyle;
  const applyStickyStyle = (patch: Partial<typeof stickyStyle>) => {
    if (editingObj?.type === 'sticky') {
      useDocumentStore.getState().updateEditingObject((o) => (o.type === 'sticky' ? { ...o, style: { ...o.style, ...patch } } : o));
    } else if (stickyTarget?.type === 'sticky') {
      silentUpdate([stickyTarget.id], (o) => (o.type === 'sticky' ? { ...o, style: { ...o.style, ...patch } } : o));
    } else {
      setStickyStyle(patch);
    }
  };

  const palettes = allPalettes(useToolStore.getState());

  return (
    <div className="sk-scroll overflow-y-auto p-3">
      {selection.length > 0 && <SelectionSection begin={begin} commit={commit} silentUpdate={silentUpdate} />}

      {isWritingTool(tool) && (
        <section aria-label="Pen settings">
          <SectionTitle>Pen — {penStyle.tool}</SectionTitle>
          <div className="mb-2 rounded-md border border-line bg-surface px-3 py-1.5" aria-hidden="true">
            <svg viewBox="0 0 240 44" className="h-11 w-full" preserveAspectRatio="none">
              <path
                d="M8 30 C 60 8, 120 40, 232 14"
                fill="none"
                stroke={penStyle.color}
                strokeWidth={Math.max(1, Math.min(20, penStyle.width))}
                strokeLinecap="round"
                opacity={penStyle.opacity}
              />
            </svg>
          </div>
          <div className="mb-2 grid grid-cols-2 gap-1">
            {PEN_PRESETS.map((preset) => {
              const active = penStyle.tool === preset.style.tool && penStyle.color === preset.style.color && penStyle.width === preset.style.width;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  aria-pressed={active}
                  className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs transition-colors ${
                    active ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-muted hover:border-strong'
                  }`}
                >
                  <span className="h-3 w-3 shrink-0 rounded-full border border-line" style={{ background: preset.style.color }} />
                  <span className="truncate">{preset.name}</span>
                </button>
              );
            })}
          </div>
          {customPresets.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1">
              {customPresets.map((preset) => (
                <span key={preset.id} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface py-0.5 pl-2 pr-1 text-xs text-muted">
                  <button type="button" onClick={() => applyPreset(preset)} title={`Apply ${preset.name}`}>{preset.name}</button>
                  <button type="button" aria-label={`Delete preset ${preset.name}`} className="rounded px-0.5 text-faint hover:text-danger" onClick={() => deleteCustomPreset(preset.id)}>×</button>
                </span>
              ))}
            </div>
          )}
          <div className="mb-2 flex gap-1.5">
            <input
              type="text"
              aria-label="New preset name"
              placeholder="Preset name"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              className="h-8 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-sm text-ink"
            />
            <TextBtn onClick={() => { saveCustomPreset(presetName); setPresetName(''); }}>Save preset</TextBtn>
          </div>
          <SliderField label="Width" value={penStyle.width} min={0.5} max={40} step={0.5} format={(v) => `${v}px`}
            onChange={(v) => setPenStyle({ width: v })} />
          <SliderField label="Opacity" value={penStyle.opacity} min={0.05} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => setPenStyle({ opacity: v })} />
          <SliderField label="Smoothing" value={penStyle.smoothing} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => setPenStyle({ smoothing: v })} />
          <SliderField label="Stabilization" value={penStyle.stabilization} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => setPenStyle({ stabilization: v })} />
          {(penStyle.tool === 'pencil' || penStyle.tool === 'textured') && (
            <SliderField label="Texture" value={penStyle.texture} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => setPenStyle({ texture: v })} />
          )}
          {penStyle.tool === 'calligraphy' && (
            <SliderField label="Nib angle" value={penStyle.nibAngle ?? 38} min={0} max={90} step={1} format={(v) => `${v}°`}
              onChange={(v) => setPenStyle({ nibAngle: v })} />
          )}
          <ToggleRow label="Pressure affects size" checked={penStyle.pressureSize} onChange={(v) => setPenStyle({ pressureSize: v })} />
          <ToggleRow label="Pressure affects opacity" checked={penStyle.pressureOpacity} onChange={(v) => setPenStyle({ pressureOpacity: v })} />
          <ToggleRow label="Tapered ends" checked={penStyle.taper} onChange={(v) => setPenStyle({ taper: v })} />
        </section>
      )}

      {(shapeFromTool(tool) || firstShape) && (
        <section aria-label="Shape settings" className="mt-3">
          <SectionTitle>Shape {firstShape ? '(selected)' : '(new shapes)'}</SectionTitle>
          <ToggleRow label="Fill" checked={shapeValues.fill !== null} onChange={(v) => { begin(); applyShapeStyle({ fill: v ? shapeValues.fill ?? '#DBEAFE' : null }); if (!firstShape) setShapeFillEnabled(v); commit('Shape fill'); }} />
          {shapeValues.fill !== null && (
            <>
              <ColorField label="Fill color" value={shapeValues.fill} onChange={(c) => { begin(); applyShapeStyle({ fill: c ?? '#DBEAFE' }); commit('Shape fill color'); }} />
              <SliderField label="Fill opacity" value={shapeValues.fillOpacity} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
                onStart={begin} onChange={(v) => applyShapeStyle({ fillOpacity: v })} onCommit={() => commit('Shape fill opacity')} />
            </>
          )}
          <ToggleRow label="Outline" checked={shapeValues.stroke !== null} onChange={(v) => { begin(); applyShapeStyle({ stroke: v ? shapeValues.stroke ?? '#2563EB' : null }); if (!firstShape) setShapeStrokeEnabled(v); commit('Shape outline'); }} />
          {shapeValues.stroke !== null && (
            <>
              <ColorField label="Outline color" value={shapeValues.stroke} onChange={(c) => { begin(); applyShapeStyle({ stroke: c ?? '#2563EB' }); commit('Shape outline color'); }} />
              <SliderField label="Outline width" value={shapeValues.strokeWidth} min={0.5} max={24} step={0.5} format={(v) => `${v}px`}
                onStart={begin} onChange={(v) => applyShapeStyle({ strokeWidth: v })} onCommit={() => commit('Shape outline width')} />
            </>
          )}
          <SliderField label="Opacity" value={shapeValues.opacity} min={0.05} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
            onStart={begin} onChange={(v) => applyShapeStyle({ opacity: v })} onCommit={() => commit('Shape opacity')} />
          <label className="mb-2 block">
            <span className="mb-1 block text-xs text-muted">Line style</span>
            <select aria-label="Line style" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink" value={shapeValues.dash}
              onChange={(e) => { begin(); applyShapeStyle({ dash: e.target.value as ShapeStyle['dash'] }); commit('Shape line style'); }}>
              {DASH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <ToggleRow label="Shadow" checked={shapeValues.shadow} onChange={(v) => { begin(); applyShapeStyle({ shadow: v }); commit('Shape shadow'); }} />
        </section>
      )}

      {(isLineTool(tool) || firstConnector) && (
        <section aria-label="Connector settings" className="mt-3">
          <SectionTitle>{tool === 'connector' ? 'Connector' : 'Line'}</SectionTitle>
          <ColorField label="Color" value={firstConnector && firstConnector.type === 'connector' ? firstConnector.style.color : connectorStyle.color}
            onChange={(c) => { begin(); applyConnectorStyle({ color: c ?? connectorStyle.color }); commit('Line color'); }} />
          <SliderField label="Width" value={firstConnector && firstConnector.type === 'connector' ? firstConnector.style.width : connectorStyle.width} min={0.5} max={24} step={0.5} format={(v) => `${v}px`}
            onStart={begin} onChange={(v) => applyConnectorStyle({ width: v })} onCommit={() => commit('Line width')} />
          <SliderField label="Opacity" value={firstConnector && firstConnector.type === 'connector' ? firstConnector.style.opacity : connectorStyle.opacity} min={0.05} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
            onStart={begin} onChange={(v) => applyConnectorStyle({ opacity: v })} onCommit={() => commit('Line opacity')} />
          <label className="mb-2 block">
            <span className="mb-1 block text-xs text-muted">Line style</span>
            <select aria-label="Line style" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink"
              value={firstConnector && firstConnector.type === 'connector' ? firstConnector.style.dash : connectorStyle.dash}
              onChange={(e) => { begin(); applyConnectorStyle({ dash: e.target.value as ShapeStyle['dash'] }); commit('Line style'); }}>
              {DASH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          {tool === 'connector' && !firstConnector && (
            <>
              <label className="mb-2 block">
                <span className="mb-1 block text-xs text-muted">Routing</span>
                <select aria-label="Connector routing" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink" value={connectorRouting}
                  onChange={(e) => setConnectorRouting(e.target.value as typeof connectorRouting)}>
                  <option value="straight">Straight</option>
                  <option value="curved">Curved</option>
                  <option value="elbow">Elbow</option>
                </select>
              </label>
              <ToggleRow label="Arrow at start" checked={connectorArrowStart} onChange={(v) => setConnectorArrows(v, connectorArrowEnd)} />
              <ToggleRow label="Arrow at end" checked={connectorArrowEnd} onChange={(v) => setConnectorArrows(connectorArrowStart, v)} />
            </>
          )}
        </section>
      )}

      {(tool === 'text' || textTarget) && (
        <section aria-label="Text settings" className="mt-3">
          <SectionTitle>Text {textTarget ? '(selected)' : '(new text)'}</SectionTitle>
          <label className="mb-2 block">
            <span className="mb-1 block text-xs text-muted">Font</span>
            <select aria-label="Font family" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink" value={activeTextStyle.fontFamily}
              onChange={(e) => { begin(); applyTextStyle({ fontFamily: e.target.value }); commit('Text font'); }}>
              {FONT_FAMILIES.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
          <SliderField label="Size" value={activeTextStyle.fontSize} min={8} max={96} step={1} format={(v) => `${v}px`}
            onStart={begin} onChange={(v) => applyTextStyle({ fontSize: v })} onCommit={() => commit('Text size')} />
          <div className="mb-2 flex gap-1">
            <IconBtn label="Bold" active={activeTextStyle.bold} onClick={() => { begin(); applyTextStyle({ bold: !activeTextStyle.bold }); commit('Text bold'); }}><Bold size={15} /></IconBtn>
            <IconBtn label="Italic" active={activeTextStyle.italic} onClick={() => { begin(); applyTextStyle({ italic: !activeTextStyle.italic }); commit('Text italic'); }}><Italic size={15} /></IconBtn>
            <IconBtn label="Underline" active={activeTextStyle.underline} onClick={() => { begin(); applyTextStyle({ underline: !activeTextStyle.underline }); commit('Text underline'); }}><Underline size={15} /></IconBtn>
          </div>
          <div className="mb-2 flex gap-1">
            {TEXT_ALIGN_OPTIONS.map((o) => (
              <TextBtn key={o.value} active={activeTextStyle.align === o.value} className="flex-1 justify-center px-1"
                onClick={() => { begin(); applyTextStyle({ align: o.value }); commit('Text alignment'); }}>
                {o.label.replace('Align ', '')}
              </TextBtn>
            ))}
          </div>
          <SliderField label="Line height" value={activeTextStyle.lineHeight} min={0.8} max={2.5} step={0.05} format={(v) => v.toFixed(2)}
            onStart={begin} onChange={(v) => applyTextStyle({ lineHeight: v })} onCommit={() => commit('Text line height')} />
          <SliderField label="Letter spacing" value={activeTextStyle.letterSpacing} min={0} max={10} step={0.5} format={(v) => `${v}px`}
            onStart={begin} onChange={(v) => applyTextStyle({ letterSpacing: v })} onCommit={() => commit('Text letter spacing')} />
          <ColorField label="Text color" value={activeTextStyle.color} onChange={(c) => { begin(); applyTextStyle({ color: c ?? activeTextStyle.color }); commit('Text color'); }} />
          <ColorField label="Background color" value={activeTextStyle.backgroundColor ?? ''} allowNone
            onChange={(c) => { begin(); applyTextStyle({ backgroundColor: c }); commit('Text background'); }} />
        </section>
      )}

      {(tool === 'sticky' || stickyTarget) && (
        <section aria-label="Sticky note settings" className="mt-3">
          <SectionTitle>Sticky note</SectionTitle>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {STICKY_COLORS.map((c) => (
              <Swatch key={c} color={c} label={`Sticky color ${c}`} active={activeSticky.fill === c}
                onClick={() => { begin(); applyStickyStyle({ fill: c }); commit('Sticky color'); }} />
            ))}
          </div>
          <ColorField label="Fill color" value={activeSticky.fill} onChange={(c) => { begin(); applyStickyStyle({ fill: c ?? activeSticky.fill }); commit('Sticky color'); }} />
          <SliderField label="Font size" value={activeSticky.fontSize} min={10} max={36} step={1} format={(v) => `${v}px`}
            onStart={begin} onChange={(v) => applyStickyStyle({ fontSize: v })} onCommit={() => commit('Sticky font size')} />
        </section>
      )}

      {(tool === 'pixel-eraser' || tool === 'stroke-eraser' || tool === 'object-eraser') && (
        <section aria-label="Eraser settings" className="mt-3">
          <SectionTitle>Eraser</SectionTitle>
          <SliderField label="Size" value={eraserSize} min={4} max={120} step={1} format={(v) => `${v}px`} onChange={setEraserSize} />
        </section>
      )}
      {tool === 'lasso' && (
        <section aria-label="Lasso settings" className="mt-3">
          <SectionTitle>Lasso</SectionTitle>
          <div className="flex gap-1">
            <TextBtn active={lassoMode === 'freehand'} className="flex-1 justify-center" onClick={() => setLassoMode('freehand')}>Freehand</TextBtn>
            <TextBtn active={lassoMode === 'rect'} className="flex-1 justify-center" onClick={() => setLassoMode('rect')}>Rectangle</TextBtn>
          </div>
        </section>
      )}
      {tool === 'spotlight' && (
        <section aria-label="Spotlight settings" className="mt-3">
          <SectionTitle>Spotlight</SectionTitle>
          <SliderField label="Radius" value={spotlightRadius} min={40} max={600} step={5} format={(v) => `${v}px`} onChange={setSpotlightRadius} />
        </section>
      )}
      {tool === 'laser' && (
        <section aria-label="Laser settings" className="mt-3">
          <SectionTitle>Laser pointer</SectionTitle>
          <ColorField label="Color" value={laserColor} onChange={(c) => setLaserColor(c ?? laserColor)} />
        </section>
      )}

      <section aria-label="Colors" className="mt-3">
        <SectionTitle>Tool color</SectionTitle>
        <ColorField label="Color" value={currentColor} onChange={(c) => { if (c) setColor(c); }} />
        {recentColors.length > 0 && (
          <>
            <span className="mb-1 block text-xs text-muted">Recent</span>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {recentColors.map((c) => (
                <Swatch key={`recent-${c}`} color={c} label={`Recent color ${c}`} active={currentColor.toUpperCase() === c.toUpperCase()} onClick={() => setColor(c)} />
              ))}
            </div>
          </>
        )}
        {palettes.map((palette) => (
          <div key={palette.name} className="mb-2">
            <span className="mb-1 flex items-center justify-between text-xs text-muted">
              <span>{palette.name}</span>
              {palette.custom && (
                <button type="button" aria-label={`Remove palette ${palette.name}`} className="text-faint hover:text-danger" onClick={() => removePalette(palette.name)}>×</button>
              )}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {palette.colors.map((c) => (
                <Swatch key={`${palette.name}-${c}`} color={c} label={`${palette.name} ${c}`} active={currentColor.toUpperCase() === c.toUpperCase()} onClick={() => setColor(c)} />
              ))}
            </div>
          </div>
        ))}
        <div className="flex gap-1.5">
          <input type="text" aria-label="New palette name" placeholder="Palette name" value={paletteName}
            onChange={(e) => setPaletteName(e.target.value)}
            className="h-8 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-sm text-ink" />
          <TextBtn disabled={recentColors.length === 0} onClick={() => { addPalette(paletteName, recentColors); setPaletteName(''); }}>
            Add from recent
          </TextBtn>
        </div>
        <p className="mt-1 text-2xs text-faint">Built-in palettes: {COLOR_PALETTES.map((p) => p.name).join(', ')}.</p>
      </section>
    </div>
  );
}

function SelectionSection({ begin, commit, silentUpdate }: {
  begin: () => void;
  commit: (label: string) => void;
  silentUpdate: (ids: string[], updater: (o: SketrixObject) => SketrixObject) => void;
}) {
  const store = useDocumentStore.getState();
  const doc = store.doc;
  const page = selectActivePage(store);
  const selected = doc && page ? page.objects.filter((o) => store.selection.includes(o.id)) : [];
  const [textValue, setTextValue] = useState('');
  const firstId = selected.length === 1 ? selected[0].id : 'multi';
  useEffect(() => {
    if (selected.length !== 1) return;
    const o = selected[0];
    setTextValue(o.type === 'text' ? plainTextFromParagraphs(o.content.paragraphs) : o.type === 'sticky' || (o.type === 'shape' && o.text) ? (o.text ?? '') : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstId]);
  if (!doc || !page || selected.length === 0) return null;
  const first = selected[0];
  const allLocked = selected.every((o) => o.locked);
  const anyGrouped = selected.some((o) => o.groupId);

  const commitText = () => {
    if (selected.length !== 1) return;
    const o = selected[0];
    if (o.type === 'text') {
      store.updateObjects([o.id], (obj) => (obj.type === 'text' ? { ...obj, content: { paragraphs: paragraphsFromPlainText(textValue, obj.style) }, style: obj.style } : obj), 'Edit text');
    } else if (o.type === 'sticky') {
      store.updateObjects([o.id], (obj) => (obj.type === 'sticky' ? { ...obj, text: textValue } : obj), 'Edit sticky note');
    } else if (o.type === 'shape') {
      store.updateObjects([o.id], (obj) => (obj.type === 'shape' ? { ...obj, text: textValue } : obj), 'Edit shape text');
    }
  };

  return (
    <section aria-label="Selection" className="mb-3 border-b border-line pb-3">
      <SectionTitle>Selection — {selected.length} object{selected.length === 1 ? '' : 's'}</SectionTitle>
      {selected.length === 1 && (
        <>
          <div className="mb-2 grid grid-cols-2 gap-2">
            <NumberField label="X" value={Math.round(first.x)} onCommit={(v) => store.updateObjects([first.id], (o) => translateObject(o, v - o.x, 0), 'Move')} />
            <NumberField label="Y" value={Math.round(first.y)} onCommit={(v) => store.updateObjects([first.id], (o) => translateObject(o, 0, v - o.y), 'Move')} />
            <NumberField label="Width" value={Math.round(first.width)} min={1} onCommit={(v) => store.updateObjects([first.id], (o) => scaleObject(o, Math.max(1, v) / Math.max(1, o.width), 1, o.x, o.y), 'Resize')} />
            <NumberField label="Height" value={Math.round(first.height)} min={1} onCommit={(v) => store.updateObjects([first.id], (o) => scaleObject(o, 1, Math.max(1, v) / Math.max(1, o.height), o.x, o.y), 'Resize')} />
            <NumberField label="Rotation (°)" value={Math.round(first.rotation)} onCommit={(v) => {
              const cx = first.x + first.width / 2;
              const cy = first.y + first.height / 2;
              store.updateObjects([first.id], (o) => rotateObjectAround(o, v - o.rotation, cx, cy), 'Rotate');
            }} />
          </div>
          {(first.type === 'text' || first.type === 'sticky' || first.type === 'shape') && (
            <label className="mb-2 block">
              <span className="mb-1 block text-xs text-muted">Content</span>
              <textarea
                aria-label="Object content"
                className="h-20 w-full resize-y rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink"
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                onBlur={commitText}
              />
            </label>
          )}
        </>
      )}
      <SliderField label="Opacity" value={first.opacity} min={0.05} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`}
        onStart={begin}
        onChange={(v) => silentUpdate(store.selection, (o) => ({ ...o, opacity: v }))}
        onCommit={() => commit('Object opacity')} />
      <div className="mb-2 flex flex-wrap gap-1">
        <TextBtn onClick={() => store.duplicateSelection()} title="Duplicate (Ctrl+D)"><Copy size={14} /> Duplicate</TextBtn>
        <TextBtn danger onClick={() => store.deleteSelection()} title="Delete (Del)"><Trash2 size={14} /> Delete</TextBtn>
        <TextBtn disabled={selected.length < 2} onClick={() => store.groupSelection()} title="Group"><Group size={14} /> Group</TextBtn>
        <TextBtn disabled={!anyGrouped} onClick={() => store.ungroupSelection()} title="Ungroup"><Ungroup size={14} /> Ungroup</TextBtn>
        <TextBtn onClick={() => store.lockSelection(!allLocked)} title={allLocked ? 'Unlock' : 'Lock'}>
          {allLocked ? <LockOpen size={14} /> : <Lock size={14} />} {allLocked ? 'Unlock' : 'Lock'}
        </TextBtn>
      </div>
      <span className="mb-1 block text-xs text-muted">Align</span>
      <div className="mb-2 flex flex-wrap gap-1">
        <IconBtn label="Align left" onClick={() => store.alignSelection('left')}><AlignStartVertical size={15} /></IconBtn>
        <IconBtn label="Align centers horizontally" onClick={() => store.alignSelection('hcenter')}><AlignCenterHorizontal size={15} /></IconBtn>
        <IconBtn label="Align right" onClick={() => store.alignSelection('right')}><AlignEndHorizontal size={15} /></IconBtn>
        <IconBtn label="Align top" onClick={() => store.alignSelection('top')}><AlignStartHorizontal size={15} /></IconBtn>
        <IconBtn label="Align centers vertically" onClick={() => store.alignSelection('vcenter')}><AlignCenterVertical size={15} /></IconBtn>
        <IconBtn label="Align bottom" onClick={() => store.alignSelection('bottom')}><AlignEndVertical size={15} /></IconBtn>
      </div>
      <span className="mb-1 block text-xs text-muted">Distribute &amp; arrange</span>
      <div className="flex flex-wrap gap-1">
        <TextBtn disabled={selected.length < 3} onClick={() => store.distributeSelection('horizontal')} title="Distribute horizontally">Distribute ↔</TextBtn>
        <TextBtn disabled={selected.length < 3} onClick={() => store.distributeSelection('vertical')} title="Distribute vertically">Distribute ↕</TextBtn>
        <IconBtn label="Bring to front" onClick={() => store.reorderSelection('front')}><BringToFront size={15} /></IconBtn>
        <IconBtn label="Send to back" onClick={() => store.reorderSelection('back')}><SendToBack size={15} /></IconBtn>
        <TextBtn onClick={() => store.reorderSelection('forward')} title="Bring forward">Forward</TextBtn>
        <TextBtn onClick={() => store.reorderSelection('backward')} title="Send backward">Backward</TextBtn>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page tab
// ---------------------------------------------------------------------------

function PageTab() {
  const page = useDocumentStore((s) => selectActivePage(s));
  const doc = useDocumentStore((s) => s.doc);
  const workspace = useDocumentStore((s) => s.doc?.workspace ?? '');
  const width = useDocumentStore((s) => s.doc?.width ?? 1280);
  const height = useDocumentStore((s) => s.doc?.height ?? 720);
  const settings = useDocumentStore((s) => s.doc?.settings);
  const setSettings = useDocumentStore((s) => s.setSettings);
  const setPageSize = useDocumentStore((s) => s.setPageSize);
  const { begin, commit } = useSilentCommit();
  const [notes, setNotes] = useState('');
  const [sizeW, setSizeW] = useState(width);
  const [sizeH, setSizeH] = useState(height);

  useEffect(() => { setNotes(page?.notes ?? ''); }, [page?.id]);
  useEffect(() => { setSizeW(width); setSizeH(height); }, [width, height]);

  if (!doc || !page) return <p className="p-3 text-sm text-muted">No document open.</p>;

  const patchPage = (patch: Partial<typeof page>) => {
    useDocumentStore.getState().updatePageSilent(page.id, patch);
  };

  return (
    <div className="sk-scroll overflow-y-auto p-3">
      <SectionTitle>Page background</SectionTitle>
      <ColorField label="Background color" value={page.background.color}
        onChange={(c) => { begin(); patchPage({ background: { ...page.background, color: c ?? '#FFFFFF' } }); commit('Page background color'); }} />
      <label className="mb-2 block">
        <span className="mb-1 block text-xs text-muted">Pattern</span>
        <select aria-label="Background pattern" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink" value={page.background.pattern}
          onChange={(e) => { begin(); patchPage({ background: { ...page.background, pattern: e.target.value as typeof page.background.pattern } }); commit('Page pattern'); }}>
          <option value="none">None</option>
          <option value="grid">Grid</option>
          <option value="dots">Dots</option>
          <option value="lines">Lines</option>
        </select>
      </label>
      {page.background.pattern !== 'none' && (
        <>
          <SliderField label="Grid size" value={page.background.gridSize} min={8} max={96} step={1} format={(v) => `${v}px`}
            onStart={begin} onChange={(v) => patchPage({ background: { ...page.background, gridSize: v } })} onCommit={() => commit('Grid size')} />
          <ColorField label="Grid color" value={page.background.gridColor}
            onChange={(c) => { begin(); patchPage({ background: { ...page.background, gridColor: c ?? '#D4D4D8' } }); commit('Grid color'); }} />
        </>
      )}

      <div className="mt-3 border-t border-line pt-3">
        <SectionTitle>Page size ({workspace})</SectionTitle>
        <div className="mb-2 grid grid-cols-2 gap-2">
          <NumberField label="Width" value={sizeW} min={100} onCommit={(v) => { setSizeW(v); setPageSize(v, sizeH); }} />
          <NumberField label="Height" value={sizeH} min={100} onCommit={(v) => { setSizeH(v); setPageSize(sizeW, v); }} />
        </div>
        <p className="text-2xs text-faint">Applies to all pages. Whiteboard pages are infinite; size is the export frame.</p>
      </div>

      {settings && (
        <div className="mt-3 border-t border-line pt-3">
          <SectionTitle>Document settings</SectionTitle>
          <ToggleRow label="Snap to grid" checked={settings.gridSnap} onChange={(v) => setSettings({ gridSnap: v })} />
          <ToggleRow label="Snap to objects" checked={settings.objectSnap} onChange={(v) => setSettings({ objectSnap: v })} />
          <label className="mb-2 block">
            <span className="mb-1 block text-xs text-muted">Default font</span>
            <select aria-label="Default font" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink" value={settings.defaultFont}
              onChange={(e) => setSettings({ defaultFont: e.target.value })}>
              {FONT_FAMILIES.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
          <label className="mb-2 block">
            <span className="mb-1 block text-xs text-muted">Autosave interval</span>
            <select aria-label="Autosave interval" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink" value={settings.autosaveSeconds}
              onChange={(e) => setSettings({ autosaveSeconds: Number(e.target.value) })}>
              <option value={0}>Off</option>
              <option value={15}>Every 15 seconds</option>
              <option value={30}>Every 30 seconds</option>
              <option value={60}>Every minute</option>
              <option value={120}>Every 2 minutes</option>
            </select>
          </label>
        </div>
      )}

      <div className="mt-3 border-t border-line pt-3">
        <SectionTitle>Page notes</SectionTitle>
        <textarea
          aria-label="Page notes"
          className="h-32 w-full resize-y rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink"
          placeholder="Speaker notes / page notes…"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => { if (notes !== page.notes) useDocumentStore.getState().updatePage(page.id, { notes }, 'Edit notes'); }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Layers tab
// ---------------------------------------------------------------------------

function LayersTab() {
  const layers = useDocumentStore((s) => s.doc?.layers ?? []);
  const addLayer = useDocumentStore((s) => s.addLayer);
  const removeLayer = useDocumentStore((s) => s.removeLayer);
  const updateLayer = useDocumentStore((s) => s.updateLayer);
  const reorderLayer = useDocumentStore((s) => s.reorderLayer);
  const activeLayerId = useWorkspaceStore((s) => s.activeLayerId);
  const setActiveLayerId = useWorkspaceStore((s) => s.setActiveLayerId);
  const openDialog = useWorkspaceStore((s) => s.openDialog);
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [opacityDrafts, setOpacityDrafts] = useState<Record<string, number>>({});

  if (layers.length === 0) return <p className="p-3 text-sm text-muted">No layers.</p>;
  const activeId = activeLayerId ?? layers[layers.length - 1]?.id;
  const display = [...layers].reverse();

  return (
    <div className="sk-scroll overflow-y-auto p-3">
      <div className="mb-2 flex items-center justify-between">
        <SectionTitle>Layers</SectionTitle>
        <TextBtn onClick={() => { const id = addLayer(); if (id) setActiveLayerId(id); }} title="Add layer">
          <Plus size={14} /> Layer
        </TextBtn>
      </div>
      <div className="flex flex-col gap-1.5">
        {display.map((layer) => {
          const isActive = layer.id === activeId;
          const name = nameDrafts[layer.id] ?? layer.name;
          const opacity = opacityDrafts[layer.id] ?? layer.opacity;
          return (
            <div
              key={layer.id}
              className={`rounded-md border px-2 py-1.5 ${isActive ? 'border-accent bg-accent-soft' : 'border-line bg-surface'}`}
            >
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  aria-label={`Make ${layer.name} the active layer`}
                  aria-pressed={isActive}
                  onClick={() => setActiveLayerId(layer.id)}
                >
                  <span className="block truncate text-sm font-medium text-ink">{layer.name}</span>
                  <span className="block text-2xs text-faint">{isActive ? 'Active layer' : 'Click to activate'}</span>
                </button>
                <IconBtn label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`} onClick={() => updateLayer(layer.id, { visible: !layer.visible }, layer.visible ? 'Hide layer' : 'Show layer')}>
                  {layer.visible ? <Eye size={15} /> : <EyeOff size={15} />}
                </IconBtn>
                <IconBtn label={layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`} active={layer.locked} onClick={() => updateLayer(layer.id, { locked: !layer.locked }, layer.locked ? 'Unlock layer' : 'Lock layer')}>
                  {layer.locked ? <Lock size={15} /> : <LockOpen size={15} />}
                </IconBtn>
                <IconBtn label={`Move ${layer.name} up`} disabled={layer.id === layers[layers.length - 1].id} onClick={() => reorderLayer(layer.id, 1)}><ChevronUp size={15} /></IconBtn>
                <IconBtn label={`Move ${layer.name} down`} disabled={layer.id === layers[0].id} onClick={() => reorderLayer(layer.id, -1)}><ChevronDown size={15} /></IconBtn>
                <IconBtn label={`Delete ${layer.name}`} danger disabled={layers.length <= 1}
                  onClick={() => openDialog('confirm', {
                    message: `Delete layer '${layer.name}'? Objects on it will be removed. This can be undone.`,
                    confirmLabel: 'Delete layer',
                    onConfirm: () => removeLayer(layer.id),
                  })}>
                  <Trash2 size={15} />
                </IconBtn>
              </div>
              <input
                type="text"
                aria-label={`Rename ${layer.name}`}
                className="mt-1 h-7 w-full rounded-md border border-line bg-surface px-2 text-xs text-ink"
                value={name}
                onChange={(e) => setNameDrafts((d) => ({ ...d, [layer.id]: e.target.value }))}
                onBlur={() => {
                  const next = (nameDrafts[layer.id] ?? layer.name).trim();
                  if (next && next !== layer.name) updateLayer(layer.id, { name: next }, 'Rename layer');
                  setNameDrafts((d) => { const c = { ...d }; delete c[layer.id]; return c; });
                }}
              />
              <label className="mt-1 flex items-center gap-2 text-2xs text-muted">
                <span className="w-14 shrink-0">Opacity {Math.round(opacity * 100)}%</span>
                <input
                  type="range" min={0.1} max={1} step={0.05} value={opacity} className="flex-1"
                  aria-label={`Opacity of ${layer.name}`}
                  onChange={(e) => setOpacityDrafts((d) => ({ ...d, [layer.id]: Number(e.target.value) }))}
                  onPointerUp={() => { const v = opacityDrafts[layer.id]; if (v !== undefined && v !== layer.opacity) updateLayer(layer.id, { opacity: v }, 'Layer opacity'); }}
                  onBlur={() => { const v = opacityDrafts[layer.id]; if (v !== undefined && v !== layer.opacity) updateLayer(layer.id, { opacity: v }, 'Layer opacity'); }}
                />
              </label>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-2xs text-faint">New objects are added to the active layer. Hidden or locked layers cannot be edited.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------

export function Inspector() {
  const tab = useWorkspaceStore((s) => s.inspectorTab);
  const setTab = useWorkspaceStore((s) => s.setInspectorTab);
  const width = useWorkspaceStore((s) => s.rightPanelWidth);
  const setLayout = useWorkspaceStore((s) => s.setLayout);

  return (
    <aside aria-label="Inspector" className="flex shrink-0 flex-col border-l border-line bg-panel" style={{ width }}>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-2">
        <button type="button" aria-label="Style tab" aria-pressed={tab === 'style'} onClick={() => setTab('style')}
          className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-xs ${tab === 'style' ? 'bg-accent-soft font-semibold text-accent' : 'text-muted hover:bg-hover'}`}>
          <Paintbrush size={14} /> Style
        </button>
        <button type="button" aria-label="Page tab" aria-pressed={tab === 'page'} onClick={() => setTab('page')}
          className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-xs ${tab === 'page' ? 'bg-accent-soft font-semibold text-accent' : 'text-muted hover:bg-hover'}`}>
          <FileText size={14} /> Page
        </button>
        <button type="button" aria-label="Layers tab" aria-pressed={tab === 'layers'} onClick={() => setTab('layers')}
          className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-xs ${tab === 'layers' ? 'bg-accent-soft font-semibold text-accent' : 'text-muted hover:bg-hover'}`}>
          <Layers size={14} /> Layers
        </button>
        <span className="flex-1" />
        <IconBtn label="Close inspector" onClick={() => setLayout({ rightPanelOpen: false })}><X size={15} /></IconBtn>
      </div>
      {tab === 'style' && <StyleTab />}
      {tab === 'page' && <PageTab />}
      {tab === 'layers' && <LayersTab />}
    </aside>
  );
}
