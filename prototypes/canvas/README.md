# Try Canvas beside Pi

Canvas opens named `*.canvas.json` documents in the task root and under `artefacts/`. The module, Pi's native `workspace_canvas` tool, and this prototype CLI edit the same file. References are relative to the task, such as `example.canvas.json` or `artefacts/design/example.canvas.json`.

## Open Canvas in the current app

Use your usual The Workspace window and profile. Once the current build is loaded, open a scratch task so the experiment does not change a canvas you want to keep.

1. Click **Split side by side** and select **Open Canvas** in the empty zone. It is also available in **Add module**.
2. Click **New canvas**, enter `example`, check **Start with example** and click **Create canvas**. The module will not replace an existing file. Set a pan and zoom you can recognize after the update.
3. Ask Pi to run the commands below from the task directory. Replace the `app` path if your checkout is elsewhere. The target is the task's file, not the bundled example. During the delay, start dragging **API** and hold it until the canvas reports a change on disk.

   ```bash
   task_dir="$PWD"
   app="$HOME/Work/the-workspace/tasks/the-workspace-app-v2/the-workspace"
   (
     cd "$app" || exit
     p=prototypes/canvas
     sleep 8
     bash tools/run-with-node.sh node "$p/canvas.mjs" read "$task_dir" example.canvas.json &&
       bash tools/run-with-node.sh node "$p/canvas.mjs" add "$task_dir" example.canvas.json "$(<"$p/add-db.json")"
   )
   ```

   `read` prints nodes, their labels and properties, and relations, without coordinates. `add-db.json` adds PostgreSQL linked from the example API card. `add` generates and prints the new node's UUIDv7. Omit `node.id` and `edge.to`; supply the existing source node's UUID in `edge.from`. Dagre places the new branch relative to API; if its spot is occupied, the CLI moves only the new card below the cards in that column.
4. Release **API**. Autosave should retain your new position and show PostgreSQL and its relation at the coordinates Pi saved. Pan and zoom should stay as they were. Use **Fit diagram** only if PostgreSQL is offscreen; autosave does not fit or re-layout the diagram.
5. To test a conflict, ask Pi to make a delayed edit to the API card's `layout[uuid]` on disk. Drag **API** somewhere else while that edit lands. On release the alert should identify that UUID, the file should still have Pi's position, and your draft should stay visible. **Retry autosave** compares the draft with the latest file again without overriding a conflict. **Refresh from disk** offers to discard the draft explicitly. If both moves land at the same coordinates, there is no conflict.
6. Try several quick moves in a row or select multiple cards and use the arrow keys. Close and reopen the Canvas module and select the same document after the last move. Completed moves should survive without any extra action. **Auto-layout** also saves its result automatically.
7. To check a no-op, compare `shasum -a 256 example.canvas.json` before and after reopening, selecting cards without moving them, and panning or zooming. These actions do not save.
8. Open another Canvas in a separate zone and create or choose a different document. Verify edits in one don't touch the other and each selection returns when the task layout is restored.

## Add a standalone card

Use `add-node` on an empty or populated canvas. Pass `props.name` and optionally `labels` (default: `[]`). It prints the new UUIDv7 and creates no connections.

```bash
bash tools/run-with-node.sh node prototypes/canvas/canvas.mjs add-node "$task_dir" example.canvas.json '{"props":{"name":"deploy-service"}}'
```

## Edit relations from Pi

From the app checkout, pass the task directory and the intended document’s task-relative path separately. Use `read` to copy stable IDs, not display names. Each write accepts one JSON argument.

```bash
task_dir=/absolute/path/to/scratch-task
p=prototypes/canvas
bash tools/run-with-node.sh node "$p/canvas.mjs" read "$task_dir" example.canvas.json
bash tools/run-with-node.sh node "$p/canvas.mjs" set-edge-description "$task_dir" example.canvas.json \
  '{"id":"web-to-api","description":"Pobiera dane przez HTTPS"}'
bash tools/run-with-node.sh node "$p/canvas.mjs" add-edge "$task_dir" example.canvas.json \
  '{"id":"api-to-web","from":"01a23c3b-348c-7b46-9400-e2397f738716","to":"01a23c3b-348c-7996-9611-9fe7ab5b8b0a","label":"NOTIFIES","description":"Powiadamia o zmianach"}'
```

