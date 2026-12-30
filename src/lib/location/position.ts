import { within, type Position } from './types';

const PROMPT_MS = 60_000;
const FIX_MS = 20_000;

/** The desktop app's window (the web view asks the user itself), or a browser. */
export const positionSupported = () => typeof navigator !== 'undefined' && !!navigator.geolocation;

const WHY: Record<number, string> = {
  1: 'This computer’s location isn’t allowed for Clanker. The user can allow it when asked, and in the system’s privacy settings under Location. Don’t ask for it again unless they want to; go by a place they name.',
  2: 'This computer couldn’t work out where it is. Location may be off in the system’s privacy settings.',
  3: 'This computer took too long to work out where it is.',
};

/** Where this computer is now. Asks for permission when it isn't given yet. */
export async function currentPosition(precise = false): Promise<Position> {
  if (!positionSupported()) throw new Error('The location can’t be read here.');
  const fix = await within(
    new Promise<GeolocationPosition>((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, (e) => reject(new Error(WHY[e.code] ?? e.message)), {
        enableHighAccuracy: precise,
        timeout: FIX_MS,
        maximumAge: 60_000,
      })
    ),
    // `timeout` only starts once the user has answered.
    PROMPT_MS + FIX_MS,
    'The user hasn’t answered the location permission prompt on this computer.'
  );
  const { latitude, longitude, accuracy, altitude } = fix.coords;
  return {
    latitude,
    longitude,
    accuracy,
    ...(altitude != null ? { altitude } : {}),
    at: fix.timestamp,
    ageMs: Math.max(0, Date.now() - fix.timestamp),
  };
}
