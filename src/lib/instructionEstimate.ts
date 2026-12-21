import { Directory, File } from 'expo-file-system';
import { localFetch } from '@/platform/desktop';
import { agentFilesSection, collectAgentFilesAsync, MAX_FILE_BYTES } from './agentFiles';

/** For the context meter only. No synchronous File getters: on desktop each is a blocking request. */
export async function estimateInstructions(folder: string, signal: AbortSignal): Promise<string> {
  try {
    const root = new Directory(folder);
    const files = await collectAgentFilesAsync(async (path) => {
      if (signal.aborted) throw new Error('Cancelled');
      try {
        const uri = new File(root, ...path.split('/')).uri;
        const stat = await localFetch('/local/fs/stat', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: uri }), signal,
        });
        const { exists, dir, size } = await stat.json();
        if (!exists || dir || size > MAX_FILE_BYTES || signal.aborted) return null;
        const result = await localFetch(`/local/fs/read?path=${encodeURIComponent(uri)}`, { signal });
        return await result.text();
      } catch {
        return null; // Instructions are optional, including imports which no longer exist.
      }
    });
    return signal.aborted ? '' : agentFilesSection(files);
  } catch {
    return '';
  }
}
