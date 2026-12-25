# Workspace

Pin work that should carry into tomorrow. A `.project.md` file keeps itself and its direct local links; its `#root/<key>` selects a host working directory, not a mounted subtree. Inspect images only when their pixels matter.

Workspace files are daily resource facts. Start with workspace.inspect on `workspace:` or a directory for its children. Use workspace.search for literal/regex discovery, real backlinks, or a bounded candidate pipeline. Open a file or fragment by ref. To continue, pass only the returned continuation to the named read action. If the selection changed, reopen the ref.

Use workspace.create for short exact text, workspace.edit for ordered unique anchors (replace, before, after), and workspace.append for an exact tail addition including any needed newline or separator. Edits commit together. Use workspace.compose to generate a file or span from task-local instructions and references. It returns the write receipt and first preview: read further with workspace.inspect, never repeat the write to turn a page. File bodies do not become Working state.

Use move/mkdir to organize resources. Delete moves content to today's Trash; restore by its exact trash_ref or by original ref for the most recent matching item.

Writes create by default; overwrite must be explicit. Workspace does not use content-version guards. Concurrent scripts or users can modify files, so inspect current contents before making decisions. File effects remain after cancellation. Context pressure does not delete files.