`set-edge-description` changes only `props.description` on the edge with that ID. An identical description leaves the file byte for byte unchanged. `add-edge` requires a unique edge ID, two distinct existing node IDs and a nonblank label. The description is optional. Use the original `add` command above when you need to create a node and its incoming relation together.

To remove one relation, find its ID with `read`, then run:

```bash
bash tools/run-with-node.sh node "$p/canvas.mjs" delete-edge "$task_dir" example.canvas.json \
  '{"id":"web-to-api"}'
```

`delete-edge` leaves both cards, their positions, and all other edges intact, even parallel edges between the same cards. An unknown ID is an error and leaves the file unchanged. Relation commands do not run auto-layout.

## Delete a card from Pi

Use `read` to find the card's UUID and check its connections. For a card with no connections, pass only `id`. If the card has connections, the command reports how many and leaves the file unchanged unless you explicitly add `"cascade": true`.

This example removes the Web card and its connections from the scratch diagram:

```bash
bash tools/run-with-node.sh node "$p/canvas.mjs" delete-node "$task_dir" example.canvas.json \
  '{"id":"01a23c3b-348c-7996-9611-9fe7ab5b8b0a","cascade":true}'
```

Other cards, their positions, and their connections to each other stay intact.

## Move cards from Pi

Use `read` to identify cards by UUID and `read-layout` to get their saved `x` and `y` positions and the file revision. `move-nodes` accepts a map of absolute positions for just the cards you want to move. The coordinates refer to the top-left corner of each card, with `x` increasing rightward and `y` downward.

```bash
revision=$(bash tools/run-with-node.sh node "$p/canvas.mjs" read-layout "$task_dir" example.canvas.json | jq -er '.revision') || exit 1
id=01a23c3b-348c-7996-9611-9fe7ab5b8b0a
bash tools/run-with-node.sh node "$p/canvas.mjs" move-nodes "$task_dir" example.canvas.json \
  "$(jq -nc --arg revision "$revision" --arg id "$id" '{revision:$revision, positions:{($id):{x:320,y:480}}}')"
```

A move saves all supplied positions together and does not change connections or run auto-layout. If the file changed since `read-layout`, read the new positions and recompute the move before retrying.

## Style a node or edge from Pi

```bash
bash tools/run-with-node.sh node "$p/canvas.mjs" set-style "$task_dir" example.canvas.json \
  '{"target":"node","id":"01a23c3b-348c-7b46-9400-e2397f738716","style":{"fill":"green","stroke":"teal","width":2}}'
bash tools/run-with-node.sh node "$p/canvas.mjs" set-style "$task_dir" example.canvas.json \
  '{"target":"edge","id":"web-to-api","style":{"stroke":"blue"}}'
```

`set-style` patches only the supplied fields; `"style":{}` resets the selected item to its defaults. `fill` colors the card or edge caption; `stroke` and `width` control the card border or connecting line. Colors: `slate`, `red`, `orange`, `amber`, `green`, `teal`, `blue`, `violet`, `pink`. Width: `1`, `2`, or `4`. Both themes use the same names. Like other CLI writes, this command uses the shared lock and revision check.

## What the prototype does not do

The app merges only positions; it does not offer general collaborative editing or Git diff integration. Autosave writes at the end of a drag, not on every frame. It serializes completed moves and merges them against the latest file, using the positions the user actually edited from. A conflict rejects that whole batch. A failed draft survives closing the module or task tab, but is kept only in memory until you retry or discard it.

The app and CLI share a write lock and check the file revision. If another write wins after the merge read but before saving, autosave stops and keeps the draft; **Retry autosave** compares it with the newer file. An editor that ignores the lock can still race with a save. If an interrupted write leaves a sibling `*.canvas.json.lock` file, remove it only once no writer is running for that document.

## Run the focused tests

From the checkout with dependencies installed:

```sh
bash tools/run-with-node.sh node --test prototypes/canvas/{cli,diagram}.test.mjs
bash tools/run-with-node.sh ./node_modules/.bin/tsx --test src/backend/task-canvas.test.ts src/backend/task-watcher.test.ts src/client/workspace/canvas-sync.test.ts
```

These tests do not launch Electron. Run the UI steps above in your usual app window to check dragging, selection, zoom, and fit.
