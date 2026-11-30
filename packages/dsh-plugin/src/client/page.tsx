/**
 * #region moduleContract
 * @purpose Draw the memory page of the harness window, so a human reads and changes the records of
 *   each profile of the base file with no session.
 * @scope The head line, the profile control, the scope control, the screen bar, the screen body,
 *   the record dialog, the status line, and the stylesheet. NOT: the slot registration, the
 *   transport, the store, and the session tab.
 * @invariants The page holds one console for the profiles of the base file, and the console starts
 *   on the default profile.
 * @invariants The body shows the screen only when the model is the payload of that screen, so a load
 *   shows no stale screen data.
 * @keywords client, page, panel, memory, profile, screen, scope, dialog, status
 * #endregion moduleContract
 */

import type { Table, Translate } from "@memlens/ui";
import {
	DEFAULT_ROUTE,
	Failure,
	NoteDialog,
	SCREEN_COMPONENTS,
	SCREENS,
	StatusLine,
	useConsole,
} from "@memlens/ui";
import type { JSX } from "react";
import { useEffect, useState } from "react";
import { createProfileConsole, RETRY_MS, retryNeeded } from "./console.js";
import { CONSOLE_CSS } from "./styles.js";

// #region TYPE_MemoryPageProps
/**
 * @purpose Hold the translate function of the page and its title.
 */
export type MemoryPageProps = {
	readonly t: Translate;
	readonly title: string;
};
// #endregion TYPE_MemoryPageProps

// #region COMPONENT_MemoryPage
/**
 * @purpose Hold one console of the base file profiles and draw its controls and its screen.
 */
export function MemoryPage({ t, title }: MemoryPageProps): JSX.Element {
	const [api] = useState(() => createProfileConsole(t));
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
	const Screen = SCREEN_COMPONENTS[state.screen];
	const scopes = model?.scopes ?? [];
	const selected = state.profile || model?.profile || "";
	const names = model?.profiles.length
		? model.profiles
		: [selected].filter(Boolean);
	const profile = names.includes(selected) ? selected : (names[0] ?? "");
	const selectedScope = scopes.some((item) => item.key === state.scope)
		? state.scope
		: (scopes[0]?.key ?? "");
	const failure = state.loadError ? (
		<Failure api={api} text={state.loadError} />
	) : null;
	return (
		<div className="ml-console ml-page">
			<style>{CONSOLE_CSS}</style>
			<div className="ml-head">
				<span className="ml-title">{title}</span>
				<label className="ml-field">
					<span className="ml-bar-title">{t("profile")}</span>
					<select
						value={profile}
						onChange={(event) => {
							void api.call.setProfile(event.target.value);
						}}
					>
						{names.map((name) => (
							<option key={name} value={name}>
								{name}
							</option>
						))}
					</select>
				</label>
				{scopes.length ? (
					<label className="ml-field ml-scope-field">
						<span className="ml-bar-title">{t("scopes")}</span>
						<select
							value={selectedScope}
							onChange={(event) => {
								void api.call.reset(event.target.value);
							}}
						>
							{scopes.map((scope) => (
								<option key={scope.key} value={scope.key}>
									{scope.key}
								</option>
							))}
						</select>
					</label>
				) : null}
				<span className="ml-hspacer" />
				<button
					type="button"
					className="ml-new"
					onClick={() => {
						api.call.newNote();
					}}
				>
					{t("newRecord")}
				</button>
			</div>
			<nav className="ml-bar" aria-label={t("screens")}>
				{SCREENS.map((screen, index) => (
					<button
						key={screen}
						type="button"
						className={screen === state.screen ? "ml-screen on" : "ml-screen"}
						aria-current={screen === state.screen ? "page" : undefined}
						onClick={() => {
							void api.call.navigate(screen);
						}}
					>
						{t(`nav${index}` as keyof Table)}
					</button>
				))}
			</nav>
			<div className="ml-body">
				{unavailable ? (
					<StatusLine
						text={`${t("store")}: ${state.runtime?.store?.error ?? ""}`}
						error={true}
					/>
				) : null}
				{failure ??
					(model && model.screen !== state.screen ? (
						<p className="ml-muted">{t("loading")}</p>
					) : (
						<Screen api={api} />
					))}
			</div>
			<StatusLine text={state.status.text} error={state.status.error} />
			<NoteDialog api={api} />
		</div>
	);
}
// #endregion COMPONENT_MemoryPage
