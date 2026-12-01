from __future__ import annotations

import json
from pathlib import Path

import pytest

from tinysoul.plugins.home import (
    AgentHomeContractError,
    AgentHomeEngine,
    AgentHomeEngineBuilder,
    AgentHomeIOError,
    AgentHomeInvariantError,
    AgentHomeRuntimeCopyRequired,
    AgentHomeSettings,
    HomeOverlayState,
)
from tinysoul.plugins.home.overlay import HomeOverlayManager

_SKILL_TEXT = (
    "---\n"
    "title: Refactor\n"
    "description: Apply the refactoring workflow.\n"
    "---\n\n"
    "# Refactor\n"
)


@pytest.mark.parametrize("case", ["missing", "deleted", "encoding"])
def test_resource_read_feedback_keeps_diagnostics_private(
    tmp_path: Path, case: str,
) -> None:
    home = _home(tmp_path)
    ref = "home:resource/skills/demo/scripts/run.py"
    path = home.layout.runtime_for_relative("skills/demo/scripts/run.py")
    if case != "missing":
        home.write_resource(ref, "print('ok')")
        if case == "deleted":
            home.delete_resource(ref)
        else:
            path.write_bytes(b"\xff")

    with pytest.raises(AgentHomeContractError) as raised:
        home.read_resource(ref)
    feedback = raised.value.feedback
    assert feedback and len(feedback) <= 240
    assert str(tmp_path) not in feedback and ref not in feedback
    if case == "encoding":
        assert "UTF-8" in feedback
        assert str(path) in str(raised.value)
    else:
        assert "Home" in feedback


def test_legacy_home_memory_path_and_link_are_rejected(tmp_path: Path) -> None:
    memory = tmp_path / "home" / "memory" / "2026" / "07" / "2026-07-11.md"
    memory.parent.mkdir(parents=True)
    memory.write_text("old memory", encoding="utf-8")
    with pytest.raises(AgentHomeInvariantError, match="cannot exist inside Agent Home"):
        _home(tmp_path)

    memory.unlink()
    home = _home(tmp_path)
    with pytest.raises(AgentHomeContractError, match="Unsupported Home"):
        home.parse_ref("home:top/memory/2026-07-11")
    with pytest.raises(AgentHomeContractError, match="Unsupported Home"):
        home.read_resource("home:resource/memory/2026/07/2026-07-11.md")


def test_home_overlay_mutations_survive_restart_without_touching_original(
    tmp_path: Path,
) -> None:
    source = tmp_path / "home" / "skills" / "refactor" / "references" / "check.md"
    source.parent.mkdir(parents=True)
    source.write_text("before", encoding="utf-8")
    home = _home(tmp_path)
    ref = "home:resource/skills/refactor/references/check.md"

    with pytest.raises(AgentHomeRuntimeCopyRequired):
        home.read_resource(ref)
    assert home.ensure_runtime_copy(home.parse_ref(ref)) is True
    copied = home.read_resource(ref)
    patched = home.patch_resource(
        ref,
        old_text="before",
        new_text="after",
        expected_digest=copied.digest,
    )
    created = home.write_resource(
        "home:resource/skills/refactor/references/new.md",
        "new resource",
    )

    assert patched.state is HomeOverlayState.MODIFIED
    assert created.state is HomeOverlayState.CREATED
    assert source.read_text(encoding="utf-8") == "before"

    restarted = _home(tmp_path)
    assert restarted.read_resource(ref).text == "after"
    assert (
        restarted.read_resource("home:resource/skills/refactor/references/new.md").text
        == "new resource"
    )

    deleted = restarted.delete_resource(
        ref,
        expected_digest=restarted.read_resource(ref).digest,
    )
    assert deleted.state is HomeOverlayState.DELETED
    with pytest.raises(AgentHomeContractError, match="deleted"):
        restarted.read_resource(ref)
    assert source.read_text(encoding="utf-8") == "before"

    manifest = json.loads(
        (tmp_path / "runtime" / "home" / ".tinysoul" / "home_overlay.json").read_text(
            encoding="utf-8"
        )
    )
    records = {item["relative_path"]: item for item in manifest["records"]}
    assert records["skills/refactor/references/check.md"]["state"] == "deleted"
    assert records["skills/refactor/references/new.md"]["mtime_ns"] > 0


