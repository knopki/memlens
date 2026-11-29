/**
 * #region moduleContract
 * @purpose Start the standalone console in the browser, so one bundle builds the console, the HTTP
 *   port, and the React shell of one host.
 * @scope The stored language and theme, the first state, the HTTP port, the console factory, the
 *   theme of the first paint, and the first restore. NOT: the shell, the screens, and the store.
 * @invariants The address decides the first place of a visit.
 * @invariants The stored language and theme survive a reload. A blocked storage gives the browser
 *   language and the system theme.
 * @dependencies USES API: react-dom
 * @keywords entry, standalone, bootstrap, console, port, restore
 * #endregion moduleContract
 */

import { createRoot } from "react-dom/client";
import type { Translate } from "../model/console.js";
import {
	LANG_KEY,
	languageOf,
	THEME_KEY,
	themeOf,
} from "../model/controller.js";
import { createConsole } from "../model/factory.js";
import { INITIAL_STATE } from "../model/state.js";
import { createLocalStorage } from "../model/storage.js";
import { createHttpPort } from "../model/transport.js";
import { readRoute } from "../route.js";
import { writeAddress } from "./address.js";
import { App } from "./app.js";
import { applyTheme } from "./theme.js";

const storage = createLocalStorage();

const lang = languageOf(storage.read(LANG_KEY, navigator.language));

const theme = themeOf(storage.read(THEME_KEY, "system"));

// The HTTP port states a broken answer in the language of the current state. The forwarder takes
// the text function of the built console, so the factory owns the store.
let text: Translate = () => "";

const api = createConsole({
	port: createHttpPort("/api", (key, values) => text(key, values)),
	initial: { ...INITIAL_STATE, lang, theme },
	readRoute: () => readRoute(location.search),
	storage,
	writeRoute: writeAddress,
});

text = api.t;

applyTheme(theme);

const root = document.getElementById("app");
if (!root) throw new Error("Console root is absent");
root.classList.add("ml-console");
createRoot(root).render(<App api={api} />);
void api.call.restore(readRoute(location.search));
