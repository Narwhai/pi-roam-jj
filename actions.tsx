// What can be done to the commit shown: its description edited in place, the operations as buttons, and a form under
// them for those that ask something first.

import { Button, Input, Text, TextArea } from "@earendil-works/elanor-react";
import { EditIcon, LockIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type FormEvent, type ReactNode, useState } from "react";
import type { Commit, Operation, Target } from "./contract.ts";
import { ancestors, likely, likelyTo, type Move, moved } from "./family.ts";
import styles from "./jj.module.css";
import { messages } from "./messages.ts";
import { ChangeId } from "./pane.tsx";

/** Runs an operation, then shows `then`; answers how it went (a refusal is shown by the pane). */
export type Run = (operation: Operation, then?: Target | "working-copy") => Promise<"done" | "backwards" | "failed">;

type Props = {
	readonly commit: Commit;
	readonly commits: readonly Commit[];
	readonly bookmarks: readonly string[];
	readonly busy: boolean;
	readonly run: Run;
	/** Where the commit was dropped, to be confirmed in the form. */
	readonly dropped: Dropped | undefined;
};

/** A commit dropped on another, or beside it. */
export type Dropped = { readonly commit: string; readonly to: string; readonly place: Move["place"] };

const targetOf = (commit: Commit): Target => ({ change: commit.change, commit: commit.commit });

export function Actions(props: Props) {
	const { commit, busy, run } = props;
	const { t } = useMessages(messages);
	const [form, setForm] = useState<"move" | "squash" | "abandon" | "bookmarks" | undefined>(
		props.dropped === undefined ? undefined : "move",
	);
	const target = targetOf(commit);
	const close = () => setForm(undefined);
	const toggle = (name: typeof form) => setForm(form === name ? undefined : name);
	const fixed = busy || commit.immutable;
	return (
		<section className={styles.actions}>
			<div className={styles.facts}>
				<ChangeId commit={commit} />
				<span className={styles.change}>{commit.commit.slice(0, 8)}</span>
				<span>{commit.author}</span>
				{commit.current ? <span>{t("workingCopy")}</span> : null}
				{commit.immutable ? (
					<span className={styles.locked}>
						<LockIcon /> {t("immutable")}
					</span>
				) : null}
			</div>
			<Description busy={busy} commit={commit} run={run} />
			<div className={styles.buttons}>
				<Button
					density="compact"
					disabled={busy}
					hierarchy="secondary"
					onClick={() => void run({ kind: "new", target }, "working-copy")}
					title={t("newHint")}
				>
					{t("new")}
				</Button>
				<Button
					density="compact"
					disabled={fixed || commit.current}
					hierarchy="secondary"
					iconStart={<EditIcon />}
					onClick={() => void run({ kind: "edit", target }, "working-copy")}
					title={t("editHint")}
				>
					{t("edit")}
				</Button>
				{(["move", "squash", "bookmarks", "abandon"] as const).map((name) => (
					<Button
						aria-expanded={form === name}
						density="compact"
						disabled={name === "bookmarks" ? busy : fixed}
						hierarchy="secondary"
						key={name}
						onClick={() => toggle(name)}
						semantic={name === "abandon" ? "negative" : "neutral"}
					>
						{t(name)}
					</Button>
				))}
			</div>
			{form === "move" && !commit.immutable ? <MoveForm {...props} close={close} /> : null}
			{form === "squash" && !commit.immutable ? <Squash {...props} close={close} /> : null}
			{form === "bookmarks" ? <Bookmarks {...props} /> : null}
			{form === "abandon" && !commit.immutable ? (
				<Ask
					busy={busy}
					close={close}
					label={t("abandonDo")}
					onYes={() => run({ kind: "abandon", target }, "working-copy")}
					text={t("abandonAsk", commit.prefix + commit.rest)}
				/>
			) : null}
		</section>
	);
}

