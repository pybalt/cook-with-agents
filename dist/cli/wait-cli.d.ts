import type { GrillRunOptions } from "../types/types.js";
export declare function runWaitCommand(config: GrillRunOptions, resumeDish?: (options: GrillRunOptions) => Promise<number>): Promise<number>;
