import { loadSessionById, resolveDishId, } from "../kitchen/state.js";
import { formatIntegrateConflictMessage, integrateParentIntoSourceCheckout, } from "../kitchen/integrate.js";
export function runIntegrateCommand(config) {
    const dishId = resolveDishId(config, config.dishId);
    if (!dishId) {
        console.error(`No dish id (provide dishId or set ${config.kitchenDir}/CURRENT)`);
        return 1;
    }
    const session = loadSessionById(config, dishId);
    if (!session) {
        console.error(`Dish not found or missing session.json: ${dishId}`);
        return 1;
    }
    const result = integrateParentIntoSourceCheckout(session);
    if (result.status === "success") {
        console.log(`Integrated parent branch into source checkout for dish ${dishId}`);
        return 0;
    }
    if (result.status === "conflict") {
        console.error(formatIntegrateConflictMessage(result));
        return 1;
    }
    console.error(result.message);
    if (result.dirtyPaths && result.dirtyPaths.length > 0) {
        console.error("Dirty paths:");
        for (const dirtyPath of result.dirtyPaths) {
            console.error(`  ${dirtyPath}`);
        }
    }
    return 1;
}
//# sourceMappingURL=integrate-cli.js.map