const KNOWN_SOURCES = new Set(["codebase", "web", "burner"]);
const DEFAULT_BURNER_ITERATIONS = 5;
const WEB_BRIEF_CHAR_LIMIT = 200;
const INJECTED_WEB_ANGLE_ID = "web-context";
const KEY_VALUE_LINE = /^([a-z][a-z0-9-]*):\s*(.*)$/;
export class AnglesValidationError extends Error {
    angleId;
    constructor(angleId, reason) {
        super(`angle ${angleId}: ${reason}`);
        this.name = "AnglesValidationError";
        this.angleId = angleId;
    }
}
function splitCommaList(value) {
    return value
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
}
function parsePositiveInteger(raw, field, angleId) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
        throw new AnglesValidationError(angleId, `${field} must be a positive integer`);
    }
    return parsed;
}
function parseAngleSection(id, rawSource, body) {
    const fields = new Map();
    for (const line of body.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed.length === 0) {
            continue;
        }
        const match = trimmed.match(KEY_VALUE_LINE);
        if (!match) {
            continue;
        }
        fields.set(match[1], match[2].trim());
    }
    const brief = fields.get("brief") ?? "";
    const source = rawSource.trim();
    if (source === "codebase") {
        const refsRaw = fields.get("refs");
        const spec = {
            id,
            source: "codebase",
            brief,
        };
        if (refsRaw !== undefined) {
            return { ...spec, refs: splitCommaList(refsRaw) };
        }
        return spec;
    }
    if (source === "web") {
        const queriesRaw = fields.get("queries");
        const spec = {
            id,
            source: "web",
            brief,
        };
        if (queriesRaw !== undefined) {
            return { ...spec, queries: splitCommaList(queriesRaw) };
        }
        return spec;
    }
    if (source === "burner") {
        const maxIterationsRaw = fields.get("max-iterations");
        const maxIterations = maxIterationsRaw === undefined
            ? DEFAULT_BURNER_ITERATIONS
            : parsePositiveInteger(maxIterationsRaw, "max-iterations", id);
        return {
            id,
            source: "burner",
            brief,
            hypothesis: fields.get("hypothesis") ?? "",
            test: fields.get("test") ?? "",
            maxIterations,
        };
    }
    return {
        id,
        source,
        brief,
    };
}
export function parseAngles(markdown) {
    const specs = [];
    const sections = markdown.split(/^##\s+/m).slice(1);
    for (const section of sections) {
        const lines = section.split(/\r?\n/);
        const headingLine = lines[0]?.trim() ?? "";
        const headingMatch = headingLine.match(/^(\S+)\s+\[([^\]]+)\]\s*$/);
        if (!headingMatch) {
            continue;
        }
        const id = headingMatch[1];
        const source = headingMatch[2];
        const body = lines.slice(1).join("\n");
        specs.push(parseAngleSection(id, source, body));
    }
    return specs;
}
function assertKnownSource(spec) {
    if (!KNOWN_SOURCES.has(spec.source)) {
        throw new AnglesValidationError(spec.id, `unknown source ${JSON.stringify(spec.source)}`);
    }
}
function assertNonEmptyBrief(spec) {
    if (spec.brief.trim().length === 0) {
        throw new AnglesValidationError(spec.id, "brief must not be empty");
    }
}
function assertBurnerFields(spec) {
    if (spec.source !== "burner") {
        return;
    }
    if (spec.hypothesis.trim().length === 0) {
        throw new AnglesValidationError(spec.id, "burner angle requires hypothesis");
    }
    if (spec.test.trim().length === 0) {
        throw new AnglesValidationError(spec.id, "burner angle requires test");
    }
}
function assertUniqueIds(specs) {
    const seen = new Set();
    for (const spec of specs) {
        if (seen.has(spec.id)) {
            throw new AnglesValidationError(spec.id, "duplicate angle id");
        }
        seen.add(spec.id);
    }
}
function clampBurnerIterations(specs, limits) {
    const adjustments = [];
    const normalized = specs.map((spec) => {
        if (spec.source !== "burner" || spec.maxIterations <= limits.maxBurnerIterations) {
            return spec;
        }
        adjustments.push({
            kind: "clamped-iterations",
            angleId: spec.id,
            detail: `max-iterations ${spec.maxIterations} clamped to ${limits.maxBurnerIterations}`,
        });
        return { ...spec, maxIterations: limits.maxBurnerIterations };
    });
    return { specs: normalized, adjustments };
}
function truncateForagers(specs, limits) {
    if (specs.length <= limits.maxForagers) {
        return { specs, adjustments: [] };
    }
    const kept = specs.slice(0, limits.maxForagers);
    const dropped = specs.slice(limits.maxForagers);
    const adjustments = dropped.map((spec) => ({
        kind: "truncated-foragers",
        angleId: spec.id,
        detail: `dropped ${spec.id} — forager ceiling ${limits.maxForagers}`,
    }));
    return { specs: kept, adjustments };
}
function dropExcessBurners(specs, limits) {
    const adjustments = [];
    let burnerCount = 0;
    const kept = [];
    for (const spec of specs) {
        if (spec.source !== "burner") {
            kept.push(spec);
            continue;
        }
        burnerCount += 1;
        if (burnerCount > limits.maxBurners) {
            adjustments.push({
                kind: "dropped-burner",
                angleId: spec.id,
                detail: `dropped ${spec.id} — burner ceiling ${limits.maxBurners}`,
            });
            continue;
        }
        kept.push(spec);
    }
    return { specs: kept, adjustments };
}
export function validateAngles(specs, limits) {
    assertUniqueIds(specs);
    for (const spec of specs) {
        assertKnownSource(spec);
        assertNonEmptyBrief(spec);
        assertBurnerFields(spec);
    }
    const clamped = clampBurnerIterations(specs, limits);
    const truncated = truncateForagers(clamped.specs, limits);
    const burned = dropExcessBurners(truncated.specs, limits);
    return {
        specs: burned.specs,
        adjustments: [...clamped.adjustments, ...truncated.adjustments, ...burned.adjustments],
    };
}
export function truncateBriefForWeb(brief) {
    const singleLine = brief.replace(/\s+/g, " ").trim();
    return singleLine.slice(0, WEB_BRIEF_CHAR_LIMIT);
}
export function ensureWebAngle(specs, brief) {
    if (specs.some((spec) => spec.source === "web")) {
        return { specs, adjustments: [] };
    }
    const injected = {
        id: INJECTED_WEB_ANGLE_ID,
        source: "web",
        brief: truncateBriefForWeb(brief),
    };
    return {
        specs: [...specs, injected],
        adjustments: [
            {
                kind: "injected-web",
                angleId: INJECTED_WEB_ANGLE_ID,
                detail: "injected mandatory web angle — chef omitted one",
            },
        ],
    };
}
//# sourceMappingURL=angles-parse.js.map