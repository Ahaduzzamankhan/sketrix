// Small shared controls used across panels and dialogs. Every control here
// is wired to a real store/service action by its parent.

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { useEffect, useState } from 'react';

interface IconBtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  active?: boolean;
  danger?: boolean;
  children: ReactNode;
}

export function IconBtn({ label, active, danger, children, className = '', ...rest }: IconBtnProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active ?? undefined}
      className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 ${
        active ? 'bg-accent-soft text-accent' : ''
      } ${danger ? 'hover:bg-danger-soft hover:text-danger' : ''} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function TextBtn({
  children,
  active,
  danger,
  className = '',
  ...rest
}: { active?: boolean; danger?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40 ${
        active ? 'bg-accent-soft text-accent' : 'text-ink'
      } ${danger ? 'text-danger hover:bg-danger-soft' : ''} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function PrimaryBtn({ children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-1 text-2xs font-semibold uppercase tracking-wide text-faint">{children}</h3>;
}

interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onStart?: () => void;
  onChange: (v: number) => void;
  onCommit?: () => void;
}

export function SliderField({ label, value, min, max, step = 1, format, onChange, onStart, onCommit }: SliderFieldProps) {
  return (
    <label className="mb-2 block">
      <span className="mb-1 flex items-center justify-between text-xs text-muted">
        <span>{label}</span>
        <span className="font-mono text-2xs text-faint">{format ? format(value) : value}</span>
      </span>
      <input
        type="range"
        className="w-full"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={() => onStart?.()}
        onFocus={() => onStart?.()}
        onPointerUp={() => onCommit?.()}
        onBlur={() => onCommit?.()}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

interface NumberFieldProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onCommit: (v: number) => void;
}

export function NumberField({ label, value, min, max, step = 1, onCommit }: NumberFieldProps) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (Number.isFinite(n)) onCommit(n);
    else setText(String(value));
  };
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      <input
        type="number"
        className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      />
    </label>
  );
}

interface ToggleRowProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function ToggleRow({ label, checked, onChange }: ToggleRowProps) {
  return (
    <label className="mb-2 flex cursor-pointer items-center justify-between gap-2 text-sm text-ink">
      <span>{label}</span>
      <input
        type="checkbox"
        className="h-4 w-4"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

interface ColorFieldProps {
  label: string;
  value: string;
  allowNone?: boolean;
  onChange: (color: string | null) => void;
}

export function ColorField({ label, value, allowNone, onChange }: ColorFieldProps) {
  const [hex, setHex] = useState(value);
  useEffect(() => setHex(value), [value]);
  const commitHex = () => {
    let v = hex.trim();
    if (!v.startsWith('#')) v = `#${v}`;
    if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase());
    else setHex(value);
  };
  const isNone = value === '' || value === 'none';
  return (
    <div className="mb-2">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="color"
          className="h-8 w-10 shrink-0"
          aria-label={`${label} picker`}
          value={isNone ? '#FFFFFF' : value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
        />
        <input
          type="text"
          className="h-8 w-full min-w-0 rounded-md border border-line bg-surface px-2 font-mono text-xs text-ink"
          aria-label={`${label} hex value`}
          value={isNone ? '' : hex}
          placeholder={allowNone ? 'None' : '#111827'}
          onChange={(e) => setHex(e.target.value)}
          onBlur={commitHex}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
        {allowNone && !isNone && (
          <button type="button" className="shrink-0 text-xs text-accent hover:underline" onClick={() => onChange(null)}>
            Clear
          </button>
        )}
      </div>
    </div>
  );
}

export function Swatch({ color, label, active, onClick }: { color: string; label: string; active?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`h-6 w-6 rounded-md border transition-transform hover:scale-110 ${active ? 'border-accent ring-2 ring-accent ring-offset-1 ring-offset-surface' : 'border-line'}`}
      style={{ background: color }}
    />
  );
}
