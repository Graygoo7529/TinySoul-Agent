from __future__ import annotations

import asyncio
import tomllib
from pathlib import Path

import pytest

from tinysoul.gateway.presentation import (
    BackdropMotion,
    BackdropStyle,
    ChromeStyle,
    ComponentStyle,
    InterfaceDocument,
    InterfaceLocale,
    InterfaceSettingsPatch,
    PresentationError,
    PresentationFailure,
    PresentationService,
    ProseFont,
    SansFont,
    ShortcutSettings,
    ShortcutSettingsPatch,
    ShortcutsDocument,
    ThemeMode,
)
from tinysoul.infra.config import ConfigFileToml


async def test_read_is_pure_and_save_creates_then_merges_current_file(
    tmp_path: Path,
) -> None:
    service = PresentationService(tmp_path)
    initial = await service.configuration("interface")
    assert not initial.exists
    assert not (tmp_path / "presentation").exists()
    await service.save_configuration(
        "interface", InterfaceSettingsPatch(theme=ThemeMode.DARK)
    )
    path = tmp_path / "presentation/configs/interface.toml"
    document = ConfigFileToml(path)
    document.set_value("font_size", 17)
    document.save()
    saved = await service.save_configuration(
        "interface", InterfaceSettingsPatch(reduced_motion=True)
    )
    assert isinstance(saved, InterfaceDocument)
    assert saved.exists
    assert saved.values.theme is ThemeMode.DARK
    assert saved.values.font_size == 17
    assert saved.values.reduced_motion
    assert tomllib.loads(path.read_text(encoding="utf-8")) == saved.values.to_json()
    assert (await PresentationService(tmp_path).configuration("interface")) == saved


async def test_locale_defaults_to_simplified_chinese_and_is_persisted(
    tmp_path: Path,
) -> None:
    service = PresentationService(tmp_path)
    initial = await service.configuration("interface")
    assert isinstance(initial, InterfaceDocument)
    assert initial.values.locale is InterfaceLocale.ZH_CN
    saved = await service.save_configuration(
        "interface", InterfaceSettingsPatch(locale=InterfaceLocale.EN_US)
    )
    assert isinstance(saved, InterfaceDocument)
    assert saved.values.locale is InterfaceLocale.EN_US
    assert tomllib.loads(
        (tmp_path / "presentation/configs/interface.toml").read_text(encoding="utf-8")
    )["locale"] == "en-US"


async def test_legacy_interface_file_without_locale_uses_default(tmp_path: Path) -> None:
    path = tmp_path / "presentation/configs/interface.toml"
    path.parent.mkdir(parents=True)
    path.write_text('theme = "light"\n', encoding="utf-8")
    document = await PresentationService(tmp_path).configuration("interface")
    assert isinstance(document, InterfaceDocument)
    assert document.values.locale is InterfaceLocale.ZH_CN
    assert document.values.theme is ThemeMode.LIGHT
    assert document.values.component_style is ComponentStyle.LUMINOUS
    assert document.values.backdrop is BackdropStyle.STARFIELD
    assert document.values.backdrop_motion is BackdropMotion.SUBTLE
    assert document.values.chrome_style is ChromeStyle.STARFIELD
    assert document.values.font_sans is SansFont.NOTO_SERIF
    assert document.values.font_prose is ProseFont.NOTO_SERIF
    assert document.values.font_size == 15
    assert document.values.code_font_size == 13
    assert document.values.line_height == 1.7
    assert document.values.paragraph_spacing == 0.75


async def test_prose_typography_and_dark_theme_defaults_and_mutations(
    tmp_path: Path,
) -> None:
    service = PresentationService(tmp_path)
    initial = await service.configuration("interface")
    assert isinstance(initial, InterfaceDocument)
    assert initial.values.theme is ThemeMode.DARK
    assert initial.values.component_style is ComponentStyle.LUMINOUS
    assert initial.values.font_sans is SansFont.NOTO_SERIF
    assert initial.values.font_prose is ProseFont.NOTO_SERIF
    assert initial.values.font_size == 15
    assert initial.values.code_font_size == 13
    assert initial.values.line_height == 1.7
    assert initial.values.paragraph_spacing == 0.75
    saved = await service.save_configuration(
        "interface",
        InterfaceSettingsPatch(
            font_sans=SansFont.INTER,
            font_prose=ProseFont.INHERIT,
            code_font_size=14,
            line_height=1.95,
            paragraph_spacing=1.05,
        ),
    )
    assert isinstance(saved, InterfaceDocument)
    assert saved.values.font_sans is SansFont.INTER
    assert saved.values.font_prose is ProseFont.INHERIT
    assert saved.values.code_font_size == 14
    assert saved.values.line_height == 1.95
    assert saved.values.paragraph_spacing == 1.05


