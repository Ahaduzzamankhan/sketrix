import type {
  ConnectorStyle,
  ShapeKind,
  ShapeStyle,
  StickyStyle,
  StrokeStyle,
  TextAlign,
  TextStyle,
  ToolGroup,
  ToolId,
} from '../types';

export interface ToolDef {
  id: ToolId;
  label: string;
  group: ToolGroup;
  hint: string;
  shortcut?: string;
}

export const TOOL_DEFS: Record<ToolId, ToolDef> = {
  ballpoint: { id: 'ballpoint', label: 'Ballpoint pen', group: 'writing', hint: 'Even ink line with light pressure response' },
  fountain: { id: 'fountain', label: 'Fountain pen', group: 'writing', hint: 'Pressure-sensitive line with tapered ends' },
  pencil: { id: 'pencil', label: 'Pencil', group: 'writing', hint: 'Soft graphite texture' },
  brush: { id: 'brush', label: 'Brush pen', group: 'writing', hint: 'Expressive pressure-width brush stroke' },
  calligraphy: { id: 'calligraphy', label: 'Calligraphy pen', group: 'writing', hint: 'Angled nib with broad and thin strokes' },
  marker: { id: 'marker', label: 'Marker', group: 'writing', hint: 'Smooth, bold, semi-opaque marker' },
  highlighter: { id: 'highlighter', label: 'Highlighter', group: 'writing', hint: 'Transparent multiply highlighter' },
  technical: { id: 'technical', label: 'Technical pen', group: 'writing', hint: 'Crisp fixed-width drafting line' },
  textured: { id: 'textured', label: 'Textured pen', group: 'writing', hint: 'Charcoal-style textured stroke' },
  laser: { id: 'laser', label: 'Laser pointer', group: 'writing', hint: 'Temporary glowing pointer trail (not saved)' },

  line: { id: 'line', label: 'Line', group: 'shape', hint: 'Straight line' },
  arrow: { id: 'arrow', label: 'Arrow', group: 'shape', hint: 'Straight arrow' },
  doubleArrow: { id: 'doubleArrow', label: 'Double arrow', group: 'shape', hint: 'Arrow with two heads' },
  rectangle: { id: 'rectangle', label: 'Rectangle', group: 'shape', hint: 'Rectangle (hold Shift for a square)' },
  roundRect: { id: 'roundRect', label: 'Rounded rectangle', group: 'shape', hint: 'Rounded rectangle' },
  circle: { id: 'circle', label: 'Circle', group: 'shape', hint: 'Circle (hold Shift to keep it round)' },
  ellipse: { id: 'ellipse', label: 'Ellipse', group: 'shape', hint: 'Ellipse' },
  triangle: { id: 'triangle', label: 'Triangle', group: 'shape', hint: 'Triangle' },
  polygon: { id: 'polygon', label: 'Polygon', group: 'shape', hint: 'Regular polygon' },
  star: { id: 'star', label: 'Star', group: 'shape', hint: 'Five-pointed star' },
  freeform: { id: 'freeform', label: 'Freeform shape', group: 'shape', hint: 'Click to add corners, double-click or Enter to close' },
  connector: { id: 'connector', label: 'Connector', group: 'shape', hint: 'Attach shapes with a smart connector' },

  'pixel-eraser': { id: 'pixel-eraser', label: 'Pixel eraser', group: 'editing', hint: 'Erase parts of strokes where you drag' },
  'stroke-eraser': { id: 'stroke-eraser', label: 'Stroke eraser', group: 'editing', hint: 'Erase whole strokes' },
  'object-eraser': { id: 'object-eraser', label: 'Object eraser', group: 'editing', hint: 'Delete any object you touch' },
  lasso: { id: 'lasso', label: 'Lasso select', group: 'editing', hint: 'Draw around objects to select them' },
  select: { id: 'select', label: 'Select', group: 'editing', hint: 'Select, move, resize and rotate objects', shortcut: 'V' },
  hand: { id: 'hand', label: 'Hand (pan)', group: 'editing', hint: 'Pan the canvas (or hold Space)', shortcut: 'H' },
  'shape-recognition': { id: 'shape-recognition', label: 'Shape recognition', group: 'editing', hint: 'Draw roughly; Sketrix converts it into a clean shape' },
  spotlight: { id: 'spotlight', label: 'Spotlight', group: 'editing', hint: 'Dim the canvas and highlight the cursor area' },

  text: { id: 'text', label: 'Text', group: 'insert', hint: 'Click to add a text box', shortcut: 'T' },
  sticky: { id: 'sticky', label: 'Sticky note', group: 'insert', hint: 'Click to add a sticky note', shortcut: 'N' },
  image: { id: 'image', label: 'Image', group: 'insert', hint: 'Insert PNG, JPEG, WebP, GIF or SVG' },
};

