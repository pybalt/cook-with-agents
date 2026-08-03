import type { SessionState } from "../types/types.js";
export declare const REDACTED_SECRET = "[REDACTED]";
export declare function redactSecrets(text: string, envApiKey?: string): string;
export declare function serializeSessionState(session: SessionState): string;