def test_runtime_only_top_is_catalogued_across_restart_and_tombstone_hides_it(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)

    created = home.write_top(
        "home:top/agent/entity/tiny_soul",
        "runtime entity",
    )

    assert created.state is HomeOverlayState.CREATED
    assert "home:top/agent/entity/tiny_soul" in home.loadable_background_refs()
    assert home.read_top("home:top/agent/entity/tiny_soul") == "runtime entity"
    assert not (tmp_path / "home" / "agent" / "entity" / "tiny_soul.md").exists()

    restarted = _home(tmp_path)
    assert "home:top/agent/entity/tiny_soul" in restarted.loadable_background_refs()
    deleted = restarted.delete_top("home:top/agent/entity/tiny_soul")

    assert deleted.state is HomeOverlayState.DELETED
    assert "home:top/agent/entity/tiny_soul" not in restarted.loadable_background_refs()
    with pytest.raises(AgentHomeContractError, match="does not exist"):
        restarted.read_top("home:top/agent/entity/tiny_soul")


def test_top_tombstone_hides_actual_without_modifying_it(tmp_path: Path) -> None:
    source = tmp_path / "home" / "agent" / "obsolete.md"
    source.parent.mkdir(parents=True)
    source.write_text("actual reason", encoding="utf-8")
    home = _home(tmp_path)

    deleted = home.delete_top("home:top/agent/obsolete")

    assert deleted.state is HomeOverlayState.DELETED
    assert source.read_text(encoding="utf-8") == "actual reason"
    assert "home:top/agent/obsolete" not in home.loadable_background_refs()


def test_materialized_top_remains_effective_when_actual_changes_externally(
    tmp_path: Path,
) -> None:
    source = tmp_path / "home" / "agent" / "stable.md"
    source.parent.mkdir(parents=True)
    source.write_text("baseline", encoding="utf-8")
    home = _home(tmp_path)
    ref = home.parse_ref("home:top/agent/stable")
    assert home.ensure_runtime_copy(ref) is True

    source.write_text("external change", encoding="utf-8")

    assert home.read_top("home:top/agent/stable") == "baseline"
    assert "home:top/agent/stable" in home.loadable_background_refs()


def test_top_mutation_enforces_current_namespaces_core_and_link_rules(
    tmp_path: Path,
) -> None:
    core = tmp_path / "home" / "agent" / "AGENT.md"
    core.parent.mkdir(parents=True)
    core.write_text("core before", encoding="utf-8")
    home = _home(tmp_path)

    with pytest.raises(AgentHomeContractError, match="Unsupported Home"):
        home.write_top("home:top/what/missing_kind", "value")
    with pytest.raises(AgentHomeContractError, match="Unsupported Home"):
        home.write_top("home:top/why/old_reason", "value")
    with pytest.raises(AgentHomeContractError, match="one skill name segment"):
        home.write_top("home:top/skills/nested/invalid", _SKILL_TEXT)

    patched = home.patch_top(
        "home:top/agent/AGENT",
        old_text="core before",
        new_text="core after",
    )
    assert patched.state is HomeOverlayState.MODIFIED
    assert home.read_top("home:top/agent/AGENT") == "core after"
    assert core.read_text(encoding="utf-8") == "core before"
    with pytest.raises(AgentHomeContractError, match="cannot be deleted"):
        home.delete_top("home:top/agent/AGENT")
    with pytest.raises(AgentHomeContractError, match="Unsupported Home"):
        home.write_top("home:top/memory/2026-07-11", "changed", overwrite=True)


def test_agent_and_skill_top_namespaces_have_distinct_identities(
    tmp_path: Path,
) -> None:
    agent = tmp_path / "home" / "agent" / "duplicate.md"
    skill = tmp_path / "home" / "skills" / "duplicate" / "SKILL.md"
    agent.parent.mkdir(parents=True)
    skill.parent.mkdir(parents=True)
    agent.write_text("agent", encoding="utf-8")
    skill.write_text(_SKILL_TEXT, encoding="utf-8")
    home = _home(tmp_path)

    assert home.loadable_background_refs() == (
        "home:top/agent/duplicate",
        "home:top/skills/duplicate",
    )


