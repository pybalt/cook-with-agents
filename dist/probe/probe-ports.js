export function parseForageVerdict(text) {
    const matches = [...text.matchAll(/^\s*FORAGE:\s*(DONE|BLOCKED)\b/gim)];
    if (matches.length === 0)
        return null;
    return matches[matches.length - 1][1].toUpperCase();
}
//# sourceMappingURL=probe-ports.js.map