export const ALL_TOOL_IDS = Object.keys(TOOL_DEFS) as ToolId[];
export const WRITING_TOOL_IDS: ToolId[] = ['ballpoint', 'fountain', 'pencil', 'brush', 'calligraphy', 'marker', 'highlighter', 'technical', 'textured', 'laser'];
export const SHAPE_TOOL_IDS: ToolId[] = ['line', 'arrow', 'doubleArrow', 'rectangle', 'roundRect', 'circle', 'ellipse', 'triangle', 'polygon', 'star', 'freeform', 'connector'];
export const EDITING_TOOL_IDS: ToolId[] = ['select', 'lasso', 'hand', 'pixel-eraser', 'stroke-eraser', 'object-eraser', 'shape-recognition', 'spotlight'];

export function isWritingTool(tool: ToolId): boolean {
  return WRITING_TOOL_IDS.includes(tool);
}

export function isLineTool(tool: ToolId): boolean {
  return tool === 'line' || tool === 'arrow' || tool === 'doubleArrow' || tool === 'connector';
}

export function shapeFromTool(tool: ToolId): ShapeKind | null {
  switch (tool) {
    case 'rectangle':
      return 'rectangle';
    case 'roundRect':
      return 'roundRect';
    case 'circle':
      return 'circle';
    case 'ellipse':
      return 'ellipse';
    case 'triangle':
      return 'triangle';
    case 'polygon':
      return 'hexagon';
    case 'star':
      return 'star';
    case 'freeform':
      return 'freeform';
    default:
      return null;
  }
}

export function isShapeTool(tool: ToolId): boolean {
  return shapeFromTool(tool) !== null;
}

export function isEraserTool(tool: ToolId): boolean {
  return tool === 'pixel-eraser' || tool === 'stroke-eraser' || tool === 'object-eraser';
}

// ---------------------------------------------------------------------------- pen defaults and presets

export function defaultPenStyle(tool: ToolId): StrokeStyle {
  const base: StrokeStyle = {
    tool,
    color: '#1F2937',
    width: 3,
    opacity: 1,
    smoothing: 0.55,
    stabilization: 0.25,
    pressureSize: true,
    pressureOpacity: false,
    taper: false,
    texture: 0,
    seed: 1,
    nibAngle: 38,
  };
  switch (tool) {
    case 'ballpoint':
      return { ...base, width: 2.5, smoothing: 0.45, stabilization: 0.2, pressureSize: true };
    case 'fountain':
      return { ...base, width: 4, smoothing: 0.6, stabilization: 0.3, taper: true, pressureSize: true };
    case 'pencil':
      return { ...base, color: '#374151', width: 3, smoothing: 0.4, stabilization: 0.15, texture: 0.6, opacity: 0.9 };
    case 'brush':
      return { ...base, width: 9, smoothing: 0.65, stabilization: 0.3, taper: true, pressureSize: true };
    case 'calligraphy':
      return { ...base, width: 7, smoothing: 0.5, stabilization: 0.35, nibAngle: 38, pressureSize: false };
    case 'marker':
      return { ...base, width: 8, smoothing: 0.55, stabilization: 0.25, opacity: 0.9, pressureSize: false };
    case 'highlighter':
      return { ...base, color: '#FDE047', width: 22, smoothing: 0.5, stabilization: 0.3, opacity: 0.42, pressureSize: false, pressureOpacity: false };
    case 'technical':
      return { ...base, color: '#111827', width: 2, smoothing: 0.25, stabilization: 0.1, pressureSize: false };
    case 'textured':
      return { ...base, color: '#1F2937', width: 5, smoothing: 0.45, stabilization: 0.2, texture: 0.9, opacity: 0.92, pressureSize: true };
    case 'laser':
      return { ...base, color: '#EF4444', width: 10, smoothing: 0.6, stabilization: 0.1, opacity: 1, pressureSize: false };
    default:
      return base;
  }
}

