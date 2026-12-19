// Core data model for Sketrix documents, tools, imports and exports.

export type WorkspaceType = 'whiteboard' | 'notebook' | 'presentation' | 'pdf';
export type BackgroundPattern = 'none' | 'grid' | 'dots' | 'lines';

export interface BackgroundSettings {
  color: string;
  pattern: BackgroundPattern;
  gridSize: number;
  gridColor: string;
}

export type ShapeKind =
  | 'rectangle'
  | 'roundRect'
  | 'circle'
  | 'ellipse'
  | 'triangle'
  | 'diamond'
  | 'pentagon'
  | 'hexagon'
  | 'star'
  | 'parallelogram'
  | 'trapezoid'
  | 'arrowRight'
  | 'arrowLeft'
  | 'arrowUp'
  | 'arrowDown'
  | 'doubleArrow'
  | 'cloud'
  | 'heart'
  | 'document'
  | 'terminator'
  | 'process'
  | 'decision'
  | 'cylinder'
  | 'freeform';

export type ToolId =
  // Writing tools
  | 'ballpoint'
  | 'fountain'
  | 'pencil'
  | 'brush'
  | 'calligraphy'
  | 'marker'
  | 'highlighter'
  | 'technical'
  | 'textured'
  | 'laser'
  // Shape tools
  | 'line'
  | 'arrow'
  | 'doubleArrow'
  | 'rectangle'
  | 'roundRect'
  | 'circle'
  | 'ellipse'
  | 'triangle'
  | 'polygon'
  | 'star'
  | 'freeform'
  | 'connector'
  // Editing tools
  | 'pixel-eraser'
  | 'stroke-eraser'
  | 'object-eraser'
  | 'lasso'
  | 'select'
  | 'hand'
  | 'shape-recognition'
  | 'spotlight'
  // Insert tools
  | 'text'
  | 'sticky'
  | 'image';

export type ToolGroup = 'writing' | 'shape' | 'editing' | 'insert';
export type DashStyle = 'solid' | 'dashed' | 'dotted';
export type TextAlign = 'left' | 'center' | 'right' | 'justify';
export type ListType = 'none' | 'bullet' | 'numbered';

export interface StrokePoint {
  x: number;
  y: number;
  p?: number;
  t?: number;
  tx?: number;
  ty?: number;
}

export interface StrokeStyle {
  tool: ToolId;
  color: string;
  width: number;
  opacity: number;
  smoothing: number;
  stabilization: number;
  pressureSize: boolean;
  pressureOpacity: boolean;
  taper: boolean;
  texture: number;
  seed: number;
  nibAngle?: number;
}

export interface ShapeStyle {
  fill: string | null;
  fillOpacity: number;
  stroke: string | null;
  strokeWidth: number;
  opacity: number;
  dash: DashStyle;
  shadow: boolean;
}

export interface ConnectorStyle {
  color: string;
  width: number;
  opacity: number;
  dash: DashStyle;
}

export interface BaseObject {
  id: string;
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  locked: boolean;
  groupId?: string | null;
}

export interface StrokeObject extends BaseObject {
  type: 'stroke';
  points: StrokePoint[];
  style: StrokeStyle;
}

export interface ShapeObject extends BaseObject {
  type: 'shape';
  shape: ShapeKind;
  style: ShapeStyle;
  text?: string;
  points?: { x: number; y: number }[];
}

export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  size?: number;
  family?: string;
  link?: string;
}

export interface TextParagraph {
  runs: TextRun[];
  align: TextAlign;
  list: ListType;
  lineHeight: number;
}

export interface TextContent {
  paragraphs: TextParagraph[];
}

export interface TextStyle {
  fontFamily: string;
  fontSize: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: TextAlign;
  lineHeight: number;
  letterSpacing: number;
  backgroundColor: string | null;
  padding: number;
}

export interface TextObject extends BaseObject {
  type: 'text';
  content: TextContent;
  style: TextStyle;
}

export interface StickyStyle {
  fill: string;
  textColor: string;
  fontSize: number;
  fontFamily: string;
}

export interface StickyObject extends BaseObject {
  type: 'sticky';
  text: string;
  style: StickyStyle;
}

export interface ImageCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ImageMask = 'none' | 'circle' | 'rounded';

export interface ImageObject extends BaseObject {
  type: 'image';
  assetId: string;
  naturalWidth: number;
  naturalHeight: number;
  crop?: ImageCrop | null;
  mask?: ImageMask;
}

export type AnchorName = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw' | 'center';

export interface ConnectorEnd {
  x: number;
  y: number;
  objectId?: string | null;
  anchor?: AnchorName | string | null;
}

export type ConnectorRouting = 'straight' | 'curved' | 'elbow';

export interface ConnectorObject extends BaseObject {
  type: 'connector';
  start: ConnectorEnd;
  end: ConnectorEnd;
  routing: ConnectorRouting;
  arrowStart: boolean;
  arrowEnd: boolean;
  style: ConnectorStyle;
}

export interface TableStyle {
  borderColor: string;
  headerFill: string;
  cellFill: string;
  textColor: string;
  fontSize: number;
  fontFamily: string;
}

export interface TableObject extends BaseObject {
  type: 'table';
  rows: string[][];
  colWidths?: number[] | null;
  rowHeights?: number[] | null;
  style: TableStyle;
}

