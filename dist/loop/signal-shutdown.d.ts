export type SignalHandlerState = "idle" | "shutting-down";
export type SignalHandlerAction = "graceful-shutdown" | "force-exit";
export declare function nextSignalAction(state: SignalHandlerState): {
    state: SignalHandlerState;
    action: SignalHandlerAction;
};
export interface SignalShutdownCallbacks {
    onGracefulShutdown: () => void | Promise<void>;
    onForceExit: () => never;
}
export declare function installSignalHandlers(callbacks: SignalShutdownCallbacks): () => void;
