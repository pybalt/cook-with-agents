export interface CurrentStepBlock {
    stepId?: string;
    stepIndex?: number;
    heading: string;
    body: string;
}
export interface CurrentStepSection {
    present: boolean;
    raw: string;
    blocks: CurrentStepBlock[];
}
export type CurrentStepValidation = {
    ok: true;
} | {
    ok: false;
    reason: string;
    missing: string[];
    extra: string[];
};
export declare function parseCurrentStepSection(planMarkdown: string): CurrentStepSection;
export declare function listCurrentStepIds(planMarkdown: string): string[];
export declare function findCurrentStepScope(planMarkdown: string, stepId: string): string | undefined;
export declare function computeCurrentStepScopeHash(planMarkdown: string, waveStepIds: readonly string[]): string;
export declare function validateCurrentStepAgainstWave(planMarkdown: string, waveStepIds: readonly string[]): CurrentStepValidation;
