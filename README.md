# Rendered Note Diff

Compare two versions of a note side by side, rendered the way Reading view shows them, so you can see what really changed in tables, lists and formatted text.

![Demo](assets/demo.gif)

- **Rendered, block-aligned view**: both versions are rendered as Markdown, and matching blocks (paragraphs, headings, lists, tables, code blocks, quotes) sit next to each other.
- **Word-level highlights**: removed words are struck through in red on the left, added words are green on the right. When a change is too fragmented to read word by word, the whole cell or line is marked instead.
- **Tables line up row by row**: added or removed rows get an empty placeholder row on the other side, so the two tables stay aligned.
- **Formatting-only changes are hidden**: re-padded table columns, longer separator dashes and similar whitespace changes are not counted as changes (turn on "Show formatting changes" to see them).
- **Per-block revert**: when the right side is the current file, revert a single block, a single table row, the checked blocks, or the whole note back to the left version.
- **Collapse unchanged blocks**, jump between changes with **N** / **P**, and open the comparison in a separate window for a second screen.
- Uses your theme and the note's `cssclasses`, so tables, callouts and diagrams look the same as in Reading view.

![Side-by-side comparison](assets/screenshot.png)

![Table rows aligned](assets/table-rows.png)

## Requirements

- Desktop only.
- Versions come from git: the note must be inside a git repository (the repository may be the vault itself or a folder linked into it), and `git` must be available on your `PATH`.

## Usage

Commands (Command palette), for the active note:

- **Compare current note with last commit**: last commit (left) vs the current file (right).
- **Compare current note with a commit…**: pick any commit that touched the note (renames are followed) and compare it with the current file.
- **Compare two versions of current note…**: enter two git revisions (commit hash, `HEAD~1`, branch name…); leave the second one empty to use the current file.

You can also right-click a note in the file explorer and choose **Compare with a commit…**, or use the compare button in the note header.

In the comparison window:

- Use the **Left** / **Right** drop-downs in the column headers to switch to another version without closing the window.
- **Collapse unchanged** hides unchanged blocks except two around each change; click a fold to expand it.
- **Fit wide content** shrinks wide tables and diagrams to the column width instead of scrolling them.
- When the right side is the current file: hover a changed block and click **↩** to revert it, hover a changed table row and click the **↩** in the left margin to revert only that row, or tick several blocks (Shift-click selects a range) and click **Revert selected**. Reverting edits the note right away and refuses to write if the note changed after the comparison was opened.
- Comparisons between two commits are read-only.

## Settings

- **Compare button in note header**: show or hide the compare button in each note's header (on by default).

## Data and privacy

The plugin reads versions with local `git log` and `git show` commands and never runs commands that change your repository (no commits, no checkouts). It only writes to a note when you click a revert button. It keeps no history of its own, stores only its setting in its `data.json`, and makes no network requests.

## Installation

From Obsidian: **Settings → Community plugins → Browse**, search for "Rendered Note Diff".

Manual: download `main.js`, `manifest.json` and `styles.css` from the latest release into `<vault>/.obsidian/plugins/rendered-note-diff/`, then enable the plugin.

## Development

`main.js` is generated: edit `diff.js` (the diff engine, plain functions with no dependencies) or `ui.js` (the Obsidian interface), then run `npm run build`. `npm test` builds and runs the engine tests in `test/`.

## License

[MIT](LICENSE)
