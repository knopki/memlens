/**
 * #region moduleContract
 * @purpose State one failed screen read with its retry, so each host draws one failure from one
 *   component.
 * @scope The failure block. NOT: the status line, the screens, and the transport.
 * @invariants The retry reads the view of the current screen again.
 * @keywords failure, error, retry, reload, read
 * #endregion moduleContract
 */

import type { JSX } from "react";
import type { ConsoleApi } from "../model/console.js";
import { Button } from "./primitives.js";

export interface FailureProps {
	readonly api: ConsoleApi;
	readonly text: string;
}

// #region COMPONENT_Failure
/**
 * @purpose State the text of one failed screen read and offer its retry.
 * @invariants The retry reads the view of the current screen again.
 */
export function Failure({ api, text }: FailureProps): JSX.Element {
	return (
		<div className="failure">
			<p>{text}</p>
			<Button
				text={api.t("retry")}
				onClick={() => {
					void api.call.reload();
				}}
			/>
		</div>
	);
}
// #endregion COMPONENT_Failure
