// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatConversation, ChatMessage } from '../../../lib/chatService';
import type { AuthState } from '../../../lib/types';
import type { AppForegroundStateDeps } from '../../../lib/useAppForegroundState';

const foregroundMock = vi.hoisted(() => ({
  isForeground: true,
  useAppForegroundState: vi.fn()
}));

const chatServiceMocks = vi.hoisted(() => ({
  subscribeToTeamChatMessages: vi.fn(),
  loadOlderTeamChatMessages: vi.fn(),
  ensureStaffChatConversation: vi.fn(),
  loadChatRecipientOptions: vi.fn(),
  sendTeamChatMessage: vi.fn(),
  deleteTeamChatMessage: vi.fn(),
  deleteTeamChatAttachments: vi.fn(),
  toggleTeamChatMessageReaction: vi.fn(),
  toggleTeamChatMessagePin: vi.fn(),
  uploadTeamChatAttachment: vi.fn(),
  updateTeamChatLastRead: vi.fn(),
  createTeamChatConversation: vi.fn(),
  muteTeamChatConversation: vi.fn(),
  unmuteTeamChatConversation: vi.fn(),
  getTeamChatMediaItems: vi.fn()
}));

const mockChatTeamState = vi.hoisted(() => ({
  team: { id: 'team-1', name: 'Bears' },
  profile: { fullName: 'Pat Parent' },
  canModerate: true,
  conversations: [{ id: 'team', type: 'team', name: 'Team chat', participantIds: [], participantRoles: ['team'] }] as ChatConversation[],
  setConversations: vi.fn(),
  selectedConversationId: 'team',
  setSelectedConversationId: vi.fn(),
  loadingContext: false,
  error: null as string | null,
  retryContext: vi.fn(),
  reloadConversations: vi.fn(),
  switchConversation: vi.fn(() => true)
}));

const mockChatSheetsState = vi.hoisted(() => ({
  showConversationSheet: false,
  showAudienceSheet: false,
  showMediaGallery: false,
  showAttachSheet: false,
  showLinkSheet: false,
  showEmailSheet: false,
  openConversationSheet: vi.fn(),
  closeConversationSheet: vi.fn(),
  openAudienceSheet: vi.fn(),
  closeAudienceSheet: vi.fn(),
  openMediaGallery: vi.fn(),
  closeMediaGallery: vi.fn(),
  openAttachSheet: vi.fn(),
  closeAttachSheet: vi.fn(),
  openLinkSheet: vi.fn(),
  closeLinkSheet: vi.fn(),
  openEmailSheet: vi.fn(),
  closeEmailSheet: vi.fn()
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => vi.fn()
  };
});

vi.mock('../../../lib/useAppForegroundState', () => ({
  useAppForegroundState: () => foregroundMock.useAppForegroundState()
}));

vi.mock('../../../lib/useShellLayout', () => ({
  useShellLayout: () => ({ isDesktopWeb: false })
}));

vi.mock('../../../lib/viewLoadTiming', () => ({
  useViewLoadTimer: vi.fn()
}));

vi.mock('../../../lib/chatService', () => chatServiceMocks);
vi.mock('../../../lib/chatAiService', () => ({
  sendAllPlaysChatAnswer: vi.fn()
}));
vi.mock('../../../lib/friendMessageService', () => ({
  canMessageAcceptedFriend: vi.fn().mockResolvedValue(true)
}));
vi.mock('../../../lib/adapters/legacyChatService', () => ({
  validateChatAttachmentCount: () => ({ valid: true })
}));
vi.mock('../../../lib/voiceService', () => ({
  voiceRecognition: {
    isNativeRuntime: () => false,
    hasBrowserSupport: () => false,
    available: vi.fn().mockResolvedValue({ available: false }),
    start: vi.fn(),
    stop: vi.fn()
  }
}));
vi.mock('../hooks/useChatTeam', () => ({
  useChatTeam: () => mockChatTeamState
}));
vi.mock('../hooks/useChatSheets', () => ({
  useChatSheets: () => mockChatSheetsState
}));

