// Autosave: writes a recovery snapshot at the document's configured interval
// while the document is dirty. Disabled when autosaveSeconds is 0.

import { useEffect, useRef } from 'react';
import { useDocumentStore } from '../stores/documentStore';
import { autosaveCurrent } from '../services/documentActions';

export function useAutosave(): void {
  const docId = useDocumentStore((s) => s.doc?.id ?? null);
  const seconds = useDocumentStore((s) => s.doc?.settings.autosaveSeconds ?? 30);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!docId || !seconds || seconds <= 0) return;
    timer.current = window.setInterval(() => {
      void autosaveCurrent();
    }, seconds * 1000);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
      timer.current = null;
    };
  }, [docId, seconds]);
}
