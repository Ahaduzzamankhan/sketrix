// Left drawing toolbar: tools organized into expandable groups
// (Selection / Writing / Shapes / Editing / Insert). The group button
// activates its remembered tool; the chevron opens a popover listing every
// tool in the group with label and hint. Selecting a tool updates the tool
// store and the canvas engine reacts — no React updates per pointer move.

import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, Brush, ChevronRight, Circle, CircleDashed, DraftingCompass, Eraser, Feather, Flashlight,
  Hand, Hexagon, Highlighter, ImagePlus, Lasso, Minus, MousePointer2, MoveHorizontal, Paintbrush, Pen,
  PenLine, PenTool, Pencil, RectangleHorizontal, Scan, Sparkles, Square, Spline, Star, StickyNote,
  Triangle, Trash2, Type, Waypoints, Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useToolStore } from '../stores/toolStore';
import {
  EDITING_TOOL_IDS, SHAPE_TOOL_IDS, TOOL_DEFS, WRITING_TOOL_IDS,
} from '../drawing-tools/presets';
import type { ToolId } from '../types';

const TOOL_ICONS: Record<ToolId, LucideIcon> = {
  ballpoint: PenLine,
  fountain: PenTool,
  pencil: Pencil,
  brush: Brush,
  calligraphy: Feather,
  marker: Paintbrush,
  highlighter: Highlighter,
  technical: DraftingCompass,
  textured: Pen,
  laser: Zap,
  line: Minus,
  arrow: ArrowRight,
  doubleArrow: MoveHorizontal,
  rectangle: Square,
  roundRect: RectangleHorizontal,
  circle: Circle,
  ellipse: CircleDashed,
  triangle: Triangle,
  polygon: Hexagon,
  star: Star,
  freeform: Spline,
  connector: Waypoints,
  'pixel-eraser': Eraser,
  'stroke-eraser': Eraser,
  'object-eraser': Trash2,
  lasso: Lasso,
  select: MousePointer2,
  hand: Hand,
  'shape-recognition': Scan,
  spotlight: Flashlight,
  text: Type,
  sticky: StickyNote,
  image: ImagePlus,
};

interface ToolGroupDef {
  id: string;
  label: string;
  tools: ToolId[];
  fallback: ToolId;
}

const GROUPS: ToolGroupDef[] = [
  { id: 'selection', label: 'Selection & pan', tools: ['select', 'lasso', 'hand'], fallback: 'select' },
  { id: 'writing', label: 'Writing', tools: WRITING_TOOL_IDS, fallback: 'ballpoint' },
  { id: 'shapes', label: 'Shapes & lines', tools: SHAPE_TOOL_IDS, fallback: 'rectangle' },
  { id: 'editing', label: 'Editing', tools: EDITING_TOOL_IDS.filter((id) => id !== 'select' && id !== 'hand' && id !== 'lasso'), fallback: 'pixel-eraser' },
  { id: 'insert', label: 'Insert', tools: ['text', 'sticky', 'image'], fallback: 'text' },
];

interface PopoverState {
  groupId: string;
  top: number;
  left: number;
}

