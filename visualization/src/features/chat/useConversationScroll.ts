import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";

const TOP_ANCHOR = 20;
const ANCHOR_GLIDE_MS = 650;
const BOTTOM_GAP = 32;

export const ChatFollowContext = createContext<() => void>(() => {});
export const useHoldChatFollow = () => useContext(ChatFollowContext);

export function useConversationScroll(
  latestId: string | null,
  running: boolean,
  recovering: boolean,
  turnIdsKey = "",
) {
  const reduced = useReducedMotion();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const current = useRef({ running, latestId, recovering });
  current.current = { running, latestId, recovering };
  const holdUntil = useRef(0);
  const landed = useRef(false);
  const previous = useRef(latestId);
  const programmatic = useRef<number | null>(null);
  const glideFrame = useRef<number | undefined>(undefined);
  const spyFrame = useRef<number | undefined>(undefined);
  const following = useRef(true);
  const [pinned, setPinned] = useState(true);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);

  const setFollowing = (value: boolean) => {
    following.current = value;
    setPinned(value);
  };

  const lastTurn = () => {
    const list = contentRef.current?.querySelectorAll<HTMLElement>("[data-turn-root]");
    return list ? [...list].find((node) => node.dataset.turnRoot === current.current.latestId) ?? null : null;
  };

  const findTurnById = (turnId: string): HTMLElement | null => {
    const list = contentRef.current?.querySelectorAll<HTMLElement>("[data-turn-id]");
    if (!list) return null;
    for (const node of list) {
      if (node.dataset.turnId === turnId) return node;
    }
    return null;
  };

  const spacer = () => contentRef.current?.querySelector<HTMLElement>("[data-chat-spacer]") ?? null;

  const updateSpacer = () => {
    const scroll = scrollRef.current;
    const tail = spacer();
    const turn = lastTurn();
    if (!scroll || !tail || !turn) return;
    const gap = turn.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    const anchor = scroll.scrollTop + gap - TOP_ANCHOR;
    const base = scroll.scrollHeight - tail.offsetHeight;
    tail.style.height = `${Math.max(BOTTOM_GAP, anchor + scroll.clientHeight - base)}px`;
  };

  const computeActiveTurn = useCallback(() => {
    const scroll = scrollRef.current;
    const content = contentRef.current;
    if (!scroll || !content) return;
    const nodes = content.querySelectorAll<HTMLElement>("[data-turn-id]");
    if (nodes.length === 0) {
      setActiveTurnId(null);
      return;
    }
    const scrollRect = scroll.getBoundingClientRect();
    const readingY = scrollRect.top + Math.min(140, Math.max(48, scrollRect.height * 0.28));
    let candidate: string | null = nodes[0]?.dataset.turnId ?? null;
    for (const node of nodes) {
      const top = node.getBoundingClientRect().top;
      if (top <= readingY) {
        candidate = node.dataset.turnId ?? candidate;
      } else {
        break;
      }
    }
    setActiveTurnId(candidate);
  }, []);

  const scheduleSpy = useCallback(() => {
    if (spyFrame.current !== undefined) return;
    spyFrame.current = requestAnimationFrame(() => {
      spyFrame.current = undefined;
      computeActiveTurn();
    });
  }, [computeActiveTurn]);

  const anchorTarget = () => {
    const scroll = scrollRef.current;
    const turn = lastTurn();
    if (!scroll || !turn) return 0;
    const gap = turn.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    return Math.max(0, Math.min(scroll.scrollTop + gap - TOP_ANCHOR, scroll.scrollHeight - scroll.clientHeight));
  };

  const followTarget = (): number | null => {
    const scroll = scrollRef.current;
    const turn = lastTurn();
    if (!scroll || !turn) return null;
    const streaming = turn.querySelector(".answer-streaming") !== null;
    if (!current.current.running && !streaming) return null;
    if (streaming && turn.offsetHeight + TOP_ANCHOR + 24 > scroll.clientHeight) {
      return Math.max(0, scroll.scrollHeight - scroll.clientHeight - (spacer()?.offsetHeight ?? 0));
    }
    return anchorTarget();
  };

  const cancelGlide = () => {
    if (glideFrame.current !== undefined) cancelAnimationFrame(glideFrame.current);
    glideFrame.current = undefined;
  };

  const glideTo = (target: number) => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    cancelGlide();
    if (reduced) {
      programmatic.current = target;
      scroll.scrollTop = target;
      scheduleSpy();
      return;
    }
    const start = scroll.scrollTop;
    const t0 = performance.now();
    const step = (time: number) => {
      const fraction = Math.min(1, (time - t0) / ANCHOR_GLIDE_MS);
      programmatic.current = target;
      scroll.scrollTop = start + (target - start) * (1 - Math.pow(1 - fraction, 4));
      scheduleSpy();
      glideFrame.current = fraction < 1 ? requestAnimationFrame(step) : undefined;
    };
    glideFrame.current = requestAnimationFrame(step);
  };

  useEffect(() => {
    const scroll = scrollRef.current;
    const content = contentRef.current;
    if (!scroll || !content) return;
    const onResize = () => {
      if (scroll.clientHeight === 0) return;
      updateSpacer();
      scheduleSpy();
      if (
        current.current.recovering ||
        !landed.current ||
        previous.current !== current.current.latestId ||
        Date.now() < holdUntil.current ||
        !following.current ||
        glideFrame.current !== undefined
      ) {
        return;
      }
      const target = followTarget();
      if (target === null || Math.abs(scroll.scrollTop - target) < 1) return;
      programmatic.current = target;
      scroll.scrollTop = target;
    };
    onResize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(onResize);
    observer.observe(scroll);
    observer.observe(content);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestId === null, recovering]);

  useEffect(() => {
    computeActiveTurn();
  }, [turnIdsKey, computeActiveTurn]);

  useEffect(() => {
    if (recovering) return;
    if (latestId === null) {
      landed.current = true;
      previous.current = null;
      setActiveTurnId(null);
      return;
    }
    const scroll = scrollRef.current;
    if (!scroll) return;
    updateSpacer();
    if (!landed.current) {
      landed.current = true;
      previous.current = latestId;
      setFollowing(true);
      const target = running ? anchorTarget() : Math.max(0, scroll.scrollHeight - scroll.clientHeight);
      programmatic.current = target;
      scroll.scrollTop = target;
      scheduleSpy();
    } else if (previous.current !== latestId) {
      previous.current = latestId;
      if (Date.now() >= holdUntil.current) {
        setFollowing(true);
        glideTo(anchorTarget());
      } else {
        scheduleSpy();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestId, recovering]);

  useEffect(
    () => () => {
      cancelGlide();
      if (spyFrame.current !== undefined) cancelAnimationFrame(spyFrame.current);
    },
    [],
  );

  const scrollToTurn = (turnId: string): boolean => {
    const scroll = scrollRef.current;
    const node = findTurnById(turnId);
    if (!scroll || !node) return false;
    setFollowing(false);
    holdUntil.current = Date.now() + 1800;
    updateSpacer();
    const gap = node.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    const target = Math.max(
      0,
      Math.min(scroll.scrollTop + gap - TOP_ANCHOR, scroll.scrollHeight - scroll.clientHeight),
    );
    setActiveTurnId(turnId);
    glideTo(target);
    return true;
  };

  return {
    scrollRef,
    contentRef,
    pinned,
    activeTurnId,
    holdFollow: () => {
      holdUntil.current = Date.now() + 1200;
      cancelGlide();
    },
    scrollToTurn,
    jumpToLatest: () => {
      const scroll = scrollRef.current;
      setFollowing(true);
      updateSpacer();
      const target = followTarget();
      if (target !== null) {
        glideTo(target);
      } else if (scroll) {
        glideTo(Math.max(0, scroll.scrollHeight - scroll.clientHeight));
      }
    },
    onScroll: () => {
      const scroll = scrollRef.current;
      if (!scroll) return;
      scheduleSpy();
      if (programmatic.current !== null) {
        if (Math.abs(scroll.scrollTop - programmatic.current) < 2) programmatic.current = null;
        return;
      }
      const target = followTarget();
      setFollowing(
        target === null
          ? scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120
          : Math.abs(scroll.scrollTop - target) < 120,
      );
    },
    onWheel: (event: React.WheelEvent) => {
      cancelGlide();
      programmatic.current = null;
      if (event.deltaY < 0) setFollowing(false);
    },
    onTouchStart: () => {
      cancelGlide();
      programmatic.current = null;
      setFollowing(false);
    },
  };
}
