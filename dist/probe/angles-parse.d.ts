import type { ForagerSpec } from "../types/probe.js";
export type AngleAdjustmentKind = "injected-web" | "dropped-burner" | "clamped-iterations" | "truncated-foragers";
export interface AngleAdjustment {
    kind: AngleAdjustmentKind;
    angleId?: string;
    detail: string;
}
export interface AngleLimits {
    maxForagers: number;
    maxBurners: number;
    maxBurnerIterations: number;
}
export interface ValidateAnglesResult {
    specs: ForagerSpec[];
    adjustments: AngleAdjustment[];
}
export interface EnsureWebAngleResult {
    specs: ForagerSpec[];
    adjustments: AngleAdjustment[];
}
export declare class AnglesValidationError extends Error {
    readonly angleId: string;
    constructor(angleId: string, reason: string);
}
export declare function parseAngles(markdown: string): ForagerSpec[];
export declare function validateAngles(specs: ForagerSpec[], limits: AngleLimits): ValidateAnglesResult;
export declare function truncateBriefForWeb(brief: string): string;
export declare function ensureWebAngle(specs: ForagerSpec[], brief: string): EnsureWebAngleResult;