export function Toolbar() {
  const tool = useToolStore((s) => s.tool);
  const setTool = useToolStore((s) => s.setTool);
  const lastWritingTool = useToolStore((s) => s.lastWritingTool);
  const lastEraserTool = useToolStore((s) => s.lastEraserTool);
  const [remembered, setRemembered] = useState<Record<string, ToolId>>({});
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const railRef = useRef<HTMLElement>(null);

  // Remember the last tool used in each group.
  useEffect(() => {
    const group = GROUPS.find((g) => g.tools.includes(tool));
    if (group) {
      setRemembered((prev) => (prev[group.id] === tool ? prev : { ...prev, [group.id]: tool }));
    }
  }, [tool]);

  // Close popover on Escape / outside click.
  useEffect(() => {
    if (!popover) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPopover(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [popover]);

  const primaryFor = (group: ToolGroupDef): ToolId => {
    if (group.tools.includes(tool)) return tool;
    if (group.id === 'writing') return lastWritingTool;
    if (group.id === 'editing') return lastEraserTool;
    return remembered[group.id] ?? group.fallback;
  };

  const openPopover = (group: ToolGroupDef, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setPopover((prev) => (prev?.groupId === group.id ? null : {
      groupId: group.id,
      left: Math.min(rect.right + 10, window.innerWidth - 266),
      top: Math.max(8, Math.min(rect.top, window.innerHeight - 430)),
    }));
  };

  const activeGroup = GROUPS.find((g) => g.tools.includes(tool));
  const popoverGroup = popover ? GROUPS.find((g) => g.id === popover.groupId) : null;

  return (
    <nav ref={railRef} aria-label="Drawing tools" className="relative flex w-[52px] shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-line bg-panel py-2 sk-scroll">
      {GROUPS.map((group, gi) => {
        const primary = primaryFor(group);
        const Icon = TOOL_ICONS[primary] ?? Sparkles;
        const isActiveGroup = activeGroup?.id === group.id;
        const def = TOOL_DEFS[primary];
        return (
          <div key={group.id} className="flex flex-col items-center">
            {gi > 0 && <div className="mb-1.5 h-px w-8 bg-line" aria-hidden="true" />}
            <div className="relative flex items-center">
              <button
                type="button"
                aria-label={`${group.label}: ${def.label}`}
                aria-pressed={isActiveGroup}
                title={`${group.label} — ${def.label}${def.shortcut ? ` (${def.shortcut})` : ''}`}
                onClick={() => setTool(primary)}
                className={`flex h-9 w-9 items-center justify-center rounded-md transition-colors ${
                  isActiveGroup ? 'bg-accent text-accent-ink shadow-panel' : 'text-muted hover:bg-hover hover:text-ink'
                }`}
              >
                <Icon size={18} strokeWidth={isActiveGroup ? 2.2 : 1.8} />
              </button>
              <button
                type="button"
                aria-label={`More ${group.label} tools`}
                aria-expanded={popover?.groupId === group.id}
                title={`More ${group.label} tools`}
                onClick={(e) => openPopover(group, e.currentTarget)}
                className={`absolute -right-1 bottom-0 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-line bg-surface text-faint hover:text-ink ${
                  popover?.groupId === group.id ? 'text-accent' : ''
                }`}
              >
                <ChevronRight size={10} strokeWidth={2.6} />
              </button>
            </div>
          </div>
        );
      })}

      {popover && popoverGroup && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setPopover(null)} aria-hidden="true" />
          <div
            role="menu"
            aria-label={`${popoverGroup.label} tools`}
            className="sk-anim-pop fixed z-50 w-[248px] rounded-lg border border-line bg-elevated p-1.5 shadow-dialog"
            style={{ top: popover.top, left: popover.left }}
          >
            <p className="px-2 pb-1 pt-1 text-2xs font-semibold uppercase tracking-wide text-faint">{popoverGroup.label}</p>
            <div className="sk-scroll max-h-[380px] overflow-y-auto">
              {popoverGroup.tools.map((id) => {
                const def = TOOL_DEFS[id];
                const ItemIcon = TOOL_ICONS[id] ?? Sparkles;
                const active = tool === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => { setTool(id); setPopover(null); }}
                    className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors ${
                      active ? 'bg-accent-soft text-accent' : 'text-ink hover:bg-hover'
                    }`}
                  >
                    <ItemIcon size={17} className="shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{def.label}</span>
                      <span className="block truncate text-2xs text-faint">{def.hint}</span>
                    </span>
                    {def.shortcut && <kbd className="rounded border border-line bg-surface px-1 font-mono text-2xs text-muted">{def.shortcut}</kbd>}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </nav>
  );
}
