import assert from "node:assert/strict";
import { it } from "node:test";
import { between, readPatch } from "../patch.ts";

it("numbers lines on both sides, across hunks, and keeps code that looks like a diff's head", () => {
	const patch = readPatch(
		[
			"diff --git a/a.sql b/a.sql",
			"--- a/a.sql",
			"+++ b/a.sql",
			"@@ -1,2 +1,2 @@",
			"--- old comment",
			"+-- new comment",
			" select 1",
			"@@ -10,1 +10,2 @@ tail",
			" x",
			"+y",
			"\\ No newline at end of file",
			"",
		].join("\n"),
	);
	assert.deepEqual(
		patch.rows.map((row) =>
			row.kind === "hunk" ? "@@" : `${row.old ?? ""}|${row.new ?? ""}|${row.sign}${row.text}`,
		),
		["@@", "1||--- old comment", "|1|+-- new comment", "2|2| select 1", "@@", "10|10| x", "|11|+y"],
	);
	assert.equal(patch.old, "-- old comment\nselect 1\nx");
	assert.equal(patch.new, "-- new comment\nselect 1\nx\ny");
});

it("marks what changed inside a line, not a line written anew", () => {
	assert.deepEqual(between("const a = 1;", "const a = 20;"), [
		[10, 11],
		[10, 12],
	]);
	assert.equal(between("alpha", "something else"), undefined);
	assert.equal(readPatch("diff --git a/x b/x\nBinary files a/x and b/x differ\n").binary, true);
});
