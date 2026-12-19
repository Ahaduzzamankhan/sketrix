import { create } from 'zustand';
import type { ConnectorRouting, ConnectorStyle, ShapeStyle, StickyStyle, StrokeStyle, TextStyle, ToolId } from '../types';
import {
  COLOR_PALETTES,
  DEFAULT_CONNECTOR_STYLE,
  DEFAULT_SHAPE_STYLE,
  DEFAULT_STICKY_STYLE,
  DEFAULT_TEXT_STYLE,
  defaultPenStyle,
  isWritingTool,
  type PenPreset,
} from '../drawing-tools/presets';

export interface Palette {
  name: string;
  colors: string[];
  custom?: boolean;
}

interface ToolStoreState {
  tool: ToolId;
  lastWritingTool: ToolId;
  lastEraserTool: ToolId;
  penStyle: StrokeStyle;
  shapeStyle: ShapeStyle;
  connectorStyle: ConnectorStyle;
  textStyle: TextStyle;
  stickyStyle: StickyStyle;
  recentColors: string[];
  customPalettes: Palette[];
  customPresets: PenPreset[];
  eraserSize: number;
  lassoMode: 'freehand' | 'rect';
  shapeFillEnabled: boolean;
  shapeStrokeEnabled: boolean;
  connectorRouting: ConnectorRouting;
  connectorArrowStart: boolean;
  connectorArrowEnd: boolean;
  spotlightRadius: number;
  laserColor: string;

  setTool: (tool: ToolId) => void;
  setPenStyle: (patch: Partial<StrokeStyle>) => void;
  setShapeStyle: (patch: Partial<ShapeStyle>) => void;
  setConnectorStyle: (patch: Partial<ConnectorStyle>) => void;
  setTextStyle: (patch: Partial<TextStyle>) => void;
  setStickyStyle: (patch: Partial<StickyStyle>) => void;
  setColor: (color: string) => void;
  pushRecentColor: (color: string) => void;
  applyPreset: (preset: PenPreset) => void;
  saveCustomPreset: (name: string) => void;
  deleteCustomPreset: (id: string) => void;
  addPalette: (name: string, colors: string[]) => void;
  removePalette: (name: string) => void;
  setEraserSize: (size: number) => void;
  setLassoMode: (mode: 'freehand' | 'rect') => void;
  setShapeFillEnabled: (enabled: boolean) => void;
  setShapeStrokeEnabled: (enabled: boolean) => void;
  setConnectorRouting: (routing: ConnectorRouting) => void;
  setConnectorArrows: (arrowStart: boolean, arrowEnd: boolean) => void;
  setSpotlightRadius: (r: number) => void;
  setLaserColor: (c: string) => void;
}

