// Global access to the active editor engine so commands, toolbar and shortcuts can
// drive zoom/fit without prop drilling.

import type { CanvasEngine } from './engine';

let active: CanvasEngine | null = null;

export function registerEngine(engine: CanvasEngine): void {
  active = engine;
}

export function unregisterEngine(engine: CanvasEngine): void {
  if (active === engine) active = null;
}

export function getEngine(): CanvasEngine | null {
  return active;
}