async def test_component_style_defaults_to_luminous_and_persists_variants(
    tmp_path: Path,
) -> None:
    service = PresentationService(tmp_path)
    initial = await service.configuration("interface")
    assert isinstance(initial, InterfaceDocument)
    assert initial.values.component_style is ComponentStyle.LUMINOUS
    assert initial.values.backdrop is BackdropStyle.STARFIELD
    assert initial.values.backdrop_motion is BackdropMotion.SUBTLE
    assert initial.values.chrome_style is ChromeStyle.STARFIELD
    for style in (ComponentStyle.ETCHED, ComponentStyle.MINIMAL, ComponentStyle.LUMINOUS):
        saved = await service.save_configuration(
            "interface", InterfaceSettingsPatch(component_style=style)
        )
        assert isinstance(saved, InterfaceDocument)
        assert saved.values.component_style is style
        assert (
            tomllib.loads(
                (tmp_path / "presentation/configs/interface.toml").read_text(
                    encoding="utf-8"
                )
            )["component_style"]
            == style.value
        )
    for backdrop in (
        BackdropStyle.AURORA,
        BackdropStyle.BLUEPRINT,
        BackdropStyle.PLAIN,
        BackdropStyle.STARFIELD,
    ):
        saved_backdrop = await service.save_configuration(
            "interface", InterfaceSettingsPatch(backdrop=backdrop)
        )
        assert isinstance(saved_backdrop, InterfaceDocument)
        assert saved_backdrop.values.backdrop is backdrop
        assert (
            tomllib.loads(
                (tmp_path / "presentation/configs/interface.toml").read_text(
                    encoding="utf-8"
                )
            )["backdrop"]
            == backdrop.value
        )
    for motion in (BackdropMotion.OFF, BackdropMotion.VIVID, BackdropMotion.SUBTLE):
        saved_motion = await service.save_configuration(
            "interface", InterfaceSettingsPatch(backdrop_motion=motion)
        )
        assert isinstance(saved_motion, InterfaceDocument)
        assert saved_motion.values.backdrop_motion is motion
        assert (
            tomllib.loads(
                (tmp_path / "presentation/configs/interface.toml").read_text(
                    encoding="utf-8"
                )
            )["backdrop_motion"]
            == motion.value
        )
    for chrome in (
        ChromeStyle.AURORA,
        ChromeStyle.BLUEPRINT,
        ChromeStyle.PLAIN,
        ChromeStyle.STARFIELD,
    ):
        saved_chrome = await service.save_configuration(
            "interface", InterfaceSettingsPatch(chrome_style=chrome)
        )
        assert isinstance(saved_chrome, InterfaceDocument)
        assert saved_chrome.values.chrome_style is chrome
        assert (
            tomllib.loads(
                (tmp_path / "presentation/configs/interface.toml").read_text(
                    encoding="utf-8"
                )
            )["chrome_style"]
            == chrome.value
        )


async def test_shortcuts_document_normalizes_validates_and_rejects_conflicts(
    tmp_path: Path,
) -> None:
    service = PresentationService(tmp_path)
    initial = await service.configuration("shortcuts")
    assert isinstance(initial, ShortcutsDocument)
    assert not initial.exists
    assert initial.values == ShortcutSettings()
    assert initial.values.editor_heading_1 == "Mod+1"

    saved = await service.save_configuration(
        "shortcuts",
        ShortcutSettingsPatch(
            editor_heading_1="shift+mod+1",
            workspace_rename="",
        ),
    )
    assert isinstance(saved, ShortcutsDocument)
    assert saved.exists
    assert saved.values.editor_heading_1 == "Mod+Shift+1"
    assert saved.values.workspace_rename == ""

    # Duplicate non-empty chord across actions is rejected without clobbering file.
    with pytest.raises(PresentationError) as conflict:
        await service.save_configuration(
            "shortcuts",
            ShortcutSettingsPatch(editor_heading_2="Mod+Shift+1"),
        )
    assert conflict.value.kind is PresentationFailure.INVALID_CONFIG
    assert conflict.value.field == "editor_heading_2"

    # Unmodified plain characters are rejected to protect text input.
    for bad in ("a", "1", "Shift+A", "Mod+", "Unknown+K"):
        with pytest.raises(PresentationError) as bad_err:
            ShortcutSettingsPatch(workspace_save=bad)
        assert bad_err.value.kind is PresentationFailure.INVALID_CONFIG