export type SketrixObject =
  | StrokeObject
  | ShapeObject
  | TextObject
  | StickyObject
  | ImageObject
  | ConnectorObject
  | TableObject;

export interface Asset {
  id: string;
  name: string;
  mime: string;
  dataUrl: string;
}

export interface PdfPageRef {
  assetId: string;
  pageNumber: number;
  pageCount: number;
  width: number;
  height: number;
}

export interface SketrixPage {
  id: string;
  title: string;
  background: BackgroundSettings;
  objects: SketrixObject[];
  notes: string;
  pdf?: PdfPageRef | null;
}

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
}

export interface DocumentSettings {
  gridSnap: boolean;
  objectSnap: boolean;
  defaultFont: string;
  autosaveSeconds: number;
}

export interface DocumentMeta {
  createdAt: number;
  updatedAt: number;
  appVersion: string;
  createdWith: string;
}

export interface SketrixDocument {
  format: 'sketrix';
  version: 2;
  id: string;
  title: string;
  workspace: WorkspaceType;
  width: number;
  height: number;
  infinite: boolean;
  pages: SketrixPage[];
  layers: Layer[];
  assets: Record<string, Asset>;
  settings: DocumentSettings;
  meta: DocumentMeta;
}

// ---------------------------------------------------------------------------- import / export

export interface ImportWarning {
  slide?: number | null;
  code: string;
  message: string;
}

export interface ImportedRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color?: string | null;
  size?: number | null;
  family?: string | null;
  link?: string | null;
}

export interface ImportedParagraph {
  runs: ImportedRun[];
  align: string;
  list: string;
  lineHeight: number;
}

export interface ImportedImage {
  dataUrl: string;
  mime: string;
  name: string;
  width: number;
  height: number;
}

export interface ImportedCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImportedObject {
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  geometry?: string | null;
  fill?: string | null;
  fillOpacity: number;
  stroke?: string | null;
  strokeWidth: number;
  strokeOpacity: number;
  dash?: string | null;
  text?: string | null;
  paragraphs?: ImportedParagraph[] | null;
  fontFamily?: string | null;
  fontSize?: number | null;
  color?: string | null;
  align?: string | null;
  verticalAnchor?: string | null;
  insets?: [number, number, number, number] | null;
  image?: ImportedImage | null;
  crop?: ImportedCrop | null;
  points?: { x: number; y: number }[] | null;
  arrowStart: boolean;
  arrowEnd: boolean;
  routing?: string | null;
  rows?: string[][] | null;
  colWidths?: number[] | null;
  rowHeights?: number[] | null;
  name?: string | null;
}

export interface ImportedSlide {
  objects: ImportedObject[];
  background?: string | null;
  notes?: string | null;
}

export interface ImportedPresentation {
  title: string;
  width: number;
  height: number;
  slides: ImportedSlide[];
}

export interface ImportedText {
  pages: string[];
}

export interface ImportResult {
  kind: string;
  title: string;
  warnings: ImportWarning[];
  presentation?: ImportedPresentation | null;
  text?: ImportedText | null;
  image?: ImportedImage | null;
  svg?: string | null;
  documentJson?: string | null;
}

export interface ExportAssetPayload {
  name?: string;
  mime: string;
  dataUrl: string;
}

export interface ExportBackgroundImage {
  mime: string;
  dataUrl: string;
}

export interface ExportPagePayload {
  id: string;
  title: string;
  width: number;
  height: number;
  background: BackgroundSettings;
  objects: SketrixObject[];
  notes?: string | null;
  pdfBackground?: ExportBackgroundImage | null;
}

export interface ExportOptionsPayload {
  includeBackground: boolean;
  includeNotes: boolean;
  includeGrid: boolean;
  scale?: number;
  quality?: number;
}

export interface ExportRequestPayload {
  format: string;
  path: string;
  title: string;
  pages: ExportPagePayload[];
  assets: Record<string, ExportAssetPayload>;
  options: ExportOptionsPayload;
  documentJson?: string | null;
}

export interface ExportResult {
  path: string;
  bytes: number;
  format: string;
  warnings: string[];
  base64?: string;
}

export type ExportFormat = 'pdf' | 'pptx' | 'png' | 'jpeg' | 'webp' | 'svg' | 'html' | 'markdown' | 'json';

export type ExportScope = 'page' | 'selection' | 'pages' | 'all';

// ---------------------------------------------------------------------------- backend payloads

export interface DocumentSummary {
  id: string;
  title: string;
  workspace: WorkspaceType;
  path: string;
  createdAt: number;
  updatedAt: number;
  openedAt?: number | null;
  favorite: boolean;
  pageCount: number;
  fileSize: number;
  preview: string;
}

export interface SavedDocument {
  id: string;
  path: string;
  title: string;
  updatedAt: number;
  size: number;
  backupsKept: number;
}

export interface OpenDocumentResult {
  doc: SketrixDocument;
  path?: string | null;
  warning?: string | null;
  recoveredFrom?: string | null;
}

export interface RecoveryEntry {
  documentId: string;
  title: string;
  workspace: WorkspaceType;
  savedAt: number;
}

export interface BackupEntry {
  id: string;
  documentId: string;
  createdAt: number;
  path: string;
  reason: string;
  size: number;
}

export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