def test_prompt_mounts_follow_action_catalog_and_mutate_only_runtime(
    tmp_path: Path,
) -> None:
    actual = tmp_path / "home" / "skills_domain" / "workspace" / "DOMAIN.md"
    actual.parent.mkdir(parents=True)
    actual.write_text("actual guidance", encoding="utf-8")
    home = _home(tmp_path)
    home.reconcile_prompt_mounts(
        domains=("workspace",),
        actions=(("workspace", "workspace.compose"),),
    )
    assert (
        home.ensure_runtime_copy(home.parse_ref("home:mount/domain/workspace")) is True
    )

    assert home.guidance_for_action("workspace", "workspace.compose") is None
    written = home.write_prompt_mount(
        "home:mount/action/workspace/compose",
        "runtime action guidance",
    )
    patched = home.patch_prompt_mount(
        "home:mount/action/workspace/compose",
        old_text="runtime action",
        new_text="updated action",
    )

    assert written.state is HomeOverlayState.CREATED
    assert patched.state is HomeOverlayState.CREATED
    assert home.guidance_for_action("workspace", "workspace.compose") == (
        "updated action guidance"
    )
    assert home.guidance_for_domain("workspace") == "actual guidance"
    assert actual.read_text(encoding="utf-8") == "actual guidance"
    with pytest.raises(AgentHomeContractError, match="not defined"):
        home.write_prompt_mount("home:mount/domain/session", "invalid")

    home.reconcile_prompt_mounts(domains=(), actions=())
    assert actual.read_text(encoding="utf-8") == "actual guidance"
    with pytest.raises(AgentHomeContractError, match="not defined"):
        home.guidance_for_domain("workspace")

    home.reconcile_prompt_mounts(
        domains=("workspace",),
        actions=(("workspace", "workspace.compose"),),
    )
    assert home.guidance_for_domain("workspace") == "actual guidance"


@pytest.mark.parametrize("state", ["actual", "modified", "created"])
def test_inactive_action_guidance_preserves_owner_content_across_rebinding(
    tmp_path, state
):
    ref = "home:mount/action/workspace/inspect"
    actual = tmp_path / "home/skills_action/workspace/inspect.md"
    actual.parent.mkdir(parents=True)
    if state != "created":
        actual.write_text("original", encoding="utf-8")
    home = _home(tmp_path)
    active = (("workspace", "workspace.inspect"),)
    home.reconcile_prompt_mounts(domains=("workspace",), actions=active)
    if state != "actual":
        home.write_prompt_mount(ref, "custom", overwrite=state == "modified")
    for restarted in (False, True):
        engine = _home(tmp_path) if restarted else home
        engine.reconcile_prompt_mounts(
            domains=("workspace",),
            actions=(),
            declared_actions=frozenset({"workspace.inspect"}),
        )
        with pytest.raises(AgentHomeContractError):
            engine.read_prompt_mount(ref)
        if state != "actual":
            assert engine.review_pending().pending
        engine.reconcile_prompt_mounts(domains=("workspace",), actions=active)
        engine.ensure_runtime_copy(engine.parse_ref(ref))
        assert engine.read_prompt_mount(ref) == (
            "original" if state == "actual" else "custom"
        )
    assert (
        not actual.exists()
        if state == "created"
        else actual.read_text(encoding="utf-8") == "original"
    )


def test_skill_memory_exists_only_in_general_how_runtime_package(
    tmp_path: Path,
) -> None:
    skill = tmp_path / "home" / "skills" / "refactor" / "SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text(_SKILL_TEXT, encoding="utf-8")
    home = _home(tmp_path)

    created = home.write_resource(
        "home:resource/skills/refactor/SKILL_MEMORY.md",
        "temporary feedback",
    )

    assert created.state is HomeOverlayState.CREATED
    assert home.read_resource("home:resource/skills/refactor/SKILL_MEMORY.md").text == (
        "temporary feedback"
    )
    assert not (skill.parent / "SKILL_MEMORY.md").exists()
    restarted = _home(tmp_path)
    assert restarted.read_resource(
        "home:resource/skills/refactor/SKILL_MEMORY.md"
    ).text == ("temporary feedback")

    for ref in (
        "home:resource/skills/missing/SKILL_MEMORY.md",
        "home:resource/skills/refactor/DOMAIN_MEMORY.md",
        "home:resource/agent/SKILL_MEMORY.md",
    ):
        with pytest.raises(AgentHomeContractError):
            home.write_resource(ref, "invalid")


