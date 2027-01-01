import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCertificateDefaultsCompatibilityRules } from '../../scripts/build-certificate-defaults-compat-rules.mjs';
import { compactFirestoreRules, prepareFirestoreRulesForRenaming } from '../../scripts/compact-firestore-rules.mjs';

describe('compact Firestore rules', () => {
    it('removes formatting without changing rule expressions or string contents', () => {
        const source = `
            // full-line comment
            match /teams/{teamId} {
                allow read: if value == "https://example.com/a//b"; // inline comment

                allow write: if true;
            }
        `;

        expect(compactFirestoreRules(source)).toBe(
            'match /teams/{teamId}{allow read:if value=="https://example.com/a//b";allow write:if true;}\n'
        );
    });

    it('shortens custom function declarations and calls without changing strings or field names', () => {
        const source = `
            function isVeryLongHelperName(data) {
                return data.isVeryLongHelperName == "isVeryLongHelperName(";
            }
            match /teams/{teamId} {
                allow read: if isVeryLongHelperName(resource.data);
            }
        `;

        expect(compactFirestoreRules(source)).toBe(
            'function A(a){return a.isVeryLongHelperName=="isVeryLongHelperName(";}match /teams/{teamId}{allow read:if A(resource.data);}\n'
        );
    });

    it('drops only exact no-op deny statements from the artifact', () => {
        const source = `
            match /a/{id} {
                allow read: if true;
                allow update: if false;
                allow create, delete: if false;
                allow list: if falseFlag;
                allow get: if false || isOwner();
            }
            match /b/{id} {
                allow read, write: if false;
                match /c/{document=**} {
                    allow write: if false;
                }
            }
            match /d/{id} {
                allow read: if true;
                match /e/{eid} {
                    allow delete: if false;
                }
            }
        `;

        expect(compactFirestoreRules(source)).toBe(
            'match /a/{id}{allow read:if true;allow list:if falseFlag;allow get:if false||isOwner();}match /d/{id}{allow read:if true;}\n'
        );
    });

    it('keeps the production artifact comfortably below the deploy budget', () => {
        const source = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
        const compact = compactFirestoreRules(source);

        expect(Buffer.byteLength(compact, 'utf8')).toBeLessThanOrEqual(124 * 1024);
        expect(compact).toContain('function A(');
        expect(compact).toContain('match /chatConversations/{conversationId}');
        expect(compact).not.toContain('function isTeamOwnerOrAdmin(teamId)');
    });
});

it('spends the first available letter on the most-called helper', () => {
    expect(compactFirestoreRules('function cold(A){return hot(A);} function hot(x){return x;} function tie(){return hot(hot(true));}'))
        .toBe('function C(A){return B(A);}function B(x){return x;}function D(){return B(B(true));}' + '\n');
});

it('does not prune rule-like text inside literals', () => {
    const source = String.raw`function check(){return 'escaped\' {allow read:if false;}' == "match /a{}";}`;
    expect(compactFirestoreRules(source)).toBe(source.replace('check', 'A').replace(' == ', '==').replace('return ', 'return') + '\n');
});

it('counts only bare calls and shares aliases across scopes without leaking state', () => {
    const source = [
        'match /a/{A}{function first(){return second();}function second(){return true;}',
        'allow read:if first() && data.second() && data.second() && $second() && data.first && "second()" != ""; }',
        'match /b/{id}{function first(){return true;} function unused(){return false;}',
        'allow read:if first() && exists(/a/$(first()));}'
    ].join('');
    const expected = [
        'match /a/{A}{function B(){return C();}function C(){return true;}',
        'allow read:if B()&&data.second()&&data.second()&&$second()&&data.first&&"second()"!="";}',
        'match /b/{id}{function B(){return true;}function D(){return false;}',
        'allow read:if B()&&exists(/a/$(B()));}'
    ].join('') + '\n';
    expect(compactFirestoreRules(source)).toBe(expected);
    expect(compactFirestoreRules('function fresh(){return true;}')).toBe('function A(){return true;}\n');
    expect(compactFirestoreRules(source)).toBe(expected);
    expect(compactFirestoreRules('match /b/{id} { allow read: if true; }'))
        .toBe('match /b/{id}{allow read:if true;}\n');
});

it('reserves all source identifiers, even in pruned paths and existing short helpers', () => {
    const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
    const filled = Array.from({ length: 37 }, (_, i) => 'f' + i.toString(36));
    const source = 'match /' + [...letters, ...filled].join('/') + '{allow read:if false;}' +
        'function f11(f12){return f12;}function cold(){return f11(true);}';
    expect(compactFirestoreRules(source)).toBe('function f13(a){return a;}function f14(){return f13(true);}\n');
});

