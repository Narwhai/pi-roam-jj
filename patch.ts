// One file's unified diff read into rows, and what changed inside a line that another replaced.

export type LineRow = {
	readonly kind: "line";
	readonly sign: " " | "+" | "-";
	readonly old: number | undefined;
	readonly new: number | undefined;
	readonly text: string;
	/** Its place in its side's code, colored as one text: the old side for a removed line, else the new. */
	readonly index: number;
	/** The part `[start, end)` that differs from the line it replaced or was replaced by. */
	readonly mark?: readonly [number, number];
};
export type Row = LineRow | { readonly kind: "hunk"; readonly text: string };

export type Patch = {
	readonly rows: readonly Row[];
	readonly old: string;
	readonly new: string;
	readonly binary: boolean;
};

export function readPatch(text: string): Patch {
	const rows: Row[] = [];
	const [before, after]: [string[], string[]] = [[], []];
	let oldNumber = 0;
	let newNumber = 0;
	let inside = false;
	for (const line of text.replace(/\n$/, "").split("\n")) {
		const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
		if (hunk !== null) {
			inside = true;
			oldNumber = Number(hunk[1]);
			newNumber = Number(hunk[2]);
			rows.push({ kind: "hunk", text: line });
			continue;
		}
		if (line.startsWith("diff --git ")) inside = false;
		if (!inside || line.startsWith("\\")) continue;
		const code = line.slice(1);
		if (line[0] === "-")
			rows.push({
				kind: "line",
				sign: "-",
				old: oldNumber++,
				new: undefined,
				text: code,
				index: before.push(code) - 1,
			});
		else if (line[0] === "+")
			rows.push({
				kind: "line",
				sign: "+",
				old: undefined,
				new: newNumber++,
				text: code,
				index: after.push(code) - 1,
			});
		else {
			before.push(code);
			rows.push({
				kind: "line",
				sign: " ",
				old: oldNumber++,
				new: newNumber++,
				text: code,
				index: after.push(code) - 1,
			});
		}
	}
	return {
		rows: marked(rows),
		old: before.join("\n"),
		new: after.join("\n"),
		binary: rows.length === 0 && /^(Binary files |GIT binary patch)/m.test(text),
	};
}

/** Marks removed and added lines that pair up: as many removed as added, one run right after the other. */
function marked(rows: readonly Row[]): Row[] {
	const found = [...rows];
	const run = (from: number, sign: string) => {
		let end = from;
		while (end < rows.length && (rows[end] as LineRow).sign === sign) end++;
		return end - from;
	};
	for (let at = 0; at < rows.length; ) {
		const removed = run(at, "-");
		const added = run(at + removed, "+");
		for (let pair = 0; removed === added && pair < removed; pair++) {
			const [before, after] = [found[at + pair] as LineRow, found[at + removed + pair] as LineRow];
			const marks = between(before.text, after.text);
			if (marks === undefined) continue;
			found[at + pair] = { ...before, mark: marks[0] };
			found[at + removed + pair] = { ...after, mark: marks[1] };
		}
		at += Math.max(1, removed + added);
	}
	return found;
}

type Span = readonly [number, number];

/** What stands between the text two lines start and end with alike; none when they share too little to tell. */
export function between(before: string, after: string): readonly [Span, Span] | undefined {
	const most = Math.min(before.length, after.length);
	let start = 0;
	while (start < most && before[start] === after[start]) start++;
	let end = 0;
	while (end < most - start && before.at(-1 - end) === after.at(-1 - end)) end++;
	const shared = before.slice(0, start).trim().length + before.slice(before.length - end).trim().length;
	if (shared * 3 < Math.max(before.trim().length, after.trim().length)) return undefined;
	return [
		[start, before.length - end],
		[start, after.length - end],
	];
}
