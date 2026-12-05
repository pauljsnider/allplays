import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  loadOlderTeamChatMessages,
  subscribeToTeamChatMessages,
  type ChatMessage
} from '../../../lib/chatService';
import { DEFAULT_TEAM_CONVERSATION_ID, getSortedChatMessages, mergeChatMessageLists } from '../../../lib/chatLogic';
import { isNativeChatPageCursor } from '../../../lib/firestore/types';
import type { AuthState } from '../../../lib/types';

type UseChatMessagesParams = {
  teamId: string;
  team: Record<string, any> | null;
  user: AuthState['user'];
  selectedConversationId: string;
  enabled?: boolean;
  onBeforeLiveUpdate?: () => boolean;
  onLiveUpdateState?: (state: { isInitialSnapshot: boolean; wasNearBottom: boolean }) => void;
  onMessagesReset?: () => void;
  onMarkRead?: () => void;
};

type SubscriptionContext = {
  teamId: string;
  conversationId: string;
  userId: string;
  retryVersion: number;
};

function isSameSubscriptionContext(previous: SubscriptionContext | null, current: SubscriptionContext) {
  return previous !== null
    && previous.teamId === current.teamId
    && previous.conversationId === current.conversationId
    && previous.userId === current.userId
    && previous.retryVersion === current.retryVersion;
}

function normalizeConversationId(conversationId: string) {
  return String(conversationId || '').trim() || DEFAULT_TEAM_CONVERSATION_ID;
}

export function getChatMessagesErrorMessage(error: unknown) {
  const code = String((error as { code?: unknown } | null)?.code || '').trim().toLowerCase();
  const message = error instanceof Error ? error.message.trim() : '';
  if (code === 'permission-denied' || /missing or insufficient permissions/i.test(message)) {
    return "We couldn't open this conversation. Your team access may have changed.";
  }
  return message || 'Unable to load chat messages.';
}

export function useChatMessages({
  teamId,
  team,
  user,
  selectedConversationId,
  enabled = true,
  onBeforeLiveUpdate,
  onLiveUpdateState,
  onMessagesReset,
  onMarkRead
}: UseChatMessagesParams) {
  const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
  const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
  const [paginationCursor, setPaginationCursor] = useState<unknown | null>(null);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const initialSnapshotLoadedRef = useRef(false);
  const olderPaginationStartedRef = useRef(false);
  const olderLoadGenerationRef = useRef(0);
  const subscriptionContextRef = useRef<SubscriptionContext | null>(null);
  const conversationId = normalizeConversationId(selectedConversationId);
  const canSubscribe = Boolean(enabled && team && user);
  const userId = user?.uid || '';

  const messages = useMemo(() => mergeChatMessageLists(olderMessages, liveMessages), [liveMessages, olderMessages]);

  useEffect(() => {
    const generation = ++olderLoadGenerationRef.current;
    setLoadingOlder(false);
    const subscriptionContext = { teamId, conversationId, userId, retryVersion };
    const contextChanged = !isSameSubscriptionContext(subscriptionContextRef.current, subscriptionContext);
    subscriptionContextRef.current = subscriptionContext;
    if (!canSubscribe) {
      if (contextChanged) {
        setError(null);
        setOlderMessages([]);
        setLiveMessages([]);
        setPaginationCursor(null);
        setHasMoreMessages(false);
        initialSnapshotLoadedRef.current = false;
        olderPaginationStartedRef.current = false;
        onMessagesReset?.();
      }
      return undefined;
    }

    if (contextChanged || !initialSnapshotLoadedRef.current) {
      setLoadingMessages(true);
    }
    setError(null);
    if (contextChanged) {
      setOlderMessages([]);
      setLiveMessages([]);
      setPaginationCursor(null);
      setHasMoreMessages(false);
      initialSnapshotLoadedRef.current = false;
      olderPaginationStartedRef.current = false;
      onMessagesReset?.();
    }

    const subscription = subscribeToTeamChatMessages(
      teamId,
      conversationId,
      (incomingMessages, oldestDoc) => {
        const isInitialSnapshot = !initialSnapshotLoadedRef.current;
        const wasNearBottom = onBeforeLiveUpdate?.() ?? true;
        const incomingCursor = oldestDoc || incomingMessages[incomingMessages.length - 1]?._doc || null;
        if (!olderPaginationStartedRef.current) {
          setPaginationCursor(incomingCursor);
          setHasMoreMessages(isNativeChatPageCursor(incomingCursor)
            ? Boolean(incomingCursor.nextPageToken)
            : incomingMessages.length >= 50);
        }
        setLiveMessages(getSortedChatMessages(incomingMessages));
        setLoadingMessages(false);
        onLiveUpdateState?.({ isInitialSnapshot, wasNearBottom });
        initialSnapshotLoadedRef.current = true;
        onMarkRead?.();
      },
      (subscribeError) => {
        setError(getChatMessagesErrorMessage(subscribeError));
        setLoadingMessages(false);
      }
    );

    return () => {
      if (olderLoadGenerationRef.current === generation) {
        olderLoadGenerationRef.current += 1;
      }
      subscription.unsubscribe();
    };
  }, [canSubscribe, conversationId, onBeforeLiveUpdate, onLiveUpdateState, onMarkRead, onMessagesReset, retryVersion, teamId, userId]);

  const retryMessages = useCallback(() => {
    if (!team || !user) return;
    olderLoadGenerationRef.current += 1;
    setLoadingMessages(true);
    setLoadingOlder(false);
    setError(null);
    setOlderMessages([]);
    setLiveMessages([]);
    setPaginationCursor(null);
    setHasMoreMessages(false);
    initialSnapshotLoadedRef.current = false;
    olderPaginationStartedRef.current = false;
    onMessagesReset?.();
    setRetryVersion((current) => current + 1);
  }, [onMessagesReset, team, user]);

  const loadOlderMessages = useCallback(async () => {
    if (loadingOlder || !hasMoreMessages) return;
    const cursor = paginationCursor;
    if (!cursor) return;
    const generation = olderLoadGenerationRef.current;
    olderPaginationStartedRef.current = true;
    setLoadingOlder(true);
    setError(null);
    try {
      const page = await loadOlderTeamChatMessages(teamId, conversationId, cursor);
      if (generation !== olderLoadGenerationRef.current) return;
      setPaginationCursor(page.cursor);
      if (isNativeChatPageCursor(cursor)) {
        setHasMoreMessages(isNativeChatPageCursor(page.cursor) && Boolean(page.cursor.nextPageToken));
      } else if (page.messages.length < 50) {
        setHasMoreMessages(false);
      }
      setOlderMessages((current) => mergeChatMessageLists(getSortedChatMessages(page.messages), current));
    } catch (loadError) {
      if (generation !== olderLoadGenerationRef.current) return;
      setError(getChatMessagesErrorMessage(loadError));
    } finally {
      if (generation === olderLoadGenerationRef.current) {
        setLoadingOlder(false);
      }
    }
  }, [conversationId, hasMoreMessages, loadingOlder, paginationCursor, teamId]);

  return {
    liveMessages,
    olderMessages,
    messages,
    liveOldestDoc: paginationCursor,
    hasMoreMessages,
    loadingMessages,
    loadingOlder,
    error,
    setError,
    retryMessages,
    loadOlderMessages,
    initialSnapshotLoadedRef
  };
}
