/**
 * #region moduleContract
 * @purpose Give the client entry the service types of the harness Web page, so the client compiles
 *   against the same contracts that the host page runs.
 * @scope The client context type and the host declarations that build it: the slot service with its
 *   slot table, the locale service, and the Remote service.
 * NOT: the registration calls, the tab body, and the host service.
 * @invariants Each host import is a type-only import, so the client bundle carries no host code.
 * @invariants The dev packages pin the same harness version as the other dev packages, so an
 *   upgrade of the host shows each drift of the client at the type check.
 * @keywords client, context, slot, locale, service, remote, contract
 * #endregion moduleContract
 */

import type { Context } from "@deepseek-ai/cordis";

// Load the host declarations. Each module augments the cordis Context with its services, and the
// three slot packages declare the slot keys that the client registers into.
import type {} from "@deepseek-ai/dsh-api-gateway/client";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar/client";

// #region TYPE_ClientContext
/**
 * @purpose Name the context that the harness Web page gives the client entry: the cordis Context
 *   with the slot, locale, and Remote services of the host page.
 */
export type ClientContext = Context;
// #endregion TYPE_ClientContext