def test_actual_home_rejects_runtime_only_skill_memory(tmp_path: Path) -> None:
    invalid = tmp_path / "home" / "skills" / "refactor" / "SKILL_MEMORY.md"
    invalid.parent.mkdir(parents=True)
    invalid.write_text("invalid actual memory", encoding="utf-8")

    with pytest.raises(AgentHomeInvariantError, match="actual Home"):
        _home(tmp_path)


def test_runtime_home_rejects_memory_overlay_content(tmp_path: Path) -> None:
    original = tmp_path / "home"
    original.mkdir()
    invalid = tmp_path / "runtime" / "home" / "memory" / "2026" / "07" / "2026-07-11.md"
    invalid.parent.mkdir(parents=True)
    invalid.write_text("invalid runtime memory", encoding="utf-8")

    with pytest.raises(AgentHomeInvariantError, match="runtime overlay"):
        _home(tmp_path)


@pytest.mark.parametrize(
    "ref",
    (
        "home:what/entity.md",
        "home:why/QA_rule.md",
        "home:resource/skills/refactor/SKILL.md",
        "home:resource/memory/old.md",
    ),
)
def test_home_overlay_rejects_top_level_and_memory_mutation(
    tmp_path: Path,
    ref: str,
) -> None:
    home = _home(tmp_path)

    with pytest.raises(AgentHomeContractError):
        home.write_resource(ref, "not allowed")


def test_home_operation_recovers_file_replaced_before_manifest_commit(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    original = tmp_path / "home"
    original.mkdir()
    runtime = tmp_path / "runtime" / "home"
    manager = HomeOverlayManager(original_root=original, runtime_root=runtime)
    manager.initialize()
    original_save = manager._store.save
    failed = False

    def fail_once(manifest) -> None:
        nonlocal failed
        if not failed:
            failed = True
            raise AgentHomeIOError("injected manifest failure")
        original_save(manifest)

    monkeypatch.setattr(manager._store, "save", fail_once)

    with pytest.raises(AgentHomeIOError, match="injected"):
        manager.write(
            "skills/refactor/references/recovered.md",
            "recover me",
            overwrite=False,
            expected_digest="",
        )

    target = runtime / "skills" / "refactor" / "references" / "recovered.md"
    assert target.read_text(encoding="utf-8") == "recover me"
    assert tuple((runtime / ".tinysoul" / "operations").iterdir())

    recovered = HomeOverlayManager(original_root=original, runtime_root=runtime)
    manifest = recovered.initialize()
    effective = recovered.effective("skills/refactor/references/recovered.md")

    assert effective is not None
    assert effective.state is HomeOverlayState.CREATED
    assert manifest.records[0].mtime_ns > 0
    assert not tuple((runtime / ".tinysoul" / "operations").iterdir())


def test_home_patch_enforces_complete_resource_write_limit(tmp_path: Path) -> None:
    original = tmp_path / "home"
    original.mkdir()
    home = AgentHomeEngineBuilder(
        AgentHomeSettings(
            original_root=original,
            runtime_root=tmp_path / "runtime" / "home",
            max_write_chars=8,
        )
    ).build()
    ref = "home:resource/skills/refactor/references/limited.md"
    home.write_resource(ref, "before")

    with pytest.raises(AgentHomeContractError, match="exceeds"):
        home.patch_resource(
            ref,
            old_text="before",
            new_text="much too long",
        )

    assert home.read_resource(ref).text == "before"


def _home(root: Path) -> AgentHomeEngine:
    original = root / "home"
    original.mkdir(parents=True, exist_ok=True)
    home = AgentHomeEngineBuilder(
        AgentHomeSettings(
            original_root=original,
            runtime_root=root / "runtime" / "home",
        )
    ).build()
    return home