import { ChatWindow } from './ChatWindow';

const authState: AuthState = {
  loading: false,
  user: {
    uid: 'user-1',
    email: 'coach@example.com',
    displayName: 'Coach Kim',
    roles: []
  },
  profile: { fullName: 'Coach Kim' },
  roles: [],
  isParent: false,
  isCoach: true,
  isAdmin: false,
  isPlatformAdmin: false,
  refresh: vi.fn().mockResolvedValue(null),
  signOut: vi.fn().mockResolvedValue(undefined),
  error: null
};

function makeMessage(id: string, text: string, seconds: number): ChatMessage {
  return {
    id,
    text,
    senderId: 'sender-1',
    senderName: 'Coach Kim',
    senderEmail: 'coach@example.com',
    createdAt: { seconds },
    reactions: {},
    deleted: false
  } as ChatMessage;
}

describe('ChatWindow foreground subscription lifecycle', () => {
  let activeSubscriptions: Array<{
    teamId: string;
    conversationId: string;
    onMessages: (messages: ChatMessage[], oldestDoc: unknown | null) => void;
    unsubscribe: ReturnType<typeof vi.fn>;
  }>;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn()
    });
    foregroundMock.isForeground = true;
    foregroundMock.useAppForegroundState.mockImplementation(() => foregroundMock.isForeground);
    activeSubscriptions = [];
    chatServiceMocks.subscribeToTeamChatMessages.mockImplementation((teamId, conversationId, onMessages) => {
      const unsubscribe = vi.fn();
      activeSubscriptions.push({ teamId, conversationId, onMessages, unsubscribe });
      return { unsubscribe };
    });
    chatServiceMocks.loadChatRecipientOptions.mockResolvedValue([]);
    chatServiceMocks.updateTeamChatLastRead.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('tears down chat subscription on backgrounding, keeps cached messages visible, and creates one subscription on foreground resume', async () => {
    const view = render(
      <MemoryRouter>
        <ChatWindow auth={authState} teamId="team-1" />
      </MemoryRouter>
    );

    await waitFor(() => expect(chatServiceMocks.subscribeToTeamChatMessages).toHaveBeenCalledTimes(1));
    expect(activeSubscriptions[0]).toMatchObject({ teamId: 'team-1', conversationId: 'team' });

    act(() => {
      activeSubscriptions[0].onMessages([makeMessage('msg-1', 'Practice starts at 6 PM', 100)], null);
    });

    expect(await screen.findByText('Practice starts at 6 PM')).toBeVisible();

    // Background transition tears down the active subscription once while preserving cached messages.
    foregroundMock.isForeground = false;
    view.rerender(
      <MemoryRouter>
        <ChatWindow auth={authState} teamId="team-1" />
      </MemoryRouter>
    );

    expect(activeSubscriptions[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(chatServiceMocks.subscribeToTeamChatMessages).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Practice starts at 6 PM')).toBeVisible();
    expect(screen.queryByText('Loading messages...')).not.toBeInTheDocument();
    expect(screen.queryByText('No messages yet')).not.toBeInTheDocument();

    // Duplicate inactive render does not create duplicate teardowns or subscriptions.
    view.rerender(
      <MemoryRouter>
        <ChatWindow auth={authState} teamId="team-1" />
      </MemoryRouter>
    );
    expect(activeSubscriptions[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(chatServiceMocks.subscribeToTeamChatMessages).toHaveBeenCalledTimes(1);

    // Foreground resume creates exactly one fresh subscription and keeps cached thread rendered until next snapshot.
    foregroundMock.isForeground = true;
    view.rerender(
      <MemoryRouter>
        <ChatWindow auth={authState} teamId="team-1" />
      </MemoryRouter>
    );

    await waitFor(() => expect(chatServiceMocks.subscribeToTeamChatMessages).toHaveBeenCalledTimes(2));
    expect(activeSubscriptions[1]).toMatchObject({ teamId: 'team-1', conversationId: 'team' });
    expect(screen.getByText('Practice starts at 6 PM')).toBeVisible();
    expect(screen.queryByText('Loading messages...')).not.toBeInTheDocument();

    // Duplicate foreground render does not create a second concurrent subscription.
    view.rerender(
      <MemoryRouter>
        <ChatWindow auth={authState} teamId="team-1" />
      </MemoryRouter>
    );
    expect(chatServiceMocks.subscribeToTeamChatMessages).toHaveBeenCalledTimes(2);
    expect(activeSubscriptions[1].unsubscribe).not.toHaveBeenCalled();

    // Next snapshot from the resumed subscription updates the rendered thread.
    act(() => {
      activeSubscriptions[1].onMessages([
        makeMessage('msg-1', 'Practice starts at 6 PM', 100),
        makeMessage('msg-2', 'Bring water bottles', 200)
      ], null);
    });

    expect(await screen.findByText('Bring water bottles')).toBeVisible();
  });

  it('pauses and resumes the selected chat once across repeated Capacitor lifecycle events', async () => {
    const { useAppForegroundState } = await vi.importActual<
      typeof import('../../../lib/useAppForegroundState')
    >('../../../lib/useAppForegroundState');
    const remove = vi.fn().mockResolvedValue(undefined);
    const addListener = vi.fn(
      async (_event: 'appStateChange', _callback: (state: { isActive: boolean }) => void) => ({ remove })
    );
    const appPlugin = { addListener } as unknown as NonNullable<AppForegroundStateDeps['appPlugin']>;

    foregroundMock.useAppForegroundState.mockImplementation(() =>
      useAppForegroundState({
        appPlugin,
        isNativePlatform: () => true,
        isPluginAvailable: (name) => name === 'App'
      })
    );
    expect(document.visibilityState).toBe('visible');

    const view = render(
      <MemoryRouter>
        <ChatWindow auth={authState} teamId="team-1" />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(addListener).toHaveBeenCalledTimes(1);
      expect(chatServiceMocks.subscribeToTeamChatMessages).toHaveBeenCalledTimes(1);
    });
    expect(addListener).toHaveBeenCalledWith('appStateChange', expect.any(Function));
    const emitAppState = addListener.mock.calls[0][1];
    const [initial] = activeSubscriptions;
    const selectedChat = { teamId: 'team-1', conversationId: 'team' };
    expect(initial).toMatchObject(selectedChat);
    expect(initial.unsubscribe).not.toHaveBeenCalled();

    const cachedMessage = makeMessage('msg-1', 'Practice starts at 6 PM', 100);
    act(() => initial.onMessages([cachedMessage], null));
    expect(await screen.findByText('Practice starts at 6 PM')).toBeVisible();

    const expectCachedThread = () => {
      expect(screen.getByText('Practice starts at 6 PM')).toBeVisible();
      expect(screen.queryByText('Loading messages...')).not.toBeInTheDocument();
      expect(screen.queryByText('No messages yet')).not.toBeInTheDocument();
    };

    for (const isActive of [false, false, true, true]) {
      act(() => emitAppState({ isActive }));

      expect(initial.unsubscribe).toHaveBeenCalledTimes(1);
      expect(chatServiceMocks.subscribeToTeamChatMessages).toHaveBeenCalledTimes(isActive ? 2 : 1);
      if (isActive) {
        expect(activeSubscriptions[1]).toMatchObject(selectedChat);
        expect(activeSubscriptions[1].unsubscribe).not.toHaveBeenCalled();
      }
      expectCachedThread();
    }

    const resumed = activeSubscriptions[1];
    act(() => resumed.onMessages([cachedMessage, makeMessage('msg-2', 'Bring water bottles', 200)], null));
    expect(await screen.findByText('Bring water bottles')).toBeVisible();
    expectCachedThread();

    view.unmount();
    expect(addListener).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(initial.unsubscribe).toHaveBeenCalledTimes(1);
    expect(resumed.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
