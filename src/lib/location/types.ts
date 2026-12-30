/** Where a device is, as it says itself. */
export type Position = {
  latitude: number;
  longitude: number;
  /** In metres: how far off it may be. */
  accuracy?: number;
  /** In metres above sea level. */
  altitude?: number;
  /** When it was measured, by the device's clock, and how long before it was asked for. */
  at: number;
  ageMs: number;
  /** The address there, where the system can look it up. */
  place?: string;
};

/** The promise, or an error saying `message` once `ms` have passed. */
export function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
