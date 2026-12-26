import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

function readSource(path) {
    return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
}

const messagesSource = readSource('apps/app/src/pages/Messages.tsx');
const chatWindowSource = readSource('apps/app/src/pages/messages/components/ChatWindow.tsx');
const teamEmailSheetSource = readSource('apps/app/src/pages/messages/components/TeamEmailSheet.tsx');
const chatMessagesHookSource = readSource('apps/app/src/pages/messages/hooks/useChatMessages.ts');
const chatTeamHookSource = readSource('apps/app/src/pages/messages/hooks/useChatTeam.ts');
const chatSheetsHookSource = readSource('apps/app/src/pages/messages/hooks/useChatSheets.ts');
const emailReducerSource = readSource('apps/app/src/pages/messages/state/emailReducer.ts');
const chatMessagesHookTestSource = readSource('apps/app/src/pages/messages/hooks/__tests__/useChatMessages.test.tsx');
const chatTeamHookTestSource = readSource('apps/app/src/pages/messages/hooks/__tests__/useChatTeam.test.tsx');
const chatSheetsHookTestSource = readSource('apps/app/src/pages/messages/hooks/useChatSheets.test.tsx');
const emailReducerTestSource = readSource('apps/app/src/pages/messages/state/__tests__/emailReducer.test.ts');

