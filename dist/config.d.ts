import type { GrillCommand, GrillRunOptions, ModelConfig } from "./types/types.js";
export declare function parseArgs(argv: string[]): {
    command: GrillCommand;
    spec: string;
    cwd: string;
    chef?: ModelConfig;
    cook?: ModelConfig;
    testCommands: string[];
    maxIterations?: number;
    resume: boolean;
    resumeSessionId?: string;
    force: boolean;
    dryRun: boolean;
    help: boolean;
};
export declare function parseTestCommandArgv(command: string): string[];
export declare function resolveTestCommands(input: {
    cliTestCommands?: string[];
    fileTestCommand?: string;
    fileTestCommands?: string[];
}): string[];
export declare function validateTestCommands(testCommands: string[]): void;
export declare function loadConfig(argv: string[]): GrillRunOptions & {
    help: boolean;
};
export declare function getHelpText(): string;
export declare function printHelp(): void;
