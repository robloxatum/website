import { Users } from "lucide-react";
import { ProgressBar } from "@/components/ui/Primitives";

/** "78 / 132 checked in" with a bar when a capacity is set; otherwise just the count. */
export function CapacityMeter({ count, capacity, className = "" }: { count: number; capacity: number | null; className?: string }) {
  if (!capacity) {
    return (
      <p className={`inline-flex items-center gap-1.5 text-sm text-fg-2 ${className}`}>
        <Users aria-hidden="true" className="size-4 text-fg-3" />
        <span className="font-semibold text-fg tabular-nums">{count}</span> checked in
      </p>
    );
  }
  const pct = Math.round((count / capacity) * 100);
  return (
    <div className={`space-y-1.5 ${className}`}>
      <div className="flex items-center justify-between gap-3 text-sm text-fg-2">
        <span className="inline-flex items-center gap-1.5">
          <Users aria-hidden="true" className="size-4 text-fg-3" />
          <span className="font-semibold text-fg tabular-nums">{count}</span> / {capacity} checked in
        </span>
        <span className="font-semibold text-fg tabular-nums">{pct}%</span>
      </div>
      <ProgressBar value={Math.min(count, capacity)} max={capacity} label={`${count} of ${capacity} checked in`} />
    </div>
  );
}