export const DEFAULT_SHAPE_STYLE: ShapeStyle = {
  fill: '#DBEAFE',
  fillOpacity: 1,
  stroke: '#2563EB',
  strokeWidth: 2,
  opacity: 1,
  dash: 'solid',
  shadow: false,
};

export const DEFAULT_CONNECTOR_STYLE: ConnectorStyle = {
  color: '#334155',
  width: 2.5,
  opacity: 1,
  dash: 'solid',
};

export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: 'Inter',
  fontSize: 20,
  color: '#111827',
  bold: false,
  italic: false,
  underline: false,
  align: 'left',
  lineHeight: 1.35,
  letterSpacing: 0,
  backgroundColor: null,
  padding: 4,
};

export const DEFAULT_STICKY_STYLE: StickyStyle = {
  fill: '#FEF3C7',
  textColor: '#1F2937',
  fontSize: 17,
  fontFamily: 'Inter',
};

export const FONT_FAMILIES = ['Inter', 'Arial', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana', 'Trebuchet MS', 'Comic Sans MS'];

export interface PenPreset {
  id: string;
  name: string;
  category: 'Ink' | 'Art' | 'Writing' | 'Highlight' | 'Drafting' | 'Custom';
  style: StrokeStyle;
}

function preset(id: string, name: string, category: PenPreset['category'], tool: ToolId, patch: Partial<StrokeStyle>): PenPreset {
  return { id, name, category, style: { ...defaultPenStyle(tool), ...patch, tool } };
}

/** 24 built-in pen presets across all writing tools. */
export const PEN_PRESETS: PenPreset[] = [
  preset('ballpoint-black', 'Ballpoint Black', 'Ink', 'ballpoint', { color: '#111827', width: 2.5 }),
  preset('ballpoint-blue', 'Ballpoint Blue', 'Ink', 'ballpoint', { color: '#1D4ED8', width: 2.5 }),
  preset('ballpoint-red', 'Correction Red', 'Ink', 'ballpoint', { color: '#DC2626', width: 2.5 }),
  preset('ballpoint-green', 'Ballpoint Green', 'Ink', 'ballpoint', { color: '#15803D', width: 2.5 }),
  preset('fountain-midnight', 'Midnight Fountain', 'Writing', 'fountain', { color: '#1E3A8A', width: 4.5 }),
  preset('fountain-sepia', 'Sepia Fountain', 'Writing', 'fountain', { color: '#78350F', width: 4 }),
  preset('fountain-signature', 'Signature Black', 'Writing', 'fountain', { color: '#0A0A0A', width: 3, taper: true, smoothing: 0.7, stabilization: 0.45 }),
  preset('pencil-hb', 'Pencil HB', 'Art', 'pencil', { color: '#4B5563', width: 2.5, texture: 0.55, opacity: 0.9 }),
  preset('pencil-2b', 'Pencil 2B Soft', 'Art', 'pencil', { color: '#1F2937', width: 4, texture: 0.75, opacity: 0.95 }),
  preset('pencil-sketch', 'Sketch Graphite', 'Art', 'pencil', { color: '#6B7280', width: 2, texture: 0.4, opacity: 0.8 }),
  preset('brush-bold', 'Bold Brush', 'Art', 'brush', { color: '#111827', width: 12 }),
  preset('brush-ink', 'Sumi Brush', 'Art', 'brush', { color: '#0F172A', width: 9, smoothing: 0.72 }),
  preset('brush-marker-orange', 'Poster Orange', 'Art', 'brush', { color: '#EA580C', width: 10 }),
  preset('calligraphy-classic', 'Classic Calligraphy', 'Writing', 'calligraphy', { color: '#111827', width: 8, nibAngle: 38 }),
  preset('calligraphy-gold', 'Gold Calligraphy', 'Writing', 'calligraphy', { color: '#B45309', width: 9, nibAngle: 42 }),
  preset('marker-red', 'Marker Red', 'Ink', 'marker', { color: '#DC2626', width: 9, opacity: 0.9 }),
  preset('marker-blue', 'Marker Blue', 'Ink', 'marker', { color: '#2563EB', width: 9, opacity: 0.9 }),
  preset('marker-teal', 'Marker Teal', 'Ink', 'marker', { color: '#0F766E', width: 8, opacity: 0.9 }),
  preset('highlighter-yellow', 'Highlighter Yellow', 'Highlight', 'highlighter', { color: '#FDE047', width: 22, opacity: 0.42 }),
  preset('highlighter-green', 'Highlighter Green', 'Highlight', 'highlighter', { color: '#86EFAC', width: 22, opacity: 0.45 }),
  preset('highlighter-pink', 'Highlighter Pink', 'Highlight', 'highlighter', { color: '#F9A8D4', width: 20, opacity: 0.45 }),
  preset('highlighter-sky', 'Highlighter Sky', 'Highlight', 'highlighter', { color: '#7DD3FC', width: 22, opacity: 0.42 }),
  preset('technical-blueprint', 'Blueprint Pen', 'Drafting', 'technical', { color: '#1D4ED8', width: 1.5 }),
  preset('technical-black', 'Technical 0.5', 'Drafting', 'technical', { color: '#111827', width: 2 }),
  preset('textured-charcoal', 'Charcoal', 'Art', 'textured', { color: '#1F2937', width: 6, texture: 0.95 }),
  preset('textured-chalk', 'Chalk White', 'Art', 'textured', { color: '#F8FAFC', width: 6, texture: 0.9, opacity: 0.95 }),
];

export const COLOR_PALETTES: { name: string; colors: string[] }[] = [
  { name: 'Ink', colors: ['#111827', '#374151', '#6B7280', '#FFFFFF', '#DC2626', '#EA580C', '#D97706', '#16A34A', '#0D9488', '#2563EB', '#7C3AED', '#DB2777'] },
  { name: 'Pastel', colors: ['#FECACA', '#FED7AA', '#FEF08A', '#BBF7D0', '#A5F3FC', '#BFDBFE', '#DDD6FE', '#FBCFE8'] },
  { name: 'Highlighter', colors: ['#FDE047', '#86EFAC', '#7DD3FC', '#F9A8D4', '#FCA5A5', '#FDBA74', '#C4B5FD', '#A7F3D0'] },
  { name: 'Drafting', colors: ['#0F172A', '#1E3A8A', '#0369A1', '#047857', '#4D7C0F', '#B45309', '#9F1239', '#6B21A8'] },
  { name: 'Earth', colors: ['#78350F', '#92400E', '#B45309', '#A16207', '#4D7C0F', '#3F6212', '#365314', '#1F2937'] },
];

export const DASH_OPTIONS: { value: 'solid' | 'dashed' | 'dotted'; label: string }[] = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];

export const TEXT_ALIGN_OPTIONS: { value: TextAlign; label: string }[] = [
  { value: 'left', label: 'Align left' },
  { value: 'center', label: 'Align center' },
  { value: 'right', label: 'Align right' },
  { value: 'justify', label: 'Justify' },
];

export const STICKY_COLORS = ['#FEF3C7', '#FDE68A', '#BBF7D0', '#BAE6FD', '#DDD6FE', '#FBCFE8', '#FED7AA', '#F1F5F9'];