function Description({ commit, busy, run }: Pick<Props, "commit" | "busy" | "run">) {
	const { t } = useMessages(messages);
	// What was typed, over the description it was typed on: a save over another one is refused.
	const [draft, setDraft] = useState<{ readonly was: string; readonly text: string }>();
	const said = commit.description.replace(/\n$/, "");
	if (commit.immutable)
		return (
			<div className={styles.said} data-selectable="">
				{said === "" ? t("noDescription") : said}
			</div>
		);
	const text = draft?.text ?? said;
	const dirty = text !== said;
	const save = async () => {
		if (!dirty || busy) return;
		const was = draft?.was ?? commit.description;
		const done = await run({ kind: "describe", target: targetOf(commit), was, message: text });
		// Kept after a refusal, now over the description shown next: the reader sees it before saving again.
		setDraft(done === "done" ? undefined : { was: commit.description, text });
	};
	return (
		<div className={styles.description}>
			<TextArea
				aria-label={t("description")}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						event.preventDefault();
						void save();
					}
				}}
				onValueChange={(value: string) => setDraft({ was: draft?.was ?? commit.description, text: value })}
				placeholder={t("noDescription")}
				rows={Math.min(10, Math.max(2, text.split("\n").length))}
				value={text}
			/>
			{dirty ? (
				<div className={styles.buttons}>
					<Button density="compact" disabled={busy} hierarchy="primary" onClick={() => void save()}>
						{t("describe")}
					</Button>
					<Button density="compact" hierarchy="tertiary" onClick={() => setDraft(undefined)}>
						{t("revert")}
					</Button>
					{draft !== undefined && draft.was !== commit.description ? (
						<span className={styles.said}>{said}</span>
					) : null}
				</div>
			) : null}
		</div>
	);
}

/** A question with its one answer. */
function Ask(props: {
	readonly text: string;
	readonly label: string;
	readonly busy: boolean;
	readonly onYes: () => Promise<unknown>;
	readonly close: () => void;
}) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.form}>
			<Text>{props.text}</Text>
			<div className={styles.buttons}>
				<Button
					density="compact"
					disabled={props.busy}
					onClick={() => void props.onYes().then(props.close)}
					semantic="negative"
				>
					{props.label}
				</Button>
				<Button density="compact" hierarchy="tertiary" onClick={props.close}>
					{t("cancel")}
				</Button>
			</div>
		</div>
	);
}

function Form({ onSubmit, children }: { readonly onSubmit: () => void; readonly children: ReactNode }) {
	return (
		<form
			className={styles.form}
			onSubmit={(event: FormEvent) => {
				event.preventDefault();
				onSubmit();
			}}
		>
			{children}
		</form>
	);
}

const nameOf = (commit: Commit, none: string) =>
	`${commit.prefix}${commit.rest} ${commit.description.split("\n")[0] || none}`;

function MoveForm({ commit, commits, busy, run, dropped, close }: Props & { readonly close: () => void }) {
	const { t } = useMessages(messages);
	const [pickedWhat, setWhat] = useState<Move["what"]>();
	const [place, setPlace] = useState<Move["place"]>(dropped?.place ?? "onto");
	const [pickedTo, setTo] = useState(dropped?.to);
	const rest = commits.filter((each) => each.commit !== commit.commit);
	const to = rest.find((each) => each.commit === pickedTo) ?? likelyTo(commits, commit.commit);
	if (to === undefined)
		return (
			<div className={styles.form}>
				<Text>{t("moveNowhere")}</Text>
			</div>
		);
	const what = pickedWhat ?? likely(commits, commit.commit, to.commit);
	const taken = moved(commits, commit.commit, what, to.commit);
	const workspaces = commits
		.filter((each) => taken.has(each.commit) && !each.current)
		.flatMap((each) => each.workspaces);
	return (
		<Form
			onSubmit={() =>
				void run({ kind: "move", target: targetOf(commit), what, place, to: targetOf(to) }, targetOf(commit)).then(
					(done) => (done === "done" ? close() : undefined),
				)
			}
		>
			<Choice
				label={t("moveWhat")}
				onPick={setWhat}
				options={{ branch: t("moveBranch"), descendants: t("moveDescendants"), one: t("moveOne") }}
				value={what}
			/>
			<Choice
				label={t("movePlace")}
				onPick={setPlace}
				options={{ onto: t("moveOnto"), after: t("moveAfter"), before: t("moveBefore") }}
				value={place}
			/>
			<label className={styles.field}>
				{t("moveTo")}
				<select
					aria-label={t("moveTo")}
					className={styles.select}
					onChange={(event) => setTo(event.currentTarget.value)}
					value={to.commit}
				>
					{rest.map((each) => (
						<option key={each.commit} value={each.commit}>
							{nameOf(each, t("noDescription"))}
							{each.bookmarks.length === 0 ? "" : ` (${each.bookmarks.map(({ name }) => name).join(", ")})`}
						</option>
					))}
				</select>
			</label>
			<Text className={styles.hint}>
				{t("moveCount", taken.size)}
				{workspaces.length === 0 ? "" : ` ${t("moveWorkspaces", workspaces.join(", "))}`}
			</Text>
			<div className={styles.buttons}>
				<Button density="compact" disabled={busy} hierarchy="primary" type="submit">
					{t("moveDo")}
				</Button>
				<Button density="compact" hierarchy="tertiary" onClick={close}>
					{t("cancel")}
				</Button>
			</div>
		</Form>
	);
}

