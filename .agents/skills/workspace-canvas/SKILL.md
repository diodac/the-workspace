---
name: workspace-canvas
description: >-
  Inspect or edit an existing The Workspace task canvas using its shell CLI. Use for questions about cards and connections in a task diagram or requests such as „dodaj Redis do płótna”, „połącz te węzły” and „zmień kolor karty”. Not for creating React Canvas artifacts or developing the desktop editor.
---

# Workspace Canvas

1. Resolve the intended task directory from the task context. Use the named `*.canvas.json` directly in that directory. If no file is named, list the candidates there; ask if more than one fits. If none exists, ask the user to create one with **New Canvas**. Do not edit the bundled example instead.
2. Use `canvas.sh` beside this SKILL.md, not the current directory. It locates the app checkout and runs the existing CLI with its pinned Node. The desktop app does not need to be running. If the checkout, runtime or dependencies are missing, report that rather than writing JSON yourself.
3. Read first. Identify cards by name and labels, then use their actual UUIDs. If a name is ambiguous, ask. For a read-only question, stop here; for a write, target only the requested item. Re-read afterward to verify. On a conflict or busy lock, re-read before deciding whether the operation is still needed. Do not remove locks or blindly retry `add`.

Examples below assume Bash and `jq`; set `tool` to the absolute path of this skill's `canvas.sh`, `task` to the absolute task directory and `file` to the document basename. `cv` is a shell convenience, not an installed command.

```bash
cv() { bash "$tool" "$1" "$task" "$file" "${@:2}"; }
graph=$(cv read) || exit 1
```

**“Add deploy-service without connections.”** Use `add-node` for an isolated card, including the first card on an empty canvas. No placeholder node, description, edge or manual UI step is needed. If the card already exists, don't duplicate it.

```bash
id=$(cv add-node '{"props":{"name":"deploy-service"}}') || exit 1
cv read | jq -e --arg id "$id" '.nodes[] | select(.id == $id)'
```

**“Add Redis and connect API → Redis.”** Confirm there isn't already a matching node or edge. If Redis already exists, use `add-edge` between the existing IDs instead. For a new Redis card:

```bash
api=$(jq -er '[.nodes[] | select(.props.name == "API")] | select(length == 1) | .[0].id' <<<"$graph") || exit 1
redis=$(cv add "$(jq -nc --arg from "$api" '{node:{labels:["Cache"],props:{name:"Redis"}},edge:{id:"api-to-redis",from:$from,label:"CACHES",props:{}}}')") || exit 1
cv read | jq -e --arg id "$redis" '.nodes[] | select(.id == $id)'
```

`add` assigns and prints the new UUIDv7. Omit `node.id` and `edge.to`; supply a unique edge ID. `read` omits geometry. Neither adding nor styling a card requires auto-layout.

**“Give the existing Redis card a green background.”** Resolve its UUID from a fresh read, as above. Then:

```bash
cv set-style "$(jq -nc --arg id "$redis" '{target:"node",id:$id,style:{fill:"green"}}')" && cv read
```

**“Remove the arrow from API to Redis.”** Find the exact edge in `.edges` from a fresh `cv read`, using `from`, `to`, and `label` if needed. If several edges match, ask which to remove. Pass the edge's ID, not a node ID:

```bash
cv delete-edge '{"id":"api-to-redis"}' && cv read
```

The command keeps both cards, their positions and any other edges between them.

**“Delete Redis from the canvas.”** Resolve its UUID and inspect all incoming and outgoing edges with a fresh `cv read`. Use `cv delete-node "$(jq -nc --arg id "$redis" '{id:$id}')"` for an unconnected card. If the card has edges, include `cascade:true` in the JSON only when removing those edges is authorized too. Re-read to verify. Other cards and their positions stay unchanged.

**“Move Redis below API.”** Resolve the card IDs with `cv read`, then use `cv read-layout` for saved coordinates and the document revision. Compute the new absolute `x` and `y` (integers; `y` increases downward). Pass the revision and the positions of only the cards to move:

```bash
layout=$(cv read-layout) || exit 1
cv move-nodes "$(jq -nc --arg revision "$(jq -er '.revision' <<<"$layout")" --arg id "$redis" '{revision:$revision,positions:{($id):{x:320,y:480}}}')" && cv read-layout
```

If the revision is stale, re-read and recompute the move. For a visual check, use `workspace_canvas_screenshot` when available; it renders the saved diagram without changing the open view. If the full diagram is too dense, pass a group of `nodeIds` resolved with `cv read`, or a `region` in Canvas coordinates based on `cv read-layout`. Use only one of these framing options at a time.

Other supported writes: `add-edge` (`id`, `from`, `to`, `label`, optional `description`), `set-edge-description` (`id`, `description`), and `set-style` for edges as well as nodes. Do not promise GUI-only operations such as undo through this CLI. See the app checkout's `prototypes/canvas/README.md` for palette values and examples.
