import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function isIdentifierCharacter(character) {
    return /[A-Za-z0-9_$]/.test(character || '');
}

function minifyFirestoreRulesSource(rulesSource) {
    let result = '';
    let quote = '';
    let escaped = false;
    let inLineComment = false;
    let pendingWhitespace = false;

    for (let index = 0; index < rulesSource.length; index += 1) {
        const character = rulesSource[index];
        const nextCharacter = rulesSource[index + 1];

        if (inLineComment) {
            if (character === '\n') {
                inLineComment = false;
                pendingWhitespace = true;
            }
            continue;
        }

        if (quote) {
            result += character;
            if (escaped) {
                escaped = false;
            } else if (character === '\\') {
                escaped = true;
            } else if (character === quote) {
                quote = '';
            }
            continue;
        }

        if (character === '"' || character === "'") {
            quote = character;
            pendingWhitespace = false;
            result += character;
            continue;
        }

        if (character === '/' && nextCharacter === '/') {
            inLineComment = true;
            index += 1;
            continue;
        }

        if (/\s/.test(character)) {
            pendingWhitespace = true;
            continue;
        }

        if (pendingWhitespace && result) {
            const previousCharacter = result[result.length - 1];
            if (
                (isIdentifierCharacter(previousCharacter) && isIdentifierCharacter(character))
                || (isIdentifierCharacter(previousCharacter) && character === '/')
            ) {
                result += ' ';
            }
        }

        pendingWhitespace = false;
        result += character;
    }

    return result;
}

// Matches quoted spans before identifiers, so escaped quotes and rule-like text
// inside literals are invisible to both the identifier scan and the pruner.
const quotedSpan = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g;

function scanIdentifiers(source) {
    const tokens = new RegExp(quotedSpan.source + '|([A-Za-z_][A-Za-z0-9_$]*)', 'g');
    return [...source.matchAll(tokens)].filter((token) => token[1]).map((token) => {
        const { 1: name, index: start } = token;
        const end = start + name.length;
        const prefix = start - 'function '.length;
        const bare = source[end] === '(' && source[start - 1] !== '.' && source[start - 1] !== '$';
        const declaration = bare && prefix >= 0 && source.startsWith('function ', prefix)
            && !isIdentifierCharacter(source[prefix - 1]) && source[prefix - 1] !== '.';
        return { name, start, end, bare, declaration };
    });
}

function shortenFirestoreRuleFunctionNames(rulesSource, reserved) {
    const tokens = scanIdentifiers(rulesSource);
    const counts = new Map(tokens.filter(({ declaration }) => declaration).map(({ name }) => [name, 0]));
    for (const { name, bare, declaration } of tokens) {
        if (bare && !declaration && counts.has(name)) counts.set(name, counts.get(name) + 1);
    }

    const replacements = new Map();
    let slot = 0;
    for (const [name] of [...counts].sort((a, b) => b[1] - a[1])) {
        let alias;
        do {
            alias = slot < 26 ? String.fromCharCode(65 + slot) : 'f' + (slot - 26).toString(36);
            slot += 1;
        } while (reserved.has(alias));
        replacements.set(name, alias);
    }

    let result = '';
    let cursor = 0;
    for (const { name, start, end, bare } of tokens) {
        if (!bare || !replacements.has(name)) continue;
        result += rulesSource.slice(cursor, start) + replacements.get(name);
        cursor = end;
    }
    return result + rulesSource.slice(cursor);
}

// Parameters and `let` names exist only inside their own function, so a shorter
// spelling can't change a decision. A name stays as it is when it is also a path
// segment or a type, or is read before its own `let` (then it means something from
// outside). A new name is never one that the function already uses for anything.
const typeNames = new Set(['bool', 'bytes', 'constraint', 'duration', 'float', 'int', 'latlng', 'list', 'map',
    'null', 'number', 'path', 'rules', 'set', 'string', 'timestamp']);

function functionEnd(source, bodyStart) {
    const braces = new RegExp(quotedSpan.source + '|[{}]', 'g');
    braces.lastIndex = bodyStart;
    let depth = 1;
    for (let token = braces.exec(source); token; token = braces.exec(source)) {
        if (token[0] === '{') depth += 1;
        if (token[0] === '}') depth -= 1;
        if (depth === 0) return braces.lastIndex;
    }
    throw new Error('Unclosed function body in Firestore rules.');
}

