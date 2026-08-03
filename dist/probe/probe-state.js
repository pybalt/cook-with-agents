import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { assertSafeSessionId, formatLogLine, harnessRoot, isSafeSessionId, } from "../kitchen/state.js";
import { redactSecrets } from "../kitchen/secrets.js";
const CURRENT_PROBE_POINTER = "CURRENT_PROBE";
const PROBES_DIR = "probes";
function pathEscapesRoot(root, target, allowEqual) {
    const rel = relative(resolve(root), resolve(target));
    if (!allowEqual && rel === "")
        return true;
    return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}
function assertPathInsideRoot(root, target) {
    if (pathEscapesRoot(root, target, false)) {
        throw new Error(`Path escapes probes root: ${target}`);
    }
}
function assertPathInsideProbe(probeDirPath, target) {
    if (pathEscapesRoot(probeDirPath, target, true)) {
        throw new Error(`Path escapes probe directory: ${target}`);
    }
}
export function probesRoot(config) {
    return join(harnessRoot(config), PROBES_DIR);
}
export function probeDir(config, probeId) {
    assertSafeSessionId(probeId);
    const root = resolve(probesRoot(config));
    const dir = resolve(root, probeId);
    assertPathInsideRoot(root, dir);
    return dir;
}
export function probePathFor(config, probeId, name) {
    const dir = probeDir(config, probeId);
    const target = resolve(dir, name);
    assertPathInsideProbe(dir, target);
    return target;
}
export function probeHarnessRelativePath(config, probeId, name) {
    return `${config.kitchenDir}/${PROBES_DIR}/${probeId}/${name}`;
}
function ensureProbeHarnessDir(config) {
    const root = harnessRoot(config);
    mkdirSync(root, { recursive: true });
    mkdirSync(probesRoot(config), { recursive: true });
    return root;
}
function currentProbePointerPath(config) {
    return join(harnessRoot(config), CURRENT_PROBE_POINTER);
}
function readCurrentProbeIdRaw(config) {
    const pointer = currentProbePointerPath(config);
    if (!existsSync(pointer))
        return null;
    const id = readFileSync(pointer, "utf8").trim();
    return id || null;
}
export function clearCurrentProbeId(config) {
    const pointer = currentProbePointerPath(config);
    if (existsSync(pointer))
        rmSync(pointer);
}
export function readCurrentProbeId(config) {
    const pointer = currentProbePointerPath(config);
    if (!existsSync(pointer))
        return null;
    const id = readFileSync(pointer, "utf8").trim();
    if (!id)
        return null;
    assertSafeSessionId(id);
    return id;
}
export function writeCurrentProbeId(config, probeId) {
    assertSafeSessionId(probeId);
    ensureProbeHarnessDir(config);
    writeFileSync(currentProbePointerPath(config), `${probeId}\n`);
}
function newProbeId() {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const suffix = randomBytes(2).toString("hex");
    return `${stamp}-${suffix}`;
}
export function listProbes(config) {
    const root = probesRoot(config);
    if (!existsSync(root))
        return [];
    return readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && isSafeSessionId(d.name))
        .map((d) => {
        const path = join(root, d.name);
        return {
            id: d.name,
            path,
            mtimeMs: statSync(path).mtimeMs,
        };
    })
        .sort((a, b) => a.mtimeMs - b.mtimeMs);
}
export function listProbeSummaries(config) {
    const currentId = readCurrentProbeId(config);
    return listProbes(config).map((entry) => {
        const sessionPath = join(entry.path, "session.json");
        let phase;
        let brief;
        if (existsSync(sessionPath)) {
            const state = JSON.parse(readFileSync(sessionPath, "utf8"));
            phase = state.phase;
            brief = state.brief;
        }
        return {
            id: entry.id,
            mtimeMs: entry.mtimeMs,
            phase,
            brief,
            isCurrent: entry.id === currentId,
        };
    });
}
export function pruneProbes(config, protectId) {
    if (protectId)
        assertSafeSessionId(protectId);
    ensureProbeHarnessDir(config);
    const now = Date.now();
    const ttlMs = config.sessionTtlDays * 24 * 60 * 60 * 1000;
    const deleted = [];
    const root = resolve(probesRoot(config));
    const protectedIds = new Set();
    if (protectId)
        protectedIds.add(protectId);
    const currentId = readCurrentProbeId(config);
    if (currentId)
        protectedIds.add(currentId);
    const isProtected = (id) => protectedIds.has(id);
    for (const entry of listProbes(config)) {
        if (isProtected(entry.id))
            continue;
        if (now - entry.mtimeMs <= ttlMs)
            continue;
        assertPathInsideRoot(root, entry.path);
        rmSync(entry.path, { recursive: true, force: true });
        deleted.push(entry.id);
    }
    let remaining = listProbes(config);
    while (remaining.length > config.maxSessions) {
        const victim = remaining.find((p) => !isProtected(p.id));
        if (!victim)
            break;
        assertPathInsideRoot(root, victim.path);
        rmSync(victim.path, { recursive: true, force: true });
        deleted.push(victim.id);
        remaining = listProbes(config);
    }
    const currentIdRaw = readCurrentProbeIdRaw(config);
    if (currentIdRaw && deleted.includes(currentIdRaw)) {
        clearCurrentProbeId(config);
    }
    return deleted;
}
export function loadProbeById(config, probeId) {
    assertSafeSessionId(probeId);
    const sessionPath = probePathFor(config, probeId, "session.json");
    if (!existsSync(sessionPath))
        return null;
    const state = JSON.parse(readFileSync(sessionPath, "utf8"));
    if (!state.probeId) {
        state.probeId = probeId;
    }
    else {
        assertSafeSessionId(state.probeId);
    }
    return state;
}
export function resolveProbeId(config, probeId) {
    if (probeId) {
        assertSafeSessionId(probeId);
        return probeId;
    }
    return readCurrentProbeId(config);
}
export function loadProbe(config) {
    const probeId = readCurrentProbeId(config);
    if (!probeId)
        return null;
    return loadProbeById(config, probeId);
}
function serializeProbeState(probe) {
    return JSON.stringify(probe, null, 2);
}
export function saveProbe(config, probe) {
    assertSafeSessionId(probe.probeId);
    ensureProbeHarnessDir(config);
    mkdirSync(probeDir(config, probe.probeId), { recursive: true });
    probe.updatedAt = new Date().toISOString();
    writeFileSync(probePathFor(config, probe.probeId, "session.json"), serializeProbeState(probe));
    writeCurrentProbeId(config, probe.probeId);
}
export function initProbe(config, brief) {
    ensureProbeHarnessDir(config);
    const probeId = newProbeId();
    const dir = probeDir(config, probeId);
    mkdirSync(dir, { recursive: true });
    mkdirSync(probePathFor(config, probeId, "findings"), { recursive: true });
    mkdirSync(probePathFor(config, probeId, "patches"), { recursive: true });
    const probe = {
        probeId,
        brief,
        phase: "plan-angles",
        sourceCheckoutPath: resolve(config.cwd),
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    writeFileSync(probePathFor(config, probeId, "BRIEF.md"), `# Brief\n\n${brief}\n`);
    saveProbe(config, probe);
    return probe;
}
export function logProbe(config, probe, message) {
    const safeMessage = redactSecrets(message, config.apiKey);
    const line = formatLogLine(safeMessage);
    const dir = probeDir(config, probe.probeId);
    if (!existsSync(dir))
        return;
    const logPath = probePathFor(config, probe.probeId, "run.log");
    const prev = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    writeFileSync(logPath, prev + line);
}
//# sourceMappingURL=probe-state.js.map