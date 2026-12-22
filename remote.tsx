// The repository and its remotes: Fetch, Pull (a fetch, then the offer to restack) and Push, which says for each
// bookmark what would change there and pushes only those ticked.

import { Button, Checkbox, Text } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { Run } from "./actions.tsx";
import type { Graph, Trunk, Unpushed } from "./contract.ts";
import styles from "./jj.module.css";
import { messages } from "./messages.ts";

export function RemoteButtons(props: {
	readonly busy: boolean;
	readonly pushing: boolean;
	readonly unpushed: number;
	readonly run: Run;
	readonly onPull: () => void;
	readonly onPush: () => void;
}) {
	const { t } = useMessages(messages);
	const { busy } = props;
	return (
		<span className={styles.remote}>
			<Button
				density="compact"
				disabled={busy}
				hierarchy="tertiary"
				onClick={() => void props.run({ kind: "fetch" })}
				title={t("fetchHint")}
			>
				{t("fetch")}
			</Button>
			<Button density="compact" disabled={busy} hierarchy="tertiary" onClick={props.onPull} title={t("pullHint")}>
				{t("pull")}
			</Button>
			<Button
				aria-expanded={props.pushing}
				density="compact"
				disabled={busy}
				hierarchy="tertiary"
				onClick={props.onPush}
			>
				{t("push")}
			</Button>
		</span>
	);
}

/** After a Pull: whether the work here stands on what came, and the offer to put it there. */
export function Restack(props: {
	readonly trunk: Trunk;
	readonly busy: boolean;
	readonly run: Run;
	readonly close: () => void;
}) {
	const { trunk, busy, run, close } = props;
	const { t } = useMessages(messages);
	const behind = trunk.missing > 0;
	return (
		<div className={styles.bar} data-jj-restack="">
			<Text>{behind ? t("restackAsk", trunk.name, trunk.missing) : t("upToDate", trunk.name)}</Text>
			<div className={styles.buttons}>
				{behind ? (
					<Button
						density="compact"
						disabled={busy}
						hierarchy="primary"
						onClick={() => void run({ kind: "restack", onto: trunk.commit }).then(close)}
					>
						{t("restackDo", trunk.own)}
					</Button>
				) : null}
				<Button density="compact" hierarchy="tertiary" onClick={close}>
					{t(behind ? "notNow" : "dismiss")}
				</Button>
			</div>
		</div>
	);
}

/** What takes something away from the remote: never ticked unasked, and warned of. */
const REMOVES = new Set<Unpushed["change"]>(["backward", "sideways", "delete"]);
/** What jj wouldn't push as it is. */
const STUCK = new Set<Unpushed["change"]>(["conflict", "untracked"]);

export function PushForm(props: {
	readonly graph: Graph;
	readonly busy: boolean;
	readonly run: Run;
	readonly close: () => void;
}) {
	const { graph, busy, run, close } = props;
	const { t } = useMessages(messages);
	const [picked, setPicked] = useState<string>();
	const [ticks, setTicks] = useState<Readonly<Record<string, boolean>>>({});
	const remote = graph.remotes.find((each) => each === (picked ?? "origin")) ?? graph.remotes[0] ?? "";
	const rows = graph.unpushed.filter((each) => each.remote === remote);
	// Unasked: what only adds commits to a bookmark the remote has.
	const ticked = (each: Unpushed) => !STUCK.has(each.change) && (ticks[each.name] ?? each.change === "forward");
	const chosen = rows.filter(ticked);
	const removes = chosen.some((each) => REMOVES.has(each.change));
	const words = ({ change, added, lost }: Unpushed) => {
		if (change === "add") return t("pushAdd");
		if (change === "forward") return t("pushForward", added);
		if (change === "sideways") return t("pushSideways", added, lost);
		if (change === "backward") return t("pushBackward", lost);
		if (change === "delete") return t("pushDelete");
		return t(change === "conflict" ? "pushConflict" : "pushUntracked");
	};
	return (
		<form
			className={styles.bar}
			data-jj-push=""
			onSubmit={(event) => {
				event.preventDefault();
				const bookmarks = chosen.map(({ name, commit }) => ({ name, commit }));
				void run({ kind: "push", remote, bookmarks }).then((done) => (done === "done" ? close() : undefined));
			}}
		>
			{graph.remotes.length === 1 ? null : (
				<select
					aria-label={t("pushTo")}
					className={styles.select}
					onChange={(event) => {
						setPicked(event.currentTarget.value);
						setTicks({});
					}}
					value={remote}
				>
					{graph.remotes.map((each) => (
						<option key={each}>{each}</option>
					))}
				</select>
			)}
			{rows.length === 0 ? <Text>{t("pushNothing", remote)}</Text> : null}
			<div className={styles.pushes}>
				{rows.map((each) => (
					// biome-ignore lint/a11y/noLabelWithoutControl: the checkbox in it is one.
					<label className={styles.push} data-stuck={STUCK.has(each.change) || undefined} key={each.name}>
						<Checkbox.Root
							checked={ticked(each)}
							disabled={busy || STUCK.has(each.change)}
							onCheckedChange={(on: boolean) => setTicks({ ...ticks, [each.name]: on })}
						>
							<Checkbox.Indicator />
						</Checkbox.Root>
						<span className={styles.bookmark}>{each.name}</span>
						<span className={styles.change} data-removes={REMOVES.has(each.change) || undefined}>
							{words(each)}
						</span>
					</label>
				))}
			</div>
			{removes ? <Text className={styles.warning}>{t("pushWarning")}</Text> : null}
			<div className={styles.buttons}>
				{rows.length === 0 ? null : (
					<Button
						density="compact"
						disabled={busy || chosen.length === 0}
						hierarchy="primary"
						semantic={removes ? "negative" : "neutral"}
						type="submit"
					>
						{t("pushDo", chosen.length, remote)}
					</Button>
				)}
				<Button density="compact" hierarchy="tertiary" onClick={close}>
					{t(rows.length === 0 ? "dismiss" : "cancel")}
				</Button>
			</div>
		</form>
	);
}
