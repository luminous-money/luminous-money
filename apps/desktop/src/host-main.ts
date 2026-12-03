/**
 * The host's entry (`dist/host-main.js`): the app's own executable as plain Node
 * (`ELECTRON_RUN_AS_NODE`, client.ts), with no Chromium of its own: it only runs the stack.
 */
import { runHost } from "./host.js";

void runHost();
