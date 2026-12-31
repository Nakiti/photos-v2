import RNFS from 'react-native-fs';
import type { BlockedUser } from './api/safety.service';

// The block list is kept on the device so blocked people's photos stay hidden offline.
const BLOCKS_PATH = `${RNFS.DocumentDirectoryPath}/blocked_users.json`;

/** The saved block list, or an empty one if nothing was saved for this user. */
export async function loadBlockList(userId: string): Promise<BlockedUser[]> {
  try {
    if (!(await RNFS.exists(BLOCKS_PATH))) return [];
    const saved = JSON.parse(await RNFS.readFile(BLOCKS_PATH, 'utf8'));
    return saved.userId === userId && Array.isArray(saved.users) ? saved.users : [];
  } catch {
    return [];
  }
}

/** Saves the list. Best effort: the server has the authoritative copy. */
export async function saveBlockList(userId: string, users: BlockedUser[]): Promise<void> {
  try {
    await RNFS.writeFile(BLOCKS_PATH, JSON.stringify({ userId, users }), 'utf8');
  } catch (error) {
    console.warn('Failed to save block list:', error);
  }
}

export async function clearBlockList(): Promise<void> {
  try {
    if (await RNFS.exists(BLOCKS_PATH)) await RNFS.unlink(BLOCKS_PATH);
  } catch (error) {
    console.warn('Failed to clear block list:', error);
  }
}
