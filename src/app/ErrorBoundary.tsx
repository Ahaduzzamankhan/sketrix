import { Component, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface BoundaryState {
  error: Error | null;
}

/** Catches render errors so a single broken dialog/panel cannot blank the whole app. */
export class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  override state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error): void {
    console.error('Sketrix UI error:', error);
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="flex h-full items-center justify-center bg-app p-6 text-ink" role="alert">
          <div className="w-full max-w-md rounded-xl border border-line bg-elevated p-6 text-center shadow-dialog">
            <AlertTriangle size={28} className="mx-auto mb-3 text-warn" />
            <h1 className="mb-1.5 text-base font-semibold">Something went wrong in the interface</h1>
            <p className="mb-4 break-words text-sm text-muted">{this.state.error.message}</p>
            <p className="mb-5 text-xs text-faint">Your saved documents are unaffected. Reloading the app is safe.</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-ink hover:bg-accent-hover"
            >
              <RefreshCw size={15} /> Reload Sketrix
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
