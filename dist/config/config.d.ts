import type { GrillCommand, GrillRunOptions, ModelConfig, PlatingCourseSpec } from "../types/types.js";
export declare function parseArgs(argv: string[]): {
    command: GrillCommand;
    spec: string;
    cwd: string;
    chef?: ModelConfig;
    cook?: ModelConfig;
    forager?: ModelConfig;
    testCommands: string[];
    maxIterations?: number;
    maxParallelSteps?: number;
    maxForagers?: number;
    maxBurners?: number;
    briefFile?: string;
    resume: boolean;
    resumeSessionId?: string;
    dishId?: string;
    takeoverStale: boolean;
    statusKind?: "dish" | "probe";
    force: boolean;
    dryRun: boolean;
    help: boolean;
};
export declare function resolveInvestigateBrief(input: {
    positionalBrief?: string;
    briefFile?: string;
}): string;
export declare function parseTestCommandArgv(command: string): string[];
export declare function resolveTestCommands(input: {
    cliTestCommands?: string[];
    fileTestCommand?: string;
    fileTestCommands?: string[];
}): string[];
export declare function applyCliTestCommandsToPlatingCourses(platingCourses: PlatingCourseSpec[], cliTestCommands: string[]): PlatingCourseSpec[];
export declare function deriveTestCommandsFromPlatingCourses(platingCourses: readonly PlatingCourseSpec[]): string[];
export declare function resolvePlatingCourses(input: {
    cliTestCommands?: string[];
    filePlatingCourses?: PlatingCourseSpec[];
    fileTestCommand?: string;
    fileTestCommands?: string[];
}): PlatingCourseSpec[];
export declare function validatePlatingCourses(platingCourses: PlatingCourseSpec[]): void;
export declare function validateTestCommands(testCommands: string[]): void;
export declare function loadConfig(argv: string[]): GrillRunOptions & {
    help: boolean;
};
export declare function getHelpText(): string;
export declare function printHelp(): void;
