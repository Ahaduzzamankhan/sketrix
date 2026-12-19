import iconUrl from '../assets/icon.svg';

export function Logo({ size = 28, withWordmark = false }: { size?: number; withWordmark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <img src={iconUrl} alt="" width={size} height={size} className="rounded-[22%] shadow-panel" draggable={false} />
      {withWordmark && <span className="text-base font-semibold tracking-tight text-ink">Sketrix</span>}
    </span>
  );
}
