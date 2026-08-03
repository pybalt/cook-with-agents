import { type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";
export declare function spawnCommandSync(command: string, args: string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string>;
