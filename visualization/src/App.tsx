import { useEffect } from "react";
import { MotionConfig } from "motion/react";
import { autoConnect } from "./app/connection";
import { AppShell } from "./components/shell/AppShell";
import { syncCloseToTrayWithHost, useAppStore } from "./store/appStore";
import {
  applyUiPrefsToDocument,
  useUiPrefs,
} from "./store/uiPrefsStore";

export default function App() {
  const uiPrefs = useUiPrefs();
  const theme = uiPrefs.theme;
  const closeToTray = useAppStore((s) => s.closeToTray);

  // Theme is applied at the document root so every token flips together.
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  // Project interface values and pending edits share the same CSS projection.
  useEffect(() => {
    applyUiPrefsToDocument(uiPrefs);
    document.documentElement.lang = uiPrefs.locale;
  }, [uiPrefs]);

  // Keep Tauri's close-to-tray flag synchronized with client-local state.
  useEffect(() => {
    syncCloseToTrayWithHost(closeToTray);
  }, [closeToTray]);

  useEffect(() => {
    // Connect once on mount from the client-local address/token target; when
    // no target is known the connect screen collects both values.
    void autoConnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <MotionConfig reducedMotion={uiPrefs.reducedMotion ? "always" : "user"}>
      <AppShell />
    </MotionConfig>
  );
}
