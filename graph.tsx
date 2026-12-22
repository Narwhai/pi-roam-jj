// The graph's lines, drawn from the characters jj draws it with, so the shape is always jj's own. Each character is a
// cell; a line stretches to its row's height and joins the one above and below.

import type { ReactNode } from "react";
import styles from "./jj.module.css";

const CELL = 9;
export const NODE_LINE = 22;
export const UNDER_LINE = 20;
export const EDGE_LINE = 16;

/** Where each character reaches: up, down, left, right. */
const REACH: Readonly<Record<string, string>> = {
	"│": "ud",
	"╷": "ud",
	"┆": "ud",
	"─": "lr",
	"├": "udr",
	"┤": "udl",
	"┬": "dlr",
	"┴": "ulr",
	"┼": "udlr",
	"╮": "ld",
	"╯": "lu",
	"╭": "rd",
	"╰": "ru",
};

const reaches = (line: string | undefined, column: number, way: "u" | "d") =>
	line !== undefined && (REACH[[...line][column] ?? ""]?.includes(way) ?? false);

/** One line's cells from `top`, `height` tall; a node joins `above` and `below` where they reach it. */
function cells(line: string, top: number, height: number, above?: string, below?: string): ReactNode[] {
	const middle = top + height / 2;
	return [...line].flatMap((character, column) => {
		if (character === " ") return [];
		const left = column * CELL;
		const x = left + CELL / 2;
		const key = `${top}:${column}`;
		const ways = REACH[character];
		if (ways === undefined) {
			const up = reaches(above, column, "d") ? `M${x} ${top}V${middle - 5}` : "";
			const down = reaches(below, column, "u") ? `M${x} ${middle + 5}V${top + height}` : "";
			return [<path className={styles.edge} d={up + down} key={`${key}:edge`} />, node(character, x, middle, key)];
		}
		const ends = {
			u: `${x} ${top}`,
			d: `${x} ${top + height}`,
			l: `${left} ${middle}`,
			r: `${left + CELL} ${middle}`,
		};
		// Two ways round a corner: one curve through the cell's middle.
		const d = /^[lr][ud]$/.test(ways)
			? `M${ends[ways[0] as "l"]}Q${x} ${middle} ${ends[ways[1] as "u"]}`
			: [...ways].map((way) => `M${x} ${middle}L${ends[way as "u"]}`).join("");
		return [<path className={styles.edge} d={d} data-dashed={character === "╷" || undefined} key={key} />];
	});
}

function node(character: string, x: number, y: number, key: string): ReactNode {
	switch (character) {
		case "@":
			return (
				<g className={styles.nodeCurrent} key={key}>
					<circle cx={x} cy={y} r={4.5} />
					<circle cx={x} cy={y} data-dot="" r={2} />
				</g>
			);
		case "◆":
			return <path className={styles.nodeImmutable} d={`M${x} ${y - 4.5}l4.5 4.5l-4.5 4.5l-4.5 -4.5z`} key={key} />;
		case "×":
			return <path className={styles.nodeConflict} d={`M${x - 3.5} ${y - 3.5}l7 7m0 -7l-7 7`} key={key} />;
		case "~":
			return <path className={styles.edge} d={`M${x - 4} ${y}q2 -4 4 0t4 0`} key={key} />;
		default:
			return <circle className={styles.node} cx={x} cy={y} key={key} r={4} />;
	}
}

function Lines({ columns, height, children }: { columns: number; height: number; children: ReactNode }) {
	return (
		<svg aria-hidden="true" className={styles.lines} height={height} width={columns * CELL}>
			{children}
		</svg>
	);
}

/** A commit's node and the line under it; `above`: the line drawn before. */
export function CommitLines(props: { graph: string; below: string; above: string | undefined; columns: number }) {
	return (
		<Lines columns={props.columns} height={NODE_LINE + UNDER_LINE}>
			{cells(props.graph, 0, NODE_LINE, props.above, props.below)}
			{cells(props.below, NODE_LINE, UNDER_LINE)}
		</Lines>
	);
}

export function EdgeLines({ graph, columns }: { graph: string; columns: number }) {
	return (
		<Lines columns={columns} height={EDGE_LINE}>
			{cells(graph, 0, EDGE_LINE)}
		</Lines>
	);
}
