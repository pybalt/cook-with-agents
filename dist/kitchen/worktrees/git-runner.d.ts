export interface GitRunResult {
    exitCode: number;
    stdout: string;
    stderr: string;
}
export interface GitRunner {
    run(args: readonly string[], options: {
        cwd: string;
    }): GitRunResult;
}
export declare function createProcessGitRunner(): GitRunner;
export declare function runGitOrThrow(git: GitRunner, cwd: string, args: readonly string[]): GitRunResult;
export declare function runGitBestEffort(git: GitRunner, cwd: string, args: readonly string[]): GitRunResult;
