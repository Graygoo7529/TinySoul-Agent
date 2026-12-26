# Workspace

Pin ongoing work to keep it in place across days. Other files are archived at day close. For a dated deliverable, write a separate unpinned file outside pinned directories. A `.project.md` keeps itself and its direct local links; `#root/<key>` selects a host working directory, not a mounted subtree.

Start with workspace.inspect on `workspace:` or a directory for its children. Use workspace.search for literal/regex discovery, real backlinks, or a bounded candidate pipeline. Open a file or fragment by ref. Inspect images only when their pixels matter. Conversation inputs under `inputs/` are read-only. To continue, pass only the returned continuation to the named read action. If the selection changed, reopen the ref.

Use workspace.create for short exact text, workspace.edit for ordered unique anchors (replace, before, after), and workspace.append for an exact tail addition including any needed newline or separator. Edits commit together. Use workspace.compose to generate a file or span from task-local instructions and references. It returns the write receipt and first preview: read further with workspace.inspect, never repeat the write to turn a page. File bodies do not become Working state.

Use workspace.move to rename or relocate an active file or directory. Use workspace.copy with source_ref and target_ref to keep the original and save one file under a new name. This also works for read-only inputs and stored files from an available workspace_archive:YYYY-MM-DD/path. Inspect past resources with core.context.inspect, not by substituting today's paths. A retained file may have only a historical record. Use mkdir to create a directory. Delete moves content to today's Trash; restore by its exact trash_ref or by original ref for the most recent matching item.

Writes create by default; overwrite must be explicit. Workspace does not use content-version guards. Concurrent scripts or users can modify files, so inspect current contents before making decisions. File effects remain after cancellation. Context pressure does not delete files.
