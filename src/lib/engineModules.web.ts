/**
 * Everything the web version can ask of the desktop app's page, loaded before it starts answering
 * (platform/link). Its own screens load most of these only once they show, and in the background
 * none may ever.
 */
import '@/lib/chat';
import '@/lib/devices/hosted';
import '@/lib/devices/pairing';
import '@/lib/devices/reach';
import '@/lib/devices/runs';
import '@/lib/devices/sync';
import '@/lib/remote/chat';
import '@/lib/sideChat';
import '@/lib/skills/found';
import '@/lib/subscriptions/credentials';
import '@/lib/suggestions';
import '@/lib/tools/ask';
import '@/lib/tools/plan';
import '@/store/asks';
import '@/store/foundSkills';
import '@/store/library';
import '@/store/memory';
import '@/store/plugins';
import '@/store/skills';
import '@/store/updates';
import '@/store/widgets';
