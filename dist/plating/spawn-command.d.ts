import { type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";
export declare const COMMAND_TIMEOUT_MS = 600000;
export declare function spawnCommandSync(command: string, args: string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string>;
