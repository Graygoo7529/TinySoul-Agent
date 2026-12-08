import { t, useI18n, message } from "../../i18n";
/**
 * Home page (plan §11/P07).
 *
 * Left directory organized by the real spaces/types (top content, general
 * skills, plain resources, domain/action guidance) or the overlay changes
 * list; center reads one resource in the selected view, or the actual →
 * effective diff of one overlay change. The top bar carries the
 * effective/actual switch, the catalog filter, content search, the changes
 * entry and "Organize Home". Content search reads effective Home only —
 * opening it from the actual view switches the page explicitly. The page
 * never writes Home: no accept/reject, no merge editor, no per-day restore.
 */

import { useCallback, useEffect, type ReactElement } from "react";
import { GitCompareArrows, House, Layers, Search } from "lucide-react";

import type { SearchPage } from "../../api/v2/types";
import type { SearchRequestBody } from "../../api/v2/clients";
import { EmptyState } from "../../components/ui/EmptyState";
import { Badge } from "../../components/ui/Badge";
import { CollapsibleStudioSidebar } from "../../components/shell/CollapsibleStudioSidebar";
import { IconButton } from "../../components/ui/Button";
import { StageBackdropFx } from "../../components/ui/StageBackdropFx";
import { Tabs } from "../../components/ui/Tabs";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { SearchPanel, type SearchScopeChoice } from "../resources/SearchPanel";
import { ReferencesPanel } from "../resources/ReferencesPanel";
import { resolveReference, routeTarget } from "../resources/router";
import { useResourceTargets } from "../resources/targetsStore";
import { useHomePage } from "./store";
import { HomeDirectory } from "./HomeDirectory";
import { HomeChanges } from "./HomeChanges";
import { HomeContentView } from "./HomeContentView";
import { HomeDiffView } from "./HomeDiffView";

const SEARCH_SCOPES: SearchScopeChoice[] = [
  { id: "all", get label() { return t("home.scopeAll"); }, value: "all" },
  { id: "agent", get label() { return t("home.scopeAgent"); }, value: "agent" },
  { id: "skills", get label() { return t("home.scopeSkills"); }, value: "skills" },
];

