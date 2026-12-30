import { locatable, positionOf, writerOf } from '@/lib/devices/location';
import { selfHandle } from '@/lib/devices/tools';
import { currentPosition, positionSupported } from '@/lib/location/position';
import type { Position } from '@/lib/location/types';
import type { Tool } from './index';

/** Whether this device, or one paired with it, can say where it is. */
export const locationAvailable = () => positionSupported() || locatable().length > 0;

function age(ms: number) {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? 'just now' : `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
}

export function positionText(p: Position, where: string) {
  return [
    `Location of ${where}, measured ${age(p.ageMs)}:`,
    p.place && `Address (nearest the system found): ${p.place}`,
    `Latitude, longitude: ${p.latitude.toFixed(6)}, ${p.longitude.toFixed(6)}`,
    p.accuracy != null && `Accurate to about ${p.accuracy >= 1000 ? `${(p.accuracy / 1000).toFixed(1)} km` : `${Math.max(1, Math.round(p.accuracy))} m`}`,
    p.altitude != null && `Altitude: ${Math.round(p.altitude)} m`,
  ]
    .filter(Boolean)
    .join('\n');
}

export const getLocation: Tool = {
  name: 'get_location',
  description:
    'Get where the user is right now, from their device: coordinates, how accurate they are and, on a phone, the address. ' +
    'Use it only when the request depends on it ("near me", local weather, directions from here) and they haven’t named a place. ' +
    'The device asks the user for permission the first time. By default it is the device they are writing from.',
  parameters: {
    type: 'object',
    properties: {
      precise: { type: 'boolean', description: 'Use GPS for a more exact position, such as for walking directions; slower. Default false, good to about 100 m.' },
      device: { type: 'string', description: 'Handle of another paired device to locate instead, or "this" for the one Clanker runs on here.' },
    },
  },
  async run(input, ctx) {
    const precise = input.precise === true || input.precise === 'true';
    const handle = typeof input.device === 'string' ? input.device.trim().replace(/:$/, '').toLowerCase() : '';
    const others = locatable();
    const here = handle === 'this' || (!!handle && handle === selfHandle());
    const named = handle && !here ? others.find((d) => d.handle === handle) : undefined;
    const known = others.map((d) => d.handle).join(', ');
    if (handle && !here && !named) throw new Error(`No device "${input.device}" that can say where it is. Devices: ${[positionSupported() && 'this', known].filter(Boolean).join(', ')}.`);

    const device = here ? undefined : (named ?? writerOf(ctx.conversationId));
    if (device) return { output: positionText(await positionOf(device, precise, ctx.signal), device.name) };
    if (!positionSupported()) throw new Error(`This device can’t say where it is. Pass device to ask another: ${known}.`);
    const text = positionText(await currentPosition(precise), 'the device Clanker runs on here');
    return { output: known && !here ? `${text}\n\nThe user may be elsewhere with another device; pass device to locate it: ${known}.` : text };
  },
};
