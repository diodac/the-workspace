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

Other supported writes: `add-edge` (`id`, `from`, `to`, `label`, optional `description`), `set-edge-description` (`id`, `description`), and `set-style` for edges as well as nodes. Do not promise GUI-only operations such as undo through this CLI. See the app checkout's `prototypes/canvas/README.md` for palette values and examples.
