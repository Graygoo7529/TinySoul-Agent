# Workspace

Workspace files are daily resource facts. Start with workspace.inspect on `workspace:` or a directory for its children. Use workspace.search for literal/regex discovery, real backlinks, or a bounded candidate pipeline. Inspect a file or its line/heading fragment for current content; to continue pass the same ref (including its fragment) and the returned continuation. If the selection changed, read the ref fresh.

Use workspace.create for short exact text, workspace.edit for ordered unique anchors (replace, before, after), and workspace.append for an exact tail addition including any needed newline or separator. Edits commit together. Use workspace.compose to generate a whole file or a line/heading span from task-local instructions and references. Inspection enters Trace; file bodies do not become Working state.

Use move/mkdir to organize resources. Delete moves content to today's Trash; restore by its exact trash_ref or by original ref for the most recent matching item.

Writes create by default; overwrite must be explicit. Workspace does not use content-version guards. Concurrent scripts or users can modify files, so inspect current contents before making decisions. File effects remain after cancellation. Context pressure does not delete files.
