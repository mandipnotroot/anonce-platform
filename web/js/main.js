// SPDX-License-Identifier: AGPL-3.0-only
// Entry point: the only place that registers window listeners and starts the
// first load.
import { bindPasswordToggles } from "./ui/components/forms.js";
import { warnBeforeUnload } from "./ui/components/recovery-phrase.js";
import { onHashChange, registerLoader } from "./ui/navigation.js";
import { load } from "./ui/router.js";

registerLoader(load);
window.addEventListener("beforeunload", warnBeforeUnload);
window.addEventListener("hashchange", onHashChange);
bindPasswordToggles();
load();
