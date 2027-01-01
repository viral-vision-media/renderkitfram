import { ENGINE_CATALOGUE } from "@renderkitfram/core";

/** The gateway's version IS the engine's version. It is read from the engine catalogue, which CI keeps equal to the
 * Python engine's own version, so the sandbox bootstrap stamp, the health endpoints and the MCP server info can
 * never disagree with the engine a worker is asked to run. (Until 3.5.1 these were five hand-typed literals, and
 * the 3.5.0 release shipped a gateway that still asked sandboxes for the 3.4.0 engine.) */
export const ENGINE_VERSION: string = ENGINE_CATALOGUE.engineVersion;
export const SERVER_VERSION: string = ENGINE_CATALOGUE.engineVersion;