/** One of a few, each with its label. */
function Choice<Key extends string>(props: {
	readonly label: string;
	readonly value: Key;
	readonly options: Readonly<Record<Key, string>>;
	readonly onPick: (key: Key) => void;
}) {
	return (
		<label className={styles.field}>
			{props.label}
			<select
				aria-label={props.label}
				className={styles.select}
				onChange={(event) => props.onPick(event.currentTarget.value as Key)}
				value={props.value}
			>
				{(Object.keys(props.options) as Key[]).map((key) => (
					<option key={key} value={key}>
						{props.options[key]}
					</option>
				))}
			</select>
		</label>
	);
}

function Squash({ commit, commits, busy, run, close }: Props & { readonly close: () => void }) {
	const { t } = useMessages(messages);
	const others = commits.filter((each) => !each.immutable && each.commit !== commit.commit);
	const parent = others.find((each) => commit.parents.includes(each.commit));
	const [picked, setPicked] = useState<string>();
	const [typed, setTyped] = useState<string>();
	const into = others.find((each) => each.commit === picked) ?? parent ?? others[0];
	if (into === undefined)
		return (
			<div className={styles.form}>
				<Text>{t("squashNowhere")}</Text>
			</div>
		);
	const both = [into, commit].map((each) => each.description.trim()).filter((each) => each !== "");
	const message = typed ?? both.join("\n\n");
	return (
		<Form
			onSubmit={() =>
				void run({ kind: "squash", target: targetOf(commit), into: targetOf(into), message }, targetOf(into)).then(
					(done) => (done === "done" ? close() : undefined),
				)
			}
		>
			<label className={styles.field}>
				{t("squashInto")}
				<select
					aria-label={t("squashInto")}
					className={styles.select}
					onChange={(event) => setPicked(event.currentTarget.value)}
					value={into.commit}
				>
					{others.map((each) => (
						<option key={each.commit} value={each.commit}>
							{nameOf(each, t("noDescription"))}
						</option>
					))}
				</select>
			</label>
			<div className={styles.field}>
				{t("squashMessage")}
				<TextArea
					aria-label={t("squashMessage")}
					onValueChange={(value: string) => setTyped(value)}
					rows={Math.min(8, Math.max(2, message.split("\n").length))}
					value={message}
				/>
			</div>
			<div className={styles.buttons}>
				<Button density="compact" disabled={busy} hierarchy="primary" type="submit">
					{t("squashDo")}
				</Button>
				<Button density="compact" hierarchy="tertiary" onClick={close}>
					{t("cancel")}
				</Button>
			</div>
		</Form>
	);
}

