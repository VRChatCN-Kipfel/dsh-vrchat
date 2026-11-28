/**
 * The Host Typert manifest artifact, exported as `./typert`.
 *
 * WHY THIS IS ITS OWN FILE: `@deepseek-ai/dsh-typert-loader` discovers a plugin's
 * manifest by reading `package.json` `exports["./typert"]` and dynamically importing
 * that module — it does not scan `index.js`. So the manifest has to be reachable
 * through that key, and the module it points at must export `TYPERT`.
 *
 * Keeping it separate from `wire.js` matters for a second reason: the Client face
 * imports the descriptors too, and this file must never be pulled into a client bundle
 * (it is Host-only by contract, per `face: "host"`).
 */
import { HOST_MANIFEST } from "./lib/wire.js";

export const TYPERT = HOST_MANIFEST;
