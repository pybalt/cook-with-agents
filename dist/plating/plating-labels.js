export function formatTasterLabel(brief) {
    const trimmed = brief.trim();
    if (trimmed.length <= 48) {
        return `taster: ${trimmed}`;
    }
    return `taster: ${trimmed.slice(0, 45)}…`;
}
export function labelForPlatingSpec(spec) {
    if (spec.kind === "command") {
        return spec.command;
    }
    if (spec.label?.trim()) {
        return spec.label.trim();
    }
    return formatTasterLabel(spec.brief);
}
export function platingCourseLabels(config) {
    return config.platingCourses.map(labelForPlatingSpec);
}
//# sourceMappingURL=plating-labels.js.map