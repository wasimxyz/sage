// Loaded with `node --import` ahead of the eve server, in a packaged app, in
// `eve dev`, and in the eval server. See workflow-guard.ts.

import { stopWithParent } from "./parent-watch.ts";
import { packagedChat } from "./sage.ts";
import { installWorkflowGuard } from "./workflow-guard.ts";

installWorkflowGuard();

// Sage starts packaged Chat itself. `eve dev` and the eval server have other
// parents, which stop them.
if (packagedChat()) {
  stopWithParent();
}