function shortenLocalNamesInFunction(source) {
    const tokens = scanIdentifiers(source).filter(({ start }) => source[start - 1] !== '.');
    const [, parameters] = source.match(/^function [\w$]+\(([^)]*)\)/);
    const locals = new Map(parameters.split(',').filter(Boolean).map((name) => [name, 0]));
    const seen = new Set();
    for (const { name, start } of tokens) {
        const declared = /(?:^|[^\w$.])let $/.test(source.slice(Math.max(0, start - 5), start));
        if (declared && !seen.has(name) && !locals.has(name)) locals.set(name, 0);
        seen.add(name);
    }
    for (const { name, start, bare } of tokens) {
        if (locals.has(name)) locals.set(name, locals.get(name) + 1);
        if (bare || source[start - 1] === '/' || typeNames.has(name)) locals.delete(name);
    }

    const taken = new Set(tokens.map(({ name }) => name));
    const replacements = new Map();
    let slot = 0;
    for (const [name] of [...locals].sort((a, b) => b[1] - a[1])) {
        let alias;
        do {
            alias = (slot < 26 ? '' : 'v') + (10 + slot % 26).toString(36) + (slot < 52 ? '' : Math.floor(slot / 26));
            slot += 1;
        } while (taken.has(alias));
        if (alias.length < name.length) replacements.set(name, alias);
    }

    let result = '';
    let cursor = 0;
    for (const { name, start, end } of tokens) {
        if (!replacements.has(name)) continue;
        result += source.slice(cursor, start) + replacements.get(name);
        cursor = end;
    }
    return result + source.slice(cursor);
}

function shortenFirestoreRuleLocalNames(rulesSource) {
    let result = '';
    let cursor = 0;
    for (const { start, end, declaration } of scanIdentifiers(rulesSource)) {
        const functionStart = start - 'function '.length;
        if (!declaration || functionStart < cursor) continue;
        const functionStop = functionEnd(rulesSource, rulesSource.indexOf('{', end) + 1);
        result += rulesSource.slice(cursor, functionStart)
            + shortenLocalNamesInFunction(rulesSource.slice(functionStart, functionStop));
        cursor = functionStop;
    }
    return result + rulesSource.slice(cursor);
}

// An `allow <methods>: if false;` statement can never grant access: a request is
// allowed when any matching allow statement is true, and denied by default. Drop
// these no-ops from the deployed artifact only; the source keeps explicit denies
// for reviewers and tests. Matches only the exact minified statement form.
// Firestore rejects empty match bodies, so match blocks left without any
// declaration (which likewise grant nothing) are removed too, innermost first.
function dropNoOpDenyStatements(minified) {
    const literals = [];
    // A tab cannot occur in minified code outside a literal and cannot match
    // the whitespace-free paths in the empty-match pattern.
    let result = minified.replace(quotedSpan, (literal) => {
        literals.push(literal);
        return '\t';
    }).replace(/(?<=^|[{;}])allow [a-z]+(?:,[a-z]+)*:if false;/g, '');
    const emptyMatch = /match (?:\/(?:\{[^{}\s]*\}|[^/{};\s]+))+\{\}/g;
    let previous;
    do {
        previous = result;
        result = result.replace(emptyMatch, '');
    } while (result !== previous);
    let index = 0;
    return result.replace(/\t/g, () => literals[index++]);
}

export function prepareFirestoreRulesForRenaming(rulesSource) {
    return dropNoOpDenyStatements(minifyFirestoreRulesSource(rulesSource));
}

export function compactFirestoreRules(rulesSource) {
    const minified = minifyFirestoreRulesSource(rulesSource);
    const reserved = new Set(scanIdentifiers(minified).map(({ name }) => name));
    const named = shortenFirestoreRuleFunctionNames(dropNoOpDenyStatements(minified), reserved);
    return `${shortenFirestoreRuleLocalNames(named)}\n`;
}

function main() {
    const [inputPath, outputPath] = process.argv.slice(2);
    if (!inputPath || !outputPath) {
        throw new Error('Usage: node scripts/compact-firestore-rules.mjs <input> <output>');
    }

    writeFileSync(outputPath, compactFirestoreRules(readFileSync(inputPath, 'utf8')));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
