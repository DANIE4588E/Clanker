import { startAgent } from '@/lib/agent/runner';
import { startBoards } from '@/lib/board/auto';
import { startSchedules } from '@/lib/schedules/runner';
import { startHosted } from './hosted';
import { adoptOldPairs } from './legacy';
import { watchDevices } from './reach';
import { startDeviceRpc } from './rpc';
import { startSync } from './sync';

/** Starts everything to do with paired devices, once the app has. */
export async function startDevices() {
  await adoptOldPairs().catch((e) => console.warn('Couldn’t carry over older pairings:', e));
  startDeviceRpc();
  startSync();
  startHosted();
  // Last, as the others wait to hear from it which devices can be reached.
  watchDevices();
  startSchedules();
  startBoards();
  startAgent();
}
