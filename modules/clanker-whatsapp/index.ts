import { requireOptionalNativeModule } from 'expo';

type ClankerWhatsAppModule = {
  /** Whether this build has the library (scripts/build-p2p.mjs). */
  available(): boolean;
  /** What desktop/whatsapp's `WhatsApp::call` does: a name and JSON in, `{ value }` or `{ error }` as JSON out. */
  call(what: string, body: string): Promise<string>;
  /** Keeps the app running, for up to 3 minutes, while the user is in WhatsApp typing the code this notification shows. */
  keepLinking(title: string, text: string): Promise<void>;
  stopLinking(): Promise<void>;
};

/** Null on iOS and in builds made before this module was added. */
export const ClankerWhatsApp = requireOptionalNativeModule<ClankerWhatsAppModule>('ClankerWhatsApp');
