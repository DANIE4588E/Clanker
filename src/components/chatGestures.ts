import { createContext } from 'react';
import type { GestureType } from 'react-native-gesture-handler';

/**
 * The chat list's own gestures (its scroll and the pull for a new chat), for a gesture inside a
 * message that must hold them off while it decides, such as a widget's slider drag.
 */
export const ChatListGestures = createContext<readonly GestureType[]>([]);