async def test_concurrent_field_updates_preserve_each_other(tmp_path: Path) -> None:
    service = PresentationService(tmp_path)
    await asyncio.gather(
        service.save_configuration(
            "interface", InterfaceSettingsPatch(theme=ThemeMode.DARK)
        ),
        service.save_configuration("interface", InterfaceSettingsPatch(font_size=16)),
    )
    result = await service.configuration("interface")
    assert isinstance(result, InterfaceDocument)
    assert result.values.theme is ThemeMode.DARK
    assert result.values.font_size == 16


@pytest.mark.parametrize(
    "text",
    [
        'locale = "fr-FR"',
        'theme = "unknown"',
        'component_style = "neon"',
        'backdrop = "follow"',
        'backdrop_motion = "hyper"',
        'chrome_style = "gold"',
        'font_prose = "comic"',
        "font_size = true",
        "font_size = 30",
        "code_font_size = true",
        "code_font_size = 9",
        "code_font_size = 24",
        "paragraph_spacing = true",
        "paragraph_spacing = 2.5",
        "broken [",
    ],
)
async def test_invalid_file_is_reported_and_never_overwritten(
    tmp_path: Path, text: str
) -> None:
    path = tmp_path / "presentation/configs/interface.toml"
    path.parent.mkdir(parents=True)
    path.write_text(text, encoding="utf-8")
    service = PresentationService(tmp_path)
    for operation in (
        lambda: service.configuration("interface"),
        lambda: service.save_configuration(
            "interface", InterfaceSettingsPatch(theme=ThemeMode.DARK)
        ),
    ):
        with pytest.raises(PresentationError) as caught:
            await operation()
        assert caught.value.kind is PresentationFailure.INVALID_CONFIG
    assert path.read_text(encoding="utf-8") == text


async def test_save_io_failure_is_local_and_leaves_previous_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = PresentationService(tmp_path)
    original = await service.save_configuration(
        "interface", InterfaceSettingsPatch(font_size=16)
    )

    def fail_save(self: ConfigFileToml) -> None:
        raise PermissionError("private disk path")

    monkeypatch.setattr(ConfigFileToml, "save", fail_save)
    with pytest.raises(PresentationError) as caught:
        await service.save_configuration(
            "interface", InterfaceSettingsPatch(theme=ThemeMode.DARK)
        )
    assert caught.value.kind is PresentationFailure.IO_FAILED
    assert "private" not in str(caught.value)
    assert await service.configuration("interface") == original


async def test_assets_list_read_bound_and_resolve_within_project(
    tmp_path: Path,
) -> None:
    service = PresentationService(tmp_path)
    assert await service.assets() == ()
    path = tmp_path / "presentation/assets/images/sample.png"
    path.parent.mkdir(parents=True)
    data = b"\x89PNG\r\n\x1a\n"
    path.write_bytes(data)
    assets = await service.assets()
    assert [(item.path, item.size) for item in assets] == [
        ("images/sample.png", len(data))
    ]
    content = await service.content(assets[0].path, max_bytes=100)
    assert content.data == data
    assert content.media_type == "image/png"
    with pytest.raises(PresentationError) as caught:
        await service.content(assets[0].path, max_bytes=2)
    assert caught.value.kind is PresentationFailure.TOO_LARGE
    for invalid in (
        "../configs/interface.toml",
        str(path.resolve()),
        "C:secret",
        "images/../../secret",
    ):
        with pytest.raises(PresentationError) as caught:
            await service.content(invalid, max_bytes=100)
        assert caught.value.kind is PresentationFailure.INVALID_PATH


async def test_cancelled_save_joins_before_releasing_write_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading

    started, release = threading.Event(), threading.Event()
    original_save = ConfigFileToml.save

    def blocked_save(self: ConfigFileToml) -> None:
        started.set()
        assert release.wait(timeout=5)
        original_save(self)

    monkeypatch.setattr(ConfigFileToml, "save", blocked_save)
    service = PresentationService(tmp_path)
    task = asyncio.create_task(
        service.save_configuration(
            "interface", InterfaceSettingsPatch(theme=ThemeMode.DARK)
        )
    )
    assert await asyncio.to_thread(started.wait, 5)
    task.cancel()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    after = await service.configuration("interface")
    assert isinstance(after, InterfaceDocument)
    assert after.values.theme is ThemeMode.DARK
