export declare function assertSafeStepId(stepId: string): void;
export interface SessionWorktreeLayout {
    readonly sessionDir: string;
    readonly sessionId: string;
    readonly treesRoot: string;
    childPath(id: string): string;
    branchName(id: string): string;
    assertPathInsideSession(targetPath: string): void;
}
export declare function dishLayout(sessionDir: string, sessionId: string): SessionWorktreeLayout;
export declare function probeLayout(probeDir: string, probeId: string): SessionWorktreeLayout;
