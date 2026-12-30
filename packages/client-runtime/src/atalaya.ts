import {
  ATALAYA_MAX_REMAINING_MS,
  ATALAYA_SPLIT_STEP,
  type AtalayaCapacity,
  type AtalayaSplit,
} from "@t3tools/contracts/atalaya";

const ATALAYA_EXTENSION_HOURS = 2;

/** The end and extra cost of a longer rental; null when Atalaya would refuse it. */
export function atalayaExtension(
  capacity: AtalayaCapacity,
  now: number,
): { readonly endsAt: number; readonly eur: number | null } | null {
  if (capacity.endsAt === null || capacity.state === "off" || capacity.state === "unsupervised")
    return null;
  const endsAt = capacity.endsAt + ATALAYA_EXTENSION_HOURS * 60 * 60_000;
  if (endsAt > now + ATALAYA_MAX_REMAINING_MS) return null;
  return {
    endsAt,
    eur: capacity.eurPerHour === null ? null : capacity.eurPerHour * ATALAYA_EXTENSION_HOURS,
  };
}

/** Every split the rented machines allow, with the current one even when it no longer fits. */
export function atalayaSplitOptions(capacity: AtalayaCapacity): ReadonlyArray<AtalayaSplit> {
  const steps = Math.floor(capacity.totalVcpus / ATALAYA_SPLIT_STEP);
  const options: AtalayaSplit[] = [
    "auto",
    ...Array.from({ length: steps + 1 }, (_, index) => index * ATALAYA_SPLIT_STEP),
  ];
  return options.includes(capacity.split) ? options : [...options, capacity.split];
}