export const useToolStore = create<ToolStoreState>()((set, get) => ({
  tool: 'ballpoint',
  lastWritingTool: 'ballpoint',
  lastEraserTool: 'pixel-eraser',
  penStyle: defaultPenStyle('ballpoint'),
  shapeStyle: { ...DEFAULT_SHAPE_STYLE },
  connectorStyle: { ...DEFAULT_CONNECTOR_STYLE },
  textStyle: { ...DEFAULT_TEXT_STYLE },
  stickyStyle: { ...DEFAULT_STICKY_STYLE },
  recentColors: ['#111827', '#2563EB', '#DC2626', '#16A34A'],
  customPalettes: [],
  customPresets: [],
  eraserSize: 16,
  lassoMode: 'freehand',
  shapeFillEnabled: true,
  shapeStrokeEnabled: true,
  connectorRouting: 'straight',
  connectorArrowStart: false,
  connectorArrowEnd: true,
  spotlightRadius: 140,
  laserColor: '#EF4444',

  setTool: (tool) => {
    const s = get();
    const patch: Partial<ToolStoreState> = { tool };
    if (isWritingTool(tool)) {
      if (s.penStyle.tool !== tool) {
        const prev = s.penStyle;
        const fresh = defaultPenStyle(tool);
        // Keep the user's colour when switching between ink-like tools.
        if (tool !== 'highlighter' && tool !== 'laser') {
          fresh.color = prev.color;
        }
        patch.penStyle = fresh;
      }
      patch.lastWritingTool = tool;
    }
    if (tool === 'pixel-eraser' || tool === 'stroke-eraser' || tool === 'object-eraser') {
      patch.lastEraserTool = tool;
    }
    set(patch);
  },

  setPenStyle: (patch) => set({ penStyle: { ...get().penStyle, ...patch } }),
  setShapeStyle: (patch) => set({ shapeStyle: { ...get().shapeStyle, ...patch } }),
  setConnectorStyle: (patch) => set({ connectorStyle: { ...get().connectorStyle, ...patch } }),
  setTextStyle: (patch) => set({ textStyle: { ...get().textStyle, ...patch } }),
  setStickyStyle: (patch) => set({ stickyStyle: { ...get().stickyStyle, ...patch } }),

  setColor: (color) => {
    const s = get();
    const patch: Partial<ToolStoreState> = {};
    if (isWritingTool(s.tool)) {
      patch.penStyle = { ...s.penStyle, color };
    } else if (s.tool === 'connector' || s.tool === 'line' || s.tool === 'arrow' || s.tool === 'doubleArrow') {
      patch.connectorStyle = { ...s.connectorStyle, color };
    } else if (s.tool === 'text') {
      patch.textStyle = { ...s.textStyle, color };
    } else if (s.tool === 'sticky') {
      patch.stickyStyle = { ...s.stickyStyle, fill: color };
    } else if (s.shapeFillEnabled) {
      patch.shapeStyle = { ...s.shapeStyle, fill: color };
    } else {
      patch.shapeStyle = { ...s.shapeStyle, stroke: color };
    }
    set(patch);
    get().pushRecentColor(color);
  },

  pushRecentColor: (color) => {
    const s = get();
    if (!color || !color.startsWith('#')) return;
    const next = [color.toUpperCase(), ...s.recentColors.filter((c) => c.toUpperCase() !== color.toUpperCase())].slice(0, 12);
    set({ recentColors: next });
  },

  applyPreset: (preset) => {
    const s = get();
    set({
      tool: preset.style.tool,
      lastWritingTool: preset.style.tool,
      penStyle: { ...preset.style },
      recentColors: [preset.style.color.toUpperCase(), ...s.recentColors.filter((c) => c.toUpperCase() !== preset.style.color.toUpperCase())].slice(0, 12),
    });
  },

  saveCustomPreset: (name) => {
    const s = get();
    const preset: PenPreset = {
      id: `custom-${Date.now().toString(36)}`,
      name: name.trim() || `My ${s.penStyle.tool}`,
      category: 'Custom',
      style: { ...s.penStyle },
    };
    set({ customPresets: [...s.customPresets, preset] });
  },

  deleteCustomPreset: (id) => set({ customPresets: get().customPresets.filter((p) => p.id !== id) }),

  addPalette: (name, colors) => {
    const clean = colors.map((c) => c.trim()).filter((c) => /^#[0-9a-fA-F]{6}$/.test(c));
    if (clean.length === 0) return;
    const s = get();
    set({ customPalettes: [...s.customPalettes.filter((p) => p.name !== name), { name: name.trim() || 'Custom palette', colors: clean, custom: true }] });
  },

  removePalette: (name) => set({ customPalettes: get().customPalettes.filter((p) => p.name !== name) }),

  setEraserSize: (size) => set({ eraserSize: Math.max(4, Math.min(120, size)) }),
  setLassoMode: (lassoMode) => set({ lassoMode }),
  setShapeFillEnabled: (shapeFillEnabled) => set({ shapeFillEnabled, shapeStyle: { ...get().shapeStyle, fill: shapeFillEnabled ? get().shapeStyle.fill ?? '#DBEAFE' : null } }),
  setShapeStrokeEnabled: (shapeStrokeEnabled) => set({ shapeStrokeEnabled, shapeStyle: { ...get().shapeStyle, stroke: shapeStrokeEnabled ? get().shapeStyle.stroke ?? '#2563EB' : null } }),
  setConnectorRouting: (connectorRouting) => set({ connectorRouting, connectorStyle: get().connectorStyle }),
  setConnectorArrows: (connectorArrowStart, connectorArrowEnd) => set({ connectorArrowStart, connectorArrowEnd }),
  setSpotlightRadius: (r) => set({ spotlightRadius: Math.max(40, Math.min(600, r)) }),
  setLaserColor: (laserColor) => set({ laserColor, penStyle: { ...get().penStyle, color: laserColor } }),
}));

export function allPalettes(state: ToolStoreState): Palette[] {
  return [...COLOR_PALETTES.map((p) => ({ ...p, custom: false })), ...state.customPalettes];
}

/** Resolve the drawing style for a tool, used by the engine when creating new objects. */
export function isHighlighterTool(tool: ToolId): boolean {
  return tool === 'highlighter';
}
