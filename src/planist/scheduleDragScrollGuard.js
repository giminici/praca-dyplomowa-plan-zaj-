const MAX_SCROLL_DELTA_PER_FRAME = 24;

const getScrollPosition = (target, browserWindow) => (
  target === browserWindow
    ? { left: browserWindow.scrollX, top: browserWindow.scrollY }
    : { left: target.scrollLeft, top: target.scrollTop }
);

const setScrollPosition = (target, browserWindow, position) => {
  if (target === browserWindow) {
    browserWindow.scrollTo(position.left, position.top);
    return;
  }
  target.scrollTo(position.left, position.top);
};

const limitScrollChange = (current, previous) => {
  const delta = current - previous;
  return Math.abs(delta) <= MAX_SCROLL_DELTA_PER_FRAME
    ? current
    : previous + Math.sign(delta) * MAX_SCROLL_DELTA_PER_FRAME;
};

export const guardDragScrollJumps = (dragSource) => {
  const browserWindow = dragSource?.ownerDocument?.defaultView;
  if (!browserWindow) {
    return {
      preserveCurrentScroll: () => {},
      release: () => {},
    };
  }

  const targets = [browserWindow];
  for (let ancestor = dragSource.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.scrollHeight > ancestor.clientHeight || ancestor.scrollWidth > ancestor.clientWidth) {
      targets.push(ancestor);
    }
  }

  const positions = new Map(targets.map((target) => [
    target,
    getScrollPosition(target, browserWindow),
  ]));
  let pinnedPositions = null;
  let animationFrameId = null;

  const handleScroll = () => {
    if (pinnedPositions) {
      targets.forEach((target) => {
        const pinned = pinnedPositions.get(target);
        const current = getScrollPosition(target, browserWindow);
        positions.set(target, pinned);
        if (pinned.left !== current.left || pinned.top !== current.top) {
          setScrollPosition(target, browserWindow, pinned);
        }
      });
      return;
    }
    if (animationFrameId != null) return;
    animationFrameId = browserWindow.requestAnimationFrame(() => {
      animationFrameId = null;
      targets.forEach((target) => {
        const previous = positions.get(target);
        const current = getScrollPosition(target, browserWindow);
        const next = {
          left: limitScrollChange(current.left, previous.left),
          top: limitScrollChange(current.top, previous.top),
        };
        positions.set(target, next);
        if (next.left !== current.left || next.top !== current.top) {
          setScrollPosition(target, browserWindow, next);
        }
      });
    });
  };

  targets.forEach((target) => target.addEventListener('scroll', handleScroll, { passive: true }));

  return {
    preserveCurrentScroll: () => {
      pinnedPositions = new Map(targets.map((target) => [
        target,
        getScrollPosition(target, browserWindow),
      ]));
      pinnedPositions.forEach((position, target) => positions.set(target, position));
    },
    release: () => {
      targets.forEach((target) => target.removeEventListener('scroll', handleScroll));
      if (animationFrameId != null) browserWindow.cancelAnimationFrame(animationFrameId);
      pinnedPositions?.forEach((position, target) => {
        setScrollPosition(target, browserWindow, position);
      });
    },
  };
};