// Independent comparison, without the compactor's own scanner: cut both texts into
// tokens and walk them side by side. Everything must be the same, except names of
// functions (one for one in the whole file) and of parameters and `let`s (one for
// one inside their function). Every other name counts too, so a short name that
// already means something else in that function is found.
const tokenize = (text) => text.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[\w$]+|\s+|[^\w\s]/gs);
const isName = (token) => /^[A-Za-z_]/.test(token ?? '');

function differenceInMeaning(original, compact) {
    const [before, after] = [tokenize(original), tokenize(compact)];
    if (before.length !== after.length) return 'another number of tokens';
    const pair = () => ({ there: new Map(), back: new Map() });
    const same = ({ there, back }, a, b) => {
        if (!there.has(a) && !back.has(b)) { there.set(a, b); back.set(b, a); }
        return there.get(a) === b && back.get(b) === a;
    };
    const functions = pair();
    const declared = new Set(before.filter((_, i) => before[i - 2] === 'function'));
    let local = null;
    for (let i = 0, depth = 0; i < before.length; i += 1) {
        const [a, b] = [before[i], after[i]];
        if (a === 'function' && b === 'function') local = { ...pair(), names: new Set(), open: null };
        if (isName(a) && isName(b) && before[i - 1] !== '.') {
            const called = before[i + 1] === '(' && before[i - 1] !== '$' && declared.has(a);
            if (called) {
                if (!same(functions, a, b)) return `function ${a} became ${b}`;
            } else if (!local) {
                if (a !== b) return `${a} became ${b} outside a function`;
            } else {
                if (local.open === null || (before[i - 2] === 'let' && before[i + 1] === '=')) local.names.add(a);
                if (a !== b && !local.names.has(a)) return `${a} became ${b} and is not local`;
                if (!same(local, a, b)) return `${a} became ${b}, which mixes two names`;
            }
        } else if (a !== b) {
            return `${a} became ${b}`;
        }
        if (a === '{') { depth += 1; if (local && local.open === null) local.open = depth; }
        if (a === '}') { if (local && local.open === depth) local = null; depth -= 1; }
    }
    return null;
}

const rawRules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
describe.each([
    ['final', rawRules],
    ['compatibility', buildCertificateDefaultsCompatibilityRules(rawRules)]
])('the %s rules', (_, source) => {
    const prepared = prepareFirestoreRulesForRenaming(source) + '\n';
    const compact = compactFirestoreRules(source);

    it('differ from the source in the names of functions, parameters and lets only', () => {
        expect(differenceInMeaning(prepared, compact)).toBeNull();
        expect(Buffer.byteLength(compact)).toBeLessThan(Buffer.byteLength(prepared));
    });

    it('would be caught with one swapped name, field, role, number or operator', () => {
        const changed = [
            compact.replace('service cloud.firestore', 'service cloud.storage'),
            compact.replace('&&', '||'),
            compact.replace('request.auth!=null', 'request.auth==null'),
            compact.replace(/function (\w+)\((\w),(\w)\)/, 'function $1($3,$2)'),
            compact.replace(/<=\d/, '<=9'),
            compact.replace(/\.uid\b/, '.sub'),
            compact.replace('{teamId}', '{t}')
        ];
        for (const text of changed) {
            expect(text).not.toBe(compact);
            expect(differenceInMeaning(prepared, text)).not.toBeNull();
        }
    });
});

describe('short names for parameters and lets', () => {
    const compact = (source) => compactFirestoreRules(source).trim();

    it('stay inside their own function', () => {
        expect(compact(`match /teams/{teamId} {
            function owns(teamData) { let owner = teamData.ownerId; return owner == request.auth.uid; }
            function named(teamData) { return teamData.teamData == 'teamData'; }
            allow read: if owns(resource.data) && named(resource.data);
        }`)).toBe("match /teams/{teamId}{function A(a){let b=a.ownerId;return b==request.auth.uid;}"
            + "function B(a){return a.teamData=='teamData';}allow read:if A(resource.data)&&B(resource.data);}");
    });

    it('never take a name that already means something in the function', () => {
        expect(compact('match /x/{a}/{b}{function check(value){return value==a||value==b;}allow read:if check(1);}'))
            .toBe('match /x/{a}/{b}{function A(c){return c==a||c==b;}allow read:if A(1);}');
    });

    it('leave path segments, types and names read before their let alone', () => {
        expect(compact('function f(teams){return exists(/x/teams/$(teams));}')).toBe('function A(teams){return exists(/x/teams/$(teams));}');
        expect(compact('function f(string){return string is string;}')).toBe('function A(string){return string is string;}');
        expect(compact('match /x/{teamId}{function f(){let copy=teamId;let teamId=copy;return teamId;}allow read:if f();}'))
            .toContain('{let a=teamId;let teamId=a;return teamId;}');
        expect(compact('function f(teamId){return exists(/x/$(teamId));}')).toBe('function A(a){return exists(/x/$(a));}');
    });
});