describe('Messages decomposition initiative source contract', () => {
    it('keeps live message subscription and pagination state in useChatMessages', () => {
        expect(messagesSource).toContain("import { TeamAvatar } from './messages/components/TeamAvatar';");
        expect(messagesSource).toContain("await import('./messages/components/ChatWindow')");
        expect(messagesSource).not.toMatch(/import\s+\{[^}]*ChatWindow[^}]*\}\s+from\s+['"]\.\/messages\/components\/ChatWindow['"]/s);
        expect(messagesSource).not.toMatch(/export\s+\{[^}]*\}\s+from\s+['"]\.\/messages\/components\/ChatWindow['"]/s);
        expect(chatWindowSource).toContain("import { getChatMessagesErrorMessage, useChatMessages } from '../hooks/useChatMessages';");
        expect(chatWindowSource).toContain('} = useChatMessages({');
        expect(chatWindowSource).not.toMatch(/const\s+\[liveMessages\b/);
        expect(chatWindowSource).not.toMatch(/const\s+\[olderMessages\b/);
        expect(chatWindowSource).not.toMatch(/subscribeToTeamChatMessages\(/);

        expect(chatMessagesHookSource).toContain('subscribeToTeamChatMessages(');
        expect(chatMessagesHookSource).toContain('loadOlderTeamChatMessages(teamId, conversationId, cursor)');
        expect(chatMessagesHookSource).toContain('initialSnapshotLoadedRef.current = false;');
        expect(chatMessagesHookSource).toContain('onLiveUpdateState?.({ isInitialSnapshot, wasNearBottom });');
        expect(chatMessagesHookSource).toContain('subscription.unsubscribe();');
        expect(chatMessagesHookTestSource).toContain("describe('useChatMessages'");
    });

    it('keeps team context, conversation switching, and preferred conversation selection in useChatTeam', () => {
        expect(chatWindowSource).toContain("import { useChatTeam } from '../hooks/useChatTeam';");
        expect(chatWindowSource).toContain('} = useChatTeam({');
        expect(chatWindowSource).not.toMatch(/const\s+\[conversations\b/);
        expect(chatWindowSource).not.toMatch(/const\s+\[selectedConversationId\b/);

        expect(chatTeamHookSource).toContain('const userRef = useRef(user);');
        expect(chatTeamHookSource).toContain('const activeUser = userRef.current;');
        expect(chatTeamHookSource).toContain('loadChatTeamContext(teamId, activeUser)');
        expect(chatTeamHookSource).toContain('loadChatConversations(teamId, activeUser, context.team, context.canModerate, {');
        expect(chatTeamHookSource).toContain('activeConversationId: nextConversationId');
        expect(chatTeamHookSource).toContain('let cancelled = false;');
        expect(chatTeamHookSource).toContain('return DEFAULT_TEAM_CONVERSATION_ID;');
        expect(chatTeamHookSource).toContain('const switchConversation = useCallback((conversationId: string) => {');
        expect(chatTeamHookTestSource).toContain("describe('useChatTeam'");
    });

    it('keeps transient mobile sheet state in useChatSheets', () => {
        expect(chatWindowSource).toContain("import { useChatSheets } from '../hooks/useChatSheets';");
        expect(chatWindowSource).toContain('} = useChatSheets();');
        expect(chatWindowSource).not.toMatch(/const\s+\[showConversationSheet\b/);
        expect(chatWindowSource).not.toMatch(/const\s+\[showEmailSheet\b/);

        [
            'showConversationSheet',
            'showAudienceSheet',
            'showMediaGallery',
            'showAttachSheet',
            'showLinkSheet',
            'showEmailSheet'
        ].forEach((flag) => {
            expect(chatSheetsHookSource).toContain(flag);
        });
        expect(chatSheetsHookSource).toContain('showAttachSheet: false,');
        expect(chatSheetsHookSource).toContain('showLinkSheet: true');
        expect(chatSheetsHookTestSource).toContain("describe('useChatSheets'");
    });

    it('keeps team email composer transitions in the reducer with dedicated reducer tests', () => {
        expect(chatWindowSource).toContain("const LazyTeamEmailSheet = lazy(() => import('./TeamEmailSheet'));");
        expect(teamEmailSheetSource).toContain("from '../state/emailReducer';");
        expect(teamEmailSheetSource).toContain('emailComposerActions');
        expect(teamEmailSheetSource).toContain('emailReducer');
        expect(teamEmailSheetSource).toContain('initialEmailComposerState');
        expect(teamEmailSheetSource).toMatch(/useReducer\(emailReducer,\s*initialEmailComposerState\)/);
        expect(messagesSource).not.toMatch(/const\s+\[emailSubject\b/);
        expect(messagesSource).not.toMatch(/const\s+\[emailBody\b/);
        expect(messagesSource).not.toMatch(/const\s+\[selectedEmailDraftId\b/);

        [
            "{ type: 'setDrafts'; drafts: TeamEmailDraft[] }",
            "{ type: 'selectDraft'; draftId: string }",
            "{ type: 'applyTemplate'; templateId: string }",
            "{ type: 'saveDraft'; draft: TeamEmailDraft }",
            "{ type: 'clearComposer' }"
        ].forEach((action) => {
            expect(emailReducerSource).toContain(action);
        });
        expect(emailReducerSource).toContain('function clearDraftComposer(state: EmailComposerState, drafts = state.drafts): EmailComposerState');
        expect(emailReducerSource).toContain('export const emailComposerActions = {');
        expect(emailReducerTestSource).toContain("describe('emailReducer'");
    });

    it('keeps the Messages page state budget below the decomposition ceiling', () => {
        const useStateCount = (messagesSource.match(/\buseState(?:<|\()/g) || []).length;

        expect(useStateCount).toBeLessThan(10);
        expect(messagesSource.split('\n').length).toBeLessThan(1600);
        expect(chatWindowSource).toContain('const visibleMessages = useMemo(');
        expect(chatWindowSource).toContain('const emailAudience = useMemo<ChatAudienceMetadata>(() => {');
        expect(chatWindowSource).toContain('const metadata = buildEmailAudienceMetadata({');
        expect(chatWindowSource).toContain('emailAudienceMetadata={emailAudience}');
        expect(teamEmailSheetSource).not.toMatch(/buildEmailAudienceMetadata|switchConversation/);
        expect(chatWindowSource).toContain('const mediaEntries = useMemo(() => collectThreadMedia(visibleMessages), [visibleMessages]);');
    });
});
