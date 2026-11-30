/**
 * #region moduleContract
 * @purpose Draw the memory state of one session, so a human reads the current slice, the profile,
 *   and the scopes of the session that owns the tab.
 * @scope The head line, the scope list, the slice, the status line, and the stylesheet. NOT: the
 *   slot registration, the transport, the console, and the page.
 * @invariants The tab takes its session id and its translate function from the slot props.
 * @invariants The tab renders the stylesheet in a `style` element, so the CSS leaves with the tab.
 * @invariants The tab shows no screen control. The page holds the screens of the console.
 * @keywords client, tab, view, memory, session, slice, profile, scope, status
 * #endregion moduleContract
 */

import type { Translate } from "@memlens/ui";
import { DEFAULT_ROUTE, Failure, StatusLine, useConsole } from "@memlens/ui";
import type { JSX } from "react";
import { useEffect, useState } from "react";
import { createSessionConsole, RETRY_MS, retryNeeded } from "./console.js";
import { CONSOLE_CSS } from "./styles.js";

// #region TYPE_MemoryViewProps
/**
 * @purpose Hold the two values that the slot inject gives the tab.
 */
export type MemoryViewProps = {
	readonly sessionId: string;
	readonly t: Translate;
	readonly title: string;
};
// #endregion TYPE_MemoryViewProps

// #region COMPONENT_MemoryView
/**
 * @purpose Draw the memory state of one session.
 * @invariants A session change remounts the console, so no state of the old session stays.
 */
export function MemoryView({
	sessionId,
	t,
	title,
}: MemoryViewProps): JSX.Element {
	return (
		<SessionState key={sessionId} sessionId={sessionId} t={t} title={title} />
	);
}
// #endregion COMPONENT_MemoryView

// #region COMPONENT_SessionState
/**
 * @purpose Hold one session console and draw its state.
 */
function SessionState({ sessionId, t, title }: MemoryViewProps): JSX.Element {
	const [api] = useState(() => createSessionConsole(sessionId, t));
	const state = useConsole(api);
	const unavailable = state.runtime?.store?.ready === false;
	const retry = retryNeeded(state);
	useEffect(() => {
		void api.call.restore(DEFAULT_ROUTE);
	}, [api]);
	useEffect(() => {
		if (!retry) return;
		const timer = setInterval(() => {
			void api.call.refresh();
		}, RETRY_MS);
		return () => clearInterval(timer);
	}, [api, retry]);
	const model = state.model;
	const profile = model?.profile || state.profile;
	const scopes = model?.scopes ?? [];
	const failure = state.loadError ? (
		<Failure api={api} text={state.loadError} />
	) : null;
	return (
		<div className="ml-console ml-session">
			<style>{CONSOLE_CSS}</style>
			<div className="ml-head">
				<span className="ml-title">{title}</span>
				<span className="ml-chip">
					<span className="ml-bar-title">{t("profile")}</span>
					<b>{profile || "—"}</b>
				</span>
			</div>
			{model ? (
				<>
					<div className="ml-scoperow">
						<span className="ml-bar-title">{t("scopes")}</span>
						<div className="ml-scopelist">
							{scopes.length ? (
								scopes.map((scope) => (
									<span
										key={scope.key}
										className={
											scope.key === state.scope
												? "ml-scope-tag on"
												: "ml-scope-tag"
										}
									>
										<span className="k">{scope.key}</span>
										<i>{scope.live}</i>
									</span>
								))
							) : (
								<span className="ml-muted">{t("noFrontier")}</span>
							)}
						</div>
					</div>
					<div className="ml-slice-head">
						<span>{t("slice")}</span>
						<span>
							{model.budgets
								? t("lines", {
										used: model.budgets.here.used,
										limit: model.budgets.here.limit,
									})
								: ""}
						</span>
					</div>
					<pre className="ml-slice">{model.text ?? ""}</pre>
				</>
			) : unavailable ? (
				<StatusLine
					text={`${t("store")}: ${state.runtime?.store?.error ?? ""}`}
					error={true}
				/>
			) : (
				(failure ?? <p className="ml-muted">{t("loading")}</p>)
			)}
			<StatusLine text={state.status.text} error={state.status.error} />
		</div>
	);
}
// #endregion COMPONENT_SessionState
