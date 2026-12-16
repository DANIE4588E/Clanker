import { requireOptionalNativeModule, type EventSubscription } from 'expo';

/** A device that may call this phone, under the id it signs with. */
export type HostPeer = { id: string; token: string; name: string; permission: 'read' | 'full'; deviceId: string; node?: string };

/** A request for the app: `method` is "pair", or what follows /v1/app/. Answer it with `reply`. */
export type HostRequest = { id: string; method: string; peerId: string | null; body: string; /** The caller's address. */ address?: string };

type ClankerHostModule = {
  /** Listens on `port`, or the next free one, and returns which. Once running, only updates the name. */
  start(options: { deviceId: string; name: string; os: string; port: number }): Promise<number>;
  stop(): Promise<void>;
  setPeers(peers: HostPeer[]): void;
  reply(id: string, status: number, body: string): void;
  /** This phone's addresses on its networks, as http URLs. */
  urls(): string[];
  /** Where else paired devices may be, by device id: seen on the network, or reachable from any. */
  found(): Record<string, string[]>;
  /** Whether this build can be reached from any network. Not in older builds. */
  canAnywhere?(): boolean;
  /** Turns that on or off. Returns what other devices find this one by, or null when it's off. */
  setAnywhere(on: boolean): Promise<string | null>;
  /** How each device is connected that way, by device id. */
  routes(): Record<string, 'direct' | 'relay'>;
  /** A notification that keeps the app reachable in the background. */
  setForeground(on: boolean, title: string, text: string): Promise<void>;
  addListener(event: 'onRequest', listener: (request: HostRequest) => void): EventSubscription;
};

/** Null on iOS and in builds made before this module was added. */
export const ClankerHost = requireOptionalNativeModule<ClankerHostModule>('ClankerHost');
