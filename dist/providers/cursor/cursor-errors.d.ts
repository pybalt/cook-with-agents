import { RecoverableSessionError } from "../../agents/errors.js";
export type ProviderErrorClass = "recoverable" | "fatal";
export declare function classifyProviderError(err: unknown): ProviderErrorClass;
export declare function isRecoverableCursorError(err: unknown): boolean;
export declare function toRecoverableSessionError(err: unknown): RecoverableSessionError;
export declare function toProviderStartupFatalError(err: unknown, role: string): Error;
export declare function toChefStartupFatalError(err: unknown): Error;
export declare function toCookResumeFatalError(err: unknown): Error;
export declare function toCookFatalError(err: unknown): Error;
