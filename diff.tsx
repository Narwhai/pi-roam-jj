// A commit's files, each with its diff: read from the machine as its section opens, a few at a time.

import { Text } from "@earendil-works/elanor-react";
import {
	ChevronRightIcon,
	CodeLines,
	codeLanguage,
	ErrorLine,
	ExpandMoreIcon,
	type ShownLines,
	useCodeColors,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import type { ChangedFile } from "./contract.ts";
import styles from "./jj.module.css";
import { type RepoAccess, useLoad, useSlots } from "./load.ts";
import { messages } from "./messages.ts";
import { type LineRow, type Row, readPatch } from "./patch.ts";

/** Files opened unasked: the first ones, unless a file's change is long. */
const OPEN_FILES = 20;
const OPEN_LINES = 800;

export function Files({ access, commit }: FilesProps) {
	const { t } = useMessages(messages);
	const files = useLoad(commit, (key, ctx) => access.repo.files({ at: access.at, commit: key }, ctx));
	const slots = useSlots(4);
	if (files.kind === "loading") return <Text className={styles.note}>{t("loading")}</Text>;
	if (files.kind === "failed") return <ErrorLine text={files.error} />;
	const { value } = files;
	if (value.files.length === 0) return <Text className={styles.note}>{t("noFiles")}</Text>;
	const [added, removed] = [sum(value.files, "added"), sum(value.files, "removed")];
	return (
		<section className={styles.files} data-stale={files.stale || undefined}>
			<div className={styles.filesHead}>
				{t("files", value.files.length)} <Counts added={added} removed={removed} />
			</div>
			{value.files.map((file, index) => (
				<File
					access={access}
					commit={files.key}
					file={file}
					key={file.path}
					slots={slots}
					start={index < OPEN_FILES && file.added + file.removed <= OPEN_LINES}
				/>
			))}
			{value.cut ? <Text className={styles.note}>{t("filesCut")}</Text> : null}
		</section>
	);
}

export type FilesProps = {
	readonly access: RepoAccess;
	readonly commit: string;
};

const sum = (files: readonly ChangedFile[], key: "added" | "removed") =>
	files.reduce((total, file) => total + file[key], 0);

function Counts({ added, removed }: { added: number; removed: number }) {
	return (
		<span className={styles.counts}>
			{added > 0 ? <span data-sign="+">+{added}</span> : null}
			{removed > 0 ? <span data-sign="-">−{removed}</span> : null}
		</span>
	);
}

function File({
	access,
	commit,
	file,
	start,
	slots,
}: FilesProps & { readonly file: ChangedFile; readonly start: boolean; readonly slots: ReturnType<typeof useSlots> }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(start);
	const { path, previous } = file;
	const patch = useLoad(open ? commit : undefined, (key, ctx) =>
		slots(() => access.repo.patch({ at: access.at, commit: key, path, ...(previous ? { previous } : {}) }, ctx)),
	);
	return (
		<article className={styles.file} data-jj-file={path}>
			<button aria-expanded={open} className={styles.fileHead} onClick={() => setOpen(!open)} type="button">
				<span aria-hidden="true" className={styles.chevron}>
					{open ? <ExpandMoreIcon /> : <ChevronRightIcon />}
				</span>
				<span className={styles.status} data-status={file.status}>
					{file.status}
				</span>
				<span className={styles.path}>{path}</span>
				{previous === undefined ? null : <span className={styles.previous}>{t("renamedFrom", previous)}</span>}
				<Counts added={file.added} removed={file.removed} />
			</button>
			{!open ? null : patch.kind === "loading" ? (
				<Text className={styles.note}>{t("loading")}</Text>
			) : patch.kind === "failed" ? (
				<ErrorLine text={patch.error} />
			) : (
				<>
					<Diff language={codeLanguage(path)} text={patch.value.text} />
					{patch.value.cut ? <Text className={styles.note}>{t("patchCut")}</Text> : null}
				</>
			)}
		</article>
	);
}

const NO_COLORS = { from: 0, lines: [] };

function Diff({ text, language }: { readonly text: string; readonly language: string | undefined }) {
	const { t } = useMessages(messages);
	const patch = useMemo(() => readPatch(text), [text]);
	const { rows } = patch;
	const [shown, setShown] = useState<ShownLines>();
	const old = useCodeColors(patch.old, language, sideShown(rows, "old", shown));
	const fresh = useCodeColors(patch.new, language, sideShown(rows, "new", shown));
	const blank = useMemo(() => new Array<string>(rows.length).fill(""), [rows]);
	const line = useCallback(
		(at: number): ReactNode => {
			const row = rows[at]!;
			if (row.kind === "hunk") return <div className={styles.hunk}>{row.text}</div>;
			const colors = row.sign === "-" ? old : fresh;
			return (
				<div className={styles.row} data-sign={row.sign}>
					<span className={styles.number}>{row.old}</span>
					<span className={styles.number}>{row.new}</span>
					<span className={styles.sign}>{row.sign}</span>
					<Code row={row} tokens={colors.lines[row.index - colors.from]} />
				</div>
			);
		},
		[rows, old, fresh],
	);
	if (rows.length === 0) return <Text className={styles.note}>{t(patch.binary ? "binary" : "noText")}</Text>;
	return (
		<div className={styles.diff} data-selectable="">
			<CodeLines colors={NO_COLORS} line={line} lines={blank} onShown={setShown} />
		</div>
	);
}

type Tokens = ReturnType<typeof useCodeColors>["lines"][number];

/** A line in its colors, cut again where its changed part starts and ends. */
function Code({ row, tokens }: { readonly row: LineRow; readonly tokens: Tokens | undefined }) {
	const [start, end] = row.mark ?? [0, 0];
	const parts: ReactNode[] = [];
	let at = 0;
	for (const token of tokens ?? [{ content: row.text, color: undefined }]) {
		const until = at + token.content.length;
		const cuts = [at, ...[start, end].filter((cut) => cut > at && cut < until), until];
		for (let index = 0; index + 1 < cuts.length; index++) {
			const [from, to] = [cuts[index]!, cuts[index + 1]!];
			if (from === to) continue;
			const Tag = from >= start && to <= end ? "mark" : "span";
			parts.push(
				<Tag key={from} style={token.color === undefined ? undefined : { color: token.color }}>
					{row.text.slice(from, to)}
				</Tag>,
			);
		}
		at = until;
	}
	return <span className={styles.code}>{parts}</span>;
}

/** The lines of a side's code among the rows on screen. */
function sideShown(rows: readonly Row[], side: "old" | "new", shown: ShownLines | undefined): ShownLines | undefined {
	if (shown === undefined) return undefined;
	const places = rows
		.slice(shown.from, shown.to)
		.flatMap((row) => (row.kind === "line" && (row.sign === "-") === (side === "old") ? [row.index] : []));
	return places.length === 0 ? { from: 0, to: 0 } : { from: places[0]!, to: places.at(-1)! + 1 };
}
