import { requireOptionalNativeModule } from 'expo';
import { AppState, Platform } from 'react-native';
import { within, type Position } from './types';

const PROMPT_MS = 60_000;
const FIX_MS = 20_000;
const PLACE_MS = 5_000;
/** An earlier position still says where the user is when a new one can't be had, indoors say. */
const RECENT_MS = 15 * 60_000;

// expo-location throws on import in a build from before it was added, so it's only loaded where it exists.
const supported = !!requireOptionalNativeModule('ExpoLocation');

export const positionSupported = () => supported;

const SETTINGS = Platform.OS === 'ios' ? 'Settings → Privacy & Security → Location Services → Clanker' : 'Settings → Apps → Clanker → Permissions → Location';

let asking: Promise<void> | null = null;

/** Has the system ask the user the first time; several calls at once share the one prompt. */
function permitted(): Promise<void> {
  asking ??= (async () => {
    const Location = await import('expo-location');
    const { granted, canAskAgain } = await Location.requestForegroundPermissionsAsync();
    if (granted) return;
    throw new Error(
      `The user didn’t allow Clanker to use this phone’s location. ${canAskAgain ? 'They can allow it when asked again, or' : 'They can allow it'} in ${SETTINGS}. Don’t ask for it again unless they want to; go by a place they name.`
    );
  })().finally(() => (asking = null));
  return asking;
}

/** Where this phone is now. Asks for permission when it isn't given yet. */
export async function currentPosition(precise = false): Promise<Position> {
  if (!supported) throw new Error('This version of the app can’t read the location. Update Clanker on the phone.');
  // Clanker only asks for "while using the app", which gives nothing once it's off screen.
  if (AppState.currentState === 'background') {
    throw new Error('Clanker isn’t on screen on the phone, and it only gets the location while it is. Ask the user to open it there.');
  }
  const Location = await import('expo-location');
  await within(permitted(), PROMPT_MS, 'The user hasn’t answered the location permission prompt on the phone.');
  if (!(await Location.hasServicesEnabledAsync())) throw new Error('Location is turned off on the phone. The user can turn it on in its settings.');

  const fix = await within(
    Location.getCurrentPositionAsync({ accuracy: precise ? Location.Accuracy.High : Location.Accuracy.Balanced }),
    FIX_MS,
    'The phone couldn’t work out where it is. Outdoors or near a window it may.'
  ).catch(async (e) => {
    const last = await Location.getLastKnownPositionAsync({ maxAge: RECENT_MS }).catch(() => null);
    if (last) return last;
    throw e;
  });
  const { latitude, longitude, accuracy, altitude } = fix.coords;

  const [address] = await within(Location.reverseGeocodeAsync({ latitude, longitude }), PLACE_MS, 'No address').catch(() => []);
  const place = address?.formattedAddress || [address?.name, address?.street, address?.district, address?.city, address?.region, address?.country]
    .filter((part, i, all) => part && all.indexOf(part) === i)
    .join(', ');
  return {
    latitude,
    longitude,
    ...(accuracy != null ? { accuracy } : {}),
    ...(altitude != null ? { altitude } : {}),
    at: fix.timestamp,
    ageMs: Math.max(0, Date.now() - fix.timestamp),
    ...(place ? { place } : {}),
  };
}
