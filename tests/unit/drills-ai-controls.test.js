import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../drills.html', import.meta.url), 'utf8');
const sourceOf = (name) => source.match(new RegExp(`^        (?:async )?function ${name}\\([\\s\\S]*?^        }`, 'm'))[0];

it.each(['success', 'rejection'])('restores the drill form after model %s', async outcome => {
    const input = { value: 'Fill the form', disabled: false, focus: vi.fn() };
    const button = { disabled: false };
    const messages = {};
    const elements = { 'form-ai-input': input, 'form-ai-send-btn': button, 'form-ai-messages': messages };
    const { promise, resolve, reject } = Promise.withResolvers();
    const applyAiDrillFields = vi.fn();
    const response = JSON.stringify({ fields: { title: 'Passing' }, assistantMessage: 'Drill ready' });
    const askFormAi = runInNewContext(
        sourceOf('renderFormAiMessages') + '\n' + sourceOf('askFormAi') + '\naskFormAi',
        {
            document: { getElementById: id => elements[id] },
            state: { formAiHistory: [] },
            console: { warn: vi.fn() },
            escapeHtml: text => text,
            getApp: vi.fn(),
            getAI: vi.fn(),
            GoogleAIBackend: class {},
            getGenerativeModel: () => ({ generateContent: () => promise }),
            collectDrillFormSnapshot: () => ({}),
            parseLooseJson: JSON.parse,
            applyAiDrillFields
        }
    );
    const turn = askFormAi();
    expect([input.disabled, button.disabled]).toEqual([true, true]);
    if (outcome === 'success') resolve({ response: { text: () => response } });
    else reject(new Error('Model unavailable'));
    await turn;
    expect([input.disabled, button.disabled]).toEqual([false, false]);
    expect(input.focus).toHaveBeenCalledOnce();
    expect(messages.innerHTML).toContain(outcome === 'success' ? 'Drill ready' : 'I could not update fields automatically');
    if (outcome === 'success') expect(applyAiDrillFields).toHaveBeenCalledWith({ title: 'Passing' });
    else expect(applyAiDrillFields).not.toHaveBeenCalled();
});

it.each([
    ['ask', 'success'], ['ask', 'rejection'], ['plan', 'success'], ['plan', 'rejection']
])('does not release the replacement practice chat controls after stale %s %s', async (intent, outcome) => {
    const input = { value: 'First request', disabled: false, focus: vi.fn() };
    const button = { disabled: false };
    const elements = { 'chat-input': input, 'chat-send-btn': button, 'chat-messages': { innerHTML: '' } };
    const first = Promise.withResolvers();
    const next = Promise.withResolvers();
    const generate = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
    const persistAiTurn = vi.fn();
    const context = {
        document: { getElementById: id => elements[id] },
        state: { eventId: 'practice', canvasBlocks: [], chatIntentMode: intent },
        beginStrictTurn: () => {
            const current = () => context.chatControlsOwner === current;
            return context.chatControlsOwner = current;
        },
        renderChatTurn: () => '',
        scrollChatToBottom: vi.fn(),
        getAttendanceSummary: () => ({}),
        getTimelineDurationSummary: () => ({ sessionDuration: 60 }),
        inferRequestedIntent: () => intent,
        generateAiAnswer: generate,
        generateAiPlan: generate,
        normalizeProposalBlocks: blocks => blocks,
        persistAiTurn,
        renderChatHistory: vi.fn()
    };
    elements['chat-messages'].querySelector = () => null;
    const sendChat = runInNewContext(sourceOf('sendChat') + '\nsendChat', context);
    const stale = sendChat();
    input.value = 'Replacement request';
    const replacement = sendChat();
    const response = intent === 'plan' ? { blocks: [], assistantText: 'Plan ready' } : 'Answer ready';
    if (outcome === 'success') first.resolve(response);
    else first.reject(new Error('Retired model failed'));
    await stale;
    expect([input.disabled, button.disabled]).toEqual([true, true]);
    expect(input.focus).not.toHaveBeenCalled();
    expect(persistAiTurn).not.toHaveBeenCalled();

    next.resolve(response);
    await replacement;
    expect([input.disabled, button.disabled]).toEqual([false, false]);
    expect(input.focus).toHaveBeenCalledOnce();
    expect(persistAiTurn).toHaveBeenCalledOnce();
    expect(persistAiTurn.mock.calls[0][0]).toBe('Replacement request');
});
