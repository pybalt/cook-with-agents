import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeSync, } from "node:fs";
import { join } from "node:path";
import { ensureHarnessDir, harnessRoot } from "./state.js";
const LOCK_FILE_NAME = "kitchen.lock";
export class LockHeldError extends Error {
    holderPid;
    constructor(holderPid) {
        super(holderPid != null
            ? `kitchen already has a service in progress (pid ${holderPid})`
            : "kitchen already has a service in progress");
        this.name = "LockHeldError";
        this.holderPid = holderPid;
    }
}
function lockFilePath(config) {
    return join(harnessRoot(config), LOCK_FILE_NAME);
}
function readLockPid(lockPath) {
    if (!existsSync(lockPath))
        return null;
    try {
        const raw = readFileSync(lockPath, "utf8").trim();
        const pid = Number.parseInt(raw, 10);
        return Number.isInteger(pid) && pid > 0 ? pid : null;
    }
    catch {
        return null;
    }
}
function isProcessAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        const code = err.code;
        if (code === "ESRCH")
            return false;
        if (code === "EPERM")
            return true;
        return false;
    }
}
function removeLockIfOwned(lockPath, pid) {
    if (!existsSync(lockPath))
        return;
    if (readLockPid(lockPath) !== pid)
        return;
    try {
        unlinkSync(lockPath);
    }
    catch {
        // ignore cleanup races
    }
}
function tryCreateLockExclusive(lockPath, pid) {
    try {
        const fd = openSync(lockPath, "wx");
        try {
            writeSync(fd, `${pid}\n`);
        }
        finally {
            closeSync(fd);
        }
        return true;
    }
    catch (err) {
        if (err.code === "EEXIST")
            return false;
        throw err;
    }
}
function assertNoLiveHolder(lockPath, ourPid) {
    const holderPid = readLockPid(lockPath);
    if (holderPid !== null && holderPid !== ourPid && isProcessAlive(holderPid)) {
        throw new LockHeldError(holderPid);
    }
}
function removeStaleLock(lockPath, ourPid) {
    if (!existsSync(lockPath))
        return;
    assertNoLiveHolder(lockPath, ourPid);
    try {
        unlinkSync(lockPath);
    }
    catch {
        assertNoLiveHolder(lockPath, ourPid);
    }
}
export function acquireHarnessLock(config) {
    ensureHarnessDir(config);
    const lockPath = lockFilePath(config);
    const ourPid = process.pid;
    if (existsSync(lockPath)) {
        assertNoLiveHolder(lockPath, ourPid);
        removeStaleLock(lockPath, ourPid);
    }
    if (!tryCreateLockExclusive(lockPath, ourPid)) {
        assertNoLiveHolder(lockPath, ourPid);
        removeStaleLock(lockPath, ourPid);
        if (!tryCreateLockExclusive(lockPath, ourPid)) {
            throw new LockHeldError(readLockPid(lockPath));
        }
    }
    return {
        release() {
            removeLockIfOwned(lockPath, ourPid);
        },
    };
}
//# sourceMappingURL=lock.js.map