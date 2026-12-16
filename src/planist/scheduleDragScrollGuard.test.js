import test from 'node:test';
import assert from 'node:assert/strict';
import { guardDragScrollJumps } from './scheduleDragScrollGuard.js';

const createMockWindow = () => {
  const listeners = new Map();
  const frames = new Map();
  let nextFrameId = 0;
  return {
    scrollX: 0,
    scrollY: 0,
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type),
    requestAnimationFrame: (callback) => {
      nextFrameId += 1;
      frames.set(nextFrameId, callback);
      return nextFrameId;
    },
    cancelAnimationFrame: (frameId) => frames.delete(frameId),
    scrollTo(left, top) {
      this.scrollX = left;
      this.scrollY = top;
    },
    dispatchScroll: () => listeners.get('scroll')?.(),
    runAnimationFrame: () => {
      const [frameId, callback] = frames.entries().next().value || [];
      if (frameId == null) return;
      frames.delete(frameId);
      callback();
    },
    hasScrollListener: () => listeners.has('scroll'),
  };
};

test('drag scroll guard limits sudden jumps but allows gradual scrolling', () => {
  const browserWindow = createMockWindow();
  const dragSource = {
    ownerDocument: { defaultView: browserWindow },
    parentElement: null,
  };
  const guard = guardDragScrollJumps(dragSource);

  browserWindow.scrollTo(0, 900);
  browserWindow.dispatchScroll();
  browserWindow.runAnimationFrame();
  assert.equal(browserWindow.scrollY, 24);

  browserWindow.scrollTo(0, 36);
  browserWindow.dispatchScroll();
  browserWindow.runAnimationFrame();
  assert.equal(browserWindow.scrollY, 36);

  guard.release();
  assert.equal(browserWindow.hasScrollListener(), false);
});

test('drag scroll guard pins the current scroll position while a dropped item updates', () => {
  const browserWindow = createMockWindow();
  const dragSource = {
    ownerDocument: { defaultView: browserWindow },
    parentElement: null,
  };
  const guard = guardDragScrollJumps(dragSource);

  browserWindow.scrollTo(0, 48);
  browserWindow.dispatchScroll();
  browserWindow.runAnimationFrame();
  assert.equal(browserWindow.scrollY, 24);

  guard.preserveCurrentScroll();
  browserWindow.scrollTo(0, 700);
  browserWindow.dispatchScroll();
  assert.equal(browserWindow.scrollY, 24);

  browserWindow.scrollTo(0, 900);
  guard.release();
  assert.equal(browserWindow.scrollY, 24);
});
