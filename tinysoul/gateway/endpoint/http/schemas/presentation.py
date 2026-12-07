"""Typed interface settings mutations."""

from pydantic import BaseModel, ConfigDict, Field
from pydantic_core import PydanticCustomError

from tinysoul.gateway.presentation import (
    BackdropMotion,
    BackdropStyle,
    ChromeStyle,
    ComponentStyle,
    InterfaceLocale,
    InterfaceDensity,
    InterfaceSettingsPatch,
    MonoFont,
    PresentationError,
    ProseFont,
    SansFont,
    ShortcutSettingsPatch,
    ThemeMode,
)


class InterfaceChangesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    locale: InterfaceLocale | None = None
    theme: ThemeMode | None = None
    component_style: ComponentStyle | None = None
    backdrop: BackdropStyle | None = None
    backdrop_motion: BackdropMotion | None = None
    chrome_style: ChromeStyle | None = None
    font_sans: SansFont | None = None
    font_prose: ProseFont | None = None
    font_mono: MonoFont | None = None
    font_size: int | None = Field(default=None, strict=True, ge=12, le=18)
    code_font_size: int | None = Field(default=None, strict=True, ge=11, le=18)
    line_height: float | None = Field(default=None, strict=True, ge=1.3, le=2.0)
    paragraph_spacing: float | None = Field(default=None, strict=True, ge=0.25, le=1.4)
    density: InterfaceDensity | None = None
    reduced_motion: bool | None = Field(default=None, strict=True)

    def model_post_init(self, __context: object) -> None:
        if not self.model_fields_set or any(
            getattr(self, name) is None for name in self.model_fields_set
        ):
            raise PydanticCustomError(
                "interface_changes", "Changes require non-null field values"
            )

    def to_patch(self) -> InterfaceSettingsPatch:
        return InterfaceSettingsPatch(
            locale=self.locale,
            theme=self.theme,
            component_style=self.component_style,
            backdrop=self.backdrop,
            backdrop_motion=self.backdrop_motion,
            chrome_style=self.chrome_style,
            font_sans=self.font_sans,
            font_prose=self.font_prose,
            font_mono=self.font_mono,
            font_size=self.font_size,
            code_font_size=self.code_font_size,
            line_height=self.line_height,
            paragraph_spacing=self.paragraph_spacing,
            density=self.density,
            reduced_motion=self.reduced_motion,
        )


class PresentationPatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changes: InterfaceChangesRequest


class ShortcutChangesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    toggle_fullscreen: str | None = Field(default=None, strict=True, max_length=32)
    open_context: str | None = Field(default=None, strict=True, max_length=32)
    open_history: str | None = Field(default=None, strict=True, max_length=32)
    open_settings: str | None = Field(default=None, strict=True, max_length=32)
    workspace_save: str | None = Field(default=None, strict=True, max_length=32)
    workspace_toggle_edit: str | None = Field(default=None, strict=True, max_length=32)
    workspace_rename: str | None = Field(default=None, strict=True, max_length=32)
    workspace_search: str | None = Field(default=None, strict=True, max_length=32)
    editor_heading_1: str | None = Field(default=None, strict=True, max_length=32)
    editor_heading_2: str | None = Field(default=None, strict=True, max_length=32)
    editor_heading_3: str | None = Field(default=None, strict=True, max_length=32)
    editor_code_block: str | None = Field(default=None, strict=True, max_length=32)
    editor_math_block: str | None = Field(default=None, strict=True, max_length=32)
    editor_blockquote: str | None = Field(default=None, strict=True, max_length=32)

    def model_post_init(self, __context: object) -> None:
        if not self.model_fields_set or any(
            getattr(self, name) is None for name in self.model_fields_set
        ):
            raise PydanticCustomError(
                "shortcut_changes", "Changes require non-null field values"
            )
        try:
            self.to_patch()
        except PresentationError as exc:
            raise PydanticCustomError(
                "shortcut_changes", "Shortcut binding has an invalid value"
            ) from exc

    def to_patch(self) -> ShortcutSettingsPatch:
        return ShortcutSettingsPatch(
            toggle_fullscreen=self.toggle_fullscreen,
            open_context=self.open_context,
            open_history=self.open_history,
            open_settings=self.open_settings,
            workspace_save=self.workspace_save,
            workspace_toggle_edit=self.workspace_toggle_edit,
            workspace_rename=self.workspace_rename,
            workspace_search=self.workspace_search,
            editor_heading_1=self.editor_heading_1,
            editor_heading_2=self.editor_heading_2,
            editor_heading_3=self.editor_heading_3,
            editor_code_block=self.editor_code_block,
            editor_math_block=self.editor_math_block,
            editor_blockquote=self.editor_blockquote,
        )


class PresentationShortcutsPatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changes: ShortcutChangesRequest