function Bookmarks({ commit, commits, bookmarks, busy, run }: Props) {
	const { t } = useMessages(messages);
	const target = targetOf(commit);
	const [name, setName] = useState("");
	const [picked, setPicked] = useState<string>();
	const [backwards, setBackwards] = useState<string>();
	const elsewhere = bookmarks.filter((each) => !commit.bookmarks.some((own) => own.name === each));
	// The one to bring up to a commit stacked on it: the nearest below, the graph listing newer commits first.
	const below = ancestors(commits, commit.commit);
	const behind = commits
		.filter((each) => below.has(each.commit) && each.commit !== commit.commit)
		.flatMap((each) => each.bookmarks.map(({ name }) => name));
	const moving = [picked, ...behind, ...elsewhere].find((each) => each !== undefined && elsewhere.includes(each));
	const move = async (which: string, anyway: boolean) => {
		const done = await run({ kind: "bookmark-move", target, name: which, backwards: anyway });
		setBackwards(done === "backwards" ? which : undefined);
	};
	return (
		<div className={styles.form}>
			{commit.bookmarks.map((each) => (
				<OwnBookmark busy={busy} key={each.name} name={each.name} run={run} />
			))}
			<form
				className={styles.line}
				onSubmit={(event) => {
					event.preventDefault();
					if (name.trim() === "") return;
					void run({ kind: "bookmark-create", target, name: name.trim() }).then((done) =>
						done === "done" ? setName("") : undefined,
					);
				}}
			>
				<Input
					aria-label={t("bookmarkNew")}
					onValueChange={(value: string) => setName(value)}
					placeholder={t("bookmarkNew")}
					value={name}
				/>
				<Button density="compact" disabled={busy || name.trim() === ""} hierarchy="secondary" type="submit">
					{t("create")}
				</Button>
			</form>
			{moving === undefined ? null : (
				<div className={styles.line}>
					<select
						aria-label={t("moveWhich")}
						className={styles.select}
						onChange={(event) => {
							setPicked(event.currentTarget.value);
							setBackwards(undefined);
						}}
						value={moving}
					>
						{elsewhere.map((each) => (
							<option key={each}>{each}</option>
						))}
					</select>
					<Button density="compact" disabled={busy} hierarchy="secondary" onClick={() => void move(moving, false)}>
						{t("moveHere")}
					</Button>
				</div>
			)}
			{backwards !== undefined && backwards === moving ? (
				<Ask
					busy={busy}
					close={() => setBackwards(undefined)}
					label={t("backwardsDo")}
					onYes={() => move(backwards, true)}
					text={t("backwardsAsk", backwards)}
				/>
			) : null}
		</div>
	);
}

function OwnBookmark({ name, busy, run }: { readonly name: string; readonly busy: boolean; readonly run: Run }) {
	const { t } = useMessages(messages);
	const [to, setTo] = useState<string>();
	const [removing, setRemoving] = useState(false);
	if (removing)
		return (
			<Ask
				busy={busy}
				close={() => setRemoving(false)}
				label={t("remove")}
				onYes={() => run({ kind: "bookmark-delete", name })}
				text={t("removeAsk", name)}
			/>
		);
	return (
		<form
			className={styles.line}
			onSubmit={(event) => {
				event.preventDefault();
				if (to === undefined || to.trim() === "" || to.trim() === name) return setTo(undefined);
				void run({ kind: "bookmark-rename", name, to: to.trim() });
			}}
		>
			{to === undefined ? (
				<span className={styles.bookmark}>{name}</span>
			) : (
				<Input
					aria-label={t("renameTo", name)}
					autoFocus
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.stopPropagation();
							setTo(undefined);
						}
					}}
					onValueChange={(value: string) => setTo(value)}
					value={to}
				/>
			)}
			<Button
				density="compact"
				disabled={busy}
				hierarchy="secondary"
				onClick={to === undefined ? () => setTo(name) : undefined}
				type={to === undefined ? "button" : "submit"}
			>
				{t("rename")}
			</Button>
			<Button
				density="compact"
				disabled={busy}
				hierarchy="tertiary"
				onClick={() => setRemoving(true)}
				semantic="negative"
			>
				{t("remove")}
			</Button>
		</form>
	);
}
