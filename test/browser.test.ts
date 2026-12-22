// The pane as a person uses it, on temporary jj repositories.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { withPane } from "./pane.ts";

it("shows the graph and a diff, and works on commits", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-jj-web-")));
	const repo = join(dir, "example");
	mkdirSync(repo);
	const jj = (...args: string[]) =>
		execFileSync("jj", ["--quiet", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	jj("git", "init", ".");
	writeFileSync(
		join(repo, "app.ts"),
		"export const size = 1;\n\nexport function area(width: number) {\n\treturn width;\n}\n",
	);
	jj("commit", "-m", "Add the app");
	writeFileSync(join(repo, "notes.md"), "# Notes\n");
	jj("commit", "-m", "Add notes");
	jj("bookmark", "create", "notes", "-r", "@-");
	jj("new", 'description("Add the app*")', "-m", "Square the area");
	writeFileSync(
		join(repo, "app.ts"),
		"export const size = 2;\n\nexport function area(width: number) {\n\treturn width * width;\n}\n",
	);
	jj("new", 'description("Square*")', 'description("Add notes*")', "-m", "Merge both");
	// Work done in a workspace of its own, from before the merge.
	const side = join(dir, "upgrade");
	jj("workspace", "add", side, "--name", "upgrade", "-r", 'description("Add notes*")');
	writeFileSync(join(side, "upgrade.txt"), "new\n");
	execFileSync("jj", ["--quiet", "describe", "-m", "Upgrade"], { cwd: side });
	jj("bookmark", "create", "main", "-r", "@");
	await withPane(dir, repo, async ({ page, pane, button, commit, shown, shot }) => {
		await shown("Merge both");
		await pane.getByText("No changes in this commit.").waitFor();
		await commit("Upgrade").click();
		await button("Move…").click();
		await pane.getByText("Moves 1 commit. Updates the files in workspace upgrade too.").waitFor();
		assert.match(
			await pane.getByLabel("Commit", { exact: true }).locator("option:checked").innerText(),
			/Merge both \(main\)/,
		);
		await shot("move");
		await button("Move").click();
		await button("Cancel").waitFor({ state: "detached" });
		const parentOf = (title: string) =>
			jj("log", "--no-graph", "-r", `description("${title}*")-`, "-T", "description.first_line()");
		assert.equal(parentOf("Upgrade"), "Merge both");
		assert.match(readFileSync(join(side, "app.ts"), "utf8"), /width \* width/);
		await shot("moved");

		// Then main catches up: the bookmark right below is the one offered.
		await button("Bookmarks…").click();
		assert.equal(await pane.getByLabel("Bookmark to move here").inputValue(), "main");
		await button("Move here").click();
		await commit("Upgrade").getByText("main", { exact: true }).waitFor();
		await shot("main");
		await button("Undo").click();
		await button("Undo").click();
		await commit("Merge both").getByText("main", { exact: true }).waitFor();

		// Dropped on a commit: asked in the form, then moved. Its other workspace's files go back too.
		await commit("Upgrade").dragTo(commit("Add notes"));
		await pane.getByText("Moves 1 commit.").waitFor();
		await shot("dropped");
		assert.equal(parentOf("Upgrade"), "Merge both");
		await button("Move").click();
		await button("Cancel").waitFor({ state: "detached" });
		assert.equal(parentOf("Upgrade"), "Add notes");

		await commit("Square the area").click();
		await pane.locator('[data-jj-file="app.ts"] mark', { hasText: "2" }).waitFor();
		await pane.locator('[data-jj-file="app.ts"] [data-sign="+"] span[style]').first().waitFor();
		await shot("wide");

		const description = pane.getByRole("textbox", { name: "Description" });
		await description.fill("Square the area\n\nIt was a line.");
		await description.press("Control+Enter");
		await button("Save description").waitFor({ state: "detached" });
		assert.equal(
			jj("log", "--no-graph", "-r", 'description("Square*")', "-T", "description"),
			"Square the area\n\nIt was a line.\n",
		);

		await button("Bookmarks…").click();
		await pane.getByRole("textbox", { name: "New bookmark here" }).fill("square");
		await button("Create").click();
		await commit("Square the area").getByText("square", { exact: true }).waitFor();
		await pane.getByLabel("Bookmark to move here").selectOption("notes");
		await button("Move here").click();
		await button("Move anyway").click();
		await commit("Square the area").getByText("notes", { exact: true }).waitFor();
		await shot("bookmarks");

		await button("Undo").click();
		await pane.getByText(/Undo “point bookmark/).waitFor();
		await button("Undo").click();
		await commit("Add notes").getByText("notes", { exact: true }).waitFor();

		await button("Bookmarks…").click();
		await button("Squash…").click();
		await shot("squash");
		await button("Squash").click();
		await shown("Add the app");
		await commit("Square the area").waitFor({ state: "detached" });
		assert.match(jj("file", "show", "-r", 'description("Add the app*")', "app.ts"), /width \* width/);

		await button("New").click();
		await shown("(no description set)");
		writeFileSync(join(repo, "late.txt"), "late\n");
		await button("Refresh").click();
		await pane.locator('[data-jj-file="late.txt"]').waitFor();
		assert.ok(await button("Undo").isDisabled());
		await button("Abandon…").click();
		await button("Abandon").click();
		await pane.locator('[data-jj-file="late.txt"]').waitFor({ state: "detached" });

		await page.setViewportSize({ width: 390, height: 800 });
		await commit("Add the app").click();
		await pane.locator('[data-jj-file="app.ts"]').waitFor();
		await shot("phone");
		assert.ok(await pane.evaluate((element) => element.scrollWidth <= element.clientWidth));
	});
});

it("finds a repository from a folder of them, and pulls, restacks and pushes", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-jj-web-")));
	const folder = join(dir, "repos");
	const ours = join(folder, "ours");
	mkdirSync(ours, { recursive: true });
	mkdirSync(join(folder, "other"));
	const jjIn =
		(cwd: string) =>
		(...args: string[]) =>
			execFileSync("jj", ["--quiet", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	const jj = jjIn(ours);
	const save = (root: string, name: string) => {
		writeFileSync(join(root, name), `${name}\n`);
		jjIn(root)("commit", "-m", name);
		jjIn(root)("bookmark", "set", "main", "-r", "@-");
	};
	jjIn(join(folder, "other"))("git", "init", ".");
	const origin = join(dir, "origin.git");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	jj("git", "init", ".");
	jj("git", "remote", "add", "origin", origin);
	save(ours, "First");
	jj("git", "push", "--bookmark", "main");
	const theirs = join(dir, "theirs");
	jjIn(dir)("git", "clone", origin, theirs);
	jjIn(theirs)("bookmark", "track", "main", "--remote", "origin");
	jjIn(theirs)("new", "main");
	save(theirs, "Theirs");
	jjIn(theirs)("git", "push", "--bookmark", "main");
	save(ours, "Ours");
	jj("bookmark", "create", "topic", "-r", "@-");
	jj("workspace", "add", join(folder, "ours-side"), "--name", "side");
	await withPane(dir, folder, async ({ page, pane, button, commit, shown, shot }) => {
		await pane.getByText("is in no jj repository").waitFor();
		await pane.locator('[data-jj-choice="ours"]').waitFor();
		assert.deepEqual(await pane.locator("[data-jj-choice]").allInnerTexts(), ["other", "ours", "ours-side"]);
		await shot("choices");
		await pane.locator('[data-jj-choice="ours"]').click();
		await commit("Ours").waitFor();

		// Kept for this conversation, over a reload; its own folder is a choice of the menu.
		await page.reload();
		await commit("Ours").waitFor();
		const menu = page.locator("[data-jj-repositories]");
		const name = (which: string) => pane.getByRole("button", { name: `Repository: ${which}`, exact: true });
		await name("ours").click();
		await menu.getByRole("menuitem", { name: "ours-side" }).waitFor();
		await shot("menu");
		await menu.getByRole("menuitem", { name: "other" }).click();
		await name("other").waitFor();
		await shown("(no description set)");
		assert.equal(await button("Fetch").count(), 0);
		await name("other").click();
		await menu.getByRole("menuitem", { name: "Browse…" }).click();
		await page.getByRole("dialog").waitFor();
		await shot("browse");
		await page.keyboard.press("Escape");
		await page.getByRole("dialog").waitFor({ state: "detached" });
		await name("other").click();
		await menu.getByRole("menuitem", { name: "This conversation's folder" }).click();
		await pane.locator('[data-jj-choice="ours"]').click();

		await button("Pull").click();
		await pane.locator("[data-jj-said]", { hasText: "main@origin [updated]" }).waitFor();
		await pane.getByText("main@origin has 1 commit your working copy isn't on.").waitFor();
		await shot("pull");
		await button("Restack 2 commits").click();
		await pane.locator("[data-jj-restack]").waitFor({ state: "detached" });
		await commit("Theirs").waitFor();
		assert.equal(jj("log", "--no-graph", "-r", "main-", "-T", "description.first_line()"), "Theirs");

		await button("Push…").click();
		const row = (bookmark: string) => pane.locator("[data-jj-push] label").filter({ hasText: bookmark });
		await row("main").getByText("1 new commit").waitFor();
		assert.ok(await row("main").getByRole("checkbox").isChecked());
		assert.ok(!(await row("topic").getByRole("checkbox").isChecked()));
		await shot("push");
		await button("Push 1 bookmark to origin").click();
		await pane.locator("[data-jj-said]", { hasText: "main [move forward" }).waitFor();
		const branches = () =>
			execFileSync("git", ["-C", origin, "log", "--all", "--format=%s %D"], { encoding: "utf8" });
		assert.match(branches(), /^Ours .*main/m);
		assert.doesNotMatch(branches(), /topic/);
		assert.ok(await button("Undo").isDisabled());

		await page.setViewportSize({ width: 390, height: 800 });
		await button("Push…").click();
		await row("topic").getByText("new on the remote").waitFor();
		await shot("push-phone");
		assert.ok(await pane.evaluate((element) => element.scrollWidth <= element.clientWidth));
	});
});