export function HomePage(): ReactElement {
  useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const view = useHomePage((s) => s.view);
  const ref = useHomePage((s) => s.ref);
  const fragment = useHomePage((s) => s.fragment);
  const panel = useHomePage((s) => s.panel);
  const diffLink = useHomePage((s) => s.diffLink);
  const currentDirectRefs = useHomePage((s) => s.currentDirectRefs);
  const rightPanel = useHomePage((s) => s.rightPanel);

  useEffect(() => {
    useHomePage.getState().setChanges(null);
  }, [epoch]);

  // Consume the pending navigation target recorded by the ResourceRouter.
  const pendingTarget = useResourceTargets((s) => s.home);
  useEffect(() => {
    if (pendingTarget === null) return;
    useHomePage.getState().openTarget(pendingTarget);
    useResourceTargets.getState().consumeHome();
  }, [pendingTarget]);

  const runSearch = useCallback(
    (body: SearchRequestBody, signal: AbortSignal): Promise<SearchPage> => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        return Promise.reject(new Error("Not connected to a backend."));
      }
      return clients.search.searchHome(body, { signal });
    },
    [],
  );

  // Opening a result selects the resource in place (frozen results stay
  // open); anything outside Home routes through the ResourceRouter.
  const openSearchRef = useCallback(
    async (ref: string): Promise<void> => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) return;
      const outcome = await resolveReference(clients, ref, { homeView: "effective" });
      if (outcome.status !== "resolved") {
        useAppStore
          .getState()
          .pushToast(outcome.status === "unbound" ? "info" : "error", outcome.detail);
        return;
      }
      const target = outcome.value.target;
      if (target.kind === "home") {
        useHomePage.getState().select(target.ref, target.fragment);
        return;
      }
      routeTarget(epoch, target);
    },
    [epoch],
  );

  const openSearch = () => {
    if (view === "actual") {
      // Content search exists only over effective Home; say so and switch.
      useHomePage.getState().setView("effective");
      useHomePage.getState().setRightPanel("search");
      useAppStore
        .getState()
        .pushToast(
          "info",
          message("home.searchEffective"),
        );
      return;
    }
    useHomePage.getState().setRightPanel(rightPanel === "search" ? "none" : "search");
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-bg">
      <div className="flex min-h-0 flex-1">
        <CollapsibleStudioSidebar tab="home">
          <aside className="chrome-sidebar flex h-full w-68 shrink-0 flex-col border-r border-line bg-bg-sidebar">
          <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-b border-line px-2.5">
            <Tabs<"effective" | "actual" | "changes">
              compact
              items={[
                {
                  value: "effective",
                  label: (
                    <span className="inline-flex items-center gap-1">
                      <Layers size={11.5} strokeWidth={1.7} />
                      <span>{t("home.effective")}</span>
                    </span>
                  ),
                },
                {
                  value: "actual",
                  label: (
                    <span className="inline-flex items-center gap-1">
                      <House size={11.5} strokeWidth={1.7} />
                      <span>{t("home.actual")}</span>
                    </span>
                  ),
                },
                {
                  value: "changes",
                  label: (
                    <span className="inline-flex items-center gap-1">
                      <GitCompareArrows size={11.5} strokeWidth={1.7} />
                      <span>{t("home.changes")}</span>
                    </span>
                  ),
                },
              ]}
              value={panel === "changes" ? "changes" : view}
              onChange={(next) => {
                if (next === "changes") {
                  useHomePage.getState().setPanel("changes");
                  return;
                }
                useHomePage.getState().setView(next);
                useHomePage.getState().setPanel("directory");
                if (useHomePage.getState().diffLink !== null) {
                  useHomePage.getState().closeDiff();
                }
              }}
            />
            <div className="flex shrink-0 items-center gap-1">
              <IconButton
                label={t("home.searchContent")}
                active={rightPanel === "search"}
                onClick={openSearch}
              >
                <Search size={14} strokeWidth={1.65} />
              </IconButton>
            </div>
          </div>
          {panel === "changes" ? <HomeChanges epoch={epoch} /> : <HomeDirectory epoch={epoch} />}
          </aside>
        </CollapsibleStudioSidebar>

        <div className="studio-stage relative min-w-0 flex-1 overflow-hidden">
          <StageBackdropFx />
          <div className="animate-studio-enter relative z-[1] h-full">
            {ref === null && diffLink === null && (
              <div className="flex h-full items-center justify-center p-6">
                <EmptyState
                  icon={<House size={26} />}
                  title={t("shell.home")}
                  description={
                    view === "effective"
                      ? t("home.effectiveEmpty")
                      : t("home.actualEmpty")
                  }
                  action={
                    <Badge tone="purple">{view === "effective" ? t("home.effectiveView") : t("home.actualView")}</Badge>
                  }
                />
              </div>
            )}
            {ref !== null && (
              <div className={diffLink === null ? "h-full" : "hidden"}>
                <HomeContentView epoch={epoch} ref={ref} view={view} fragment={fragment} />
              </div>
            )}
            {diffLink !== null && (
              <div className="h-full">
                <HomeDiffView epoch={epoch} ref={diffLink} />
              </div>
            )}
          </div>
        </div>
      </div>

      {rightPanel === "search" && (
        <SearchPanel
          epoch={epoch}
          actionId="home.search"
          identityKey={`home|effective`}
          title={t("home.search")}
          placeholder={t("home.searchPlaceholder")}
          scopes={SEARCH_SCOPES}
          run={runSearch}
          onOpenRef={(ref) => void openSearchRef(ref)}
          onClose={() => useHomePage.getState().setRightPanel("none")}
        />
      )}
      {rightPanel === "references" && ref !== null && (
        <ReferencesPanel
          actionId="home.search"
          anchor={ref}
          directRefs={currentDirectRefs}
          run={runSearch}
          onOpenRef={(ref) => void openSearchRef(ref)}
          onClose={() => useHomePage.getState().setRightPanel("none")}
        />
      )}
    </div>
  );
}
