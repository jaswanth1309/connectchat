const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/chat.js'), 'utf8');
function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, 'Expected chat client section');
  return source.slice(start, end);
}

function target() {
  const handlers = {}, classes = new Set(), styles = {};
  return {
    handlers, styles,
    addEventListener(name, fn) { handlers[name] = fn },
    classList: {
      contains: name => classes.has(name),
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name) },
      add(...names) { names.forEach(x => classes.add(x)) },
      remove(...names) { names.forEach(x => classes.delete(x)) }
    },
    style: {
      setProperty(name, value) { styles[name] = String(value) },
      removeProperty(name) { delete styles[name] }
    }
  };
}

// Event simulations exercise the same functions as the browser. They cannot
// measure a real soft keyboard, display cutouts, or operating system gestures.
function screen(innerHeight, visual) {
  const root = target(), app = target(), window = target();
  const thread = { scrollHeight: 1210, scrollTop: 140 };
  const frames = [];
  let bottom = false, reads = 0;
  window.visualViewport = visual;
  window.scrollY = 0;
  const context = {
    innerHeight, window, document: { documentElement: root }, thread,
    requestAnimationFrame(fn) { frames.push(fn); return frames.length },
    by: () => app, state: { me: 'TestUser' }, nearBottom: () => bottom,
    scheduleRead() { reads++ }, setTimeout() {}
  };
  vm.runInNewContext(section('const viewport=window.visualViewport;', '/* ---------------- THEME'), context);
  return {
    context, window, app, root, thread,
    setBottom(value) { bottom = value },
    reads: () => reads,
    flush() { assert.equal(frames.length, 1); frames.shift()() }
  };
}

test('iOS-style viewport movement follows the keyboard and keeps a scrolled-up chat still', () => {
  const v = Object.assign(target(), { height: 458, pageTop: 84, scale: 1 });
  const s = screen(844, v);
  v.handlers.resize();
  v.handlers.scroll();
  s.flush();
  assert.equal(s.root.styles['--screen-h'], '458px');
  assert.equal(s.root.styles['--screen-y'], '84px');
  assert.ok(s.app.classList.contains('keyboard'));
  assert.equal(s.thread.scrollTop, 140);
  Object.assign(v, { height: 844, pageTop: -15 });
  s.setBottom(true);
  s.app.handlers.focusout();
  s.flush();
  assert.equal(s.root.styles['--screen-y'], '0px');
  assert.equal(s.app.classList.contains('keyboard'), false);
  assert.equal(s.thread.scrollTop, 1210);
  assert.equal(s.reads(), 2);
});

test('Android-style resize adapts the composer and ignores pinch zoom', () => {
  const v = Object.assign(target(), { height: 414, pageTop: 0, scale: 1 });
  const s = screen(780, v);
  s.app.handlers.focusin();
  s.flush();
  assert.equal(s.root.styles['--screen-h'], '414px');
  assert.equal(s.app.classList.contains('keyboard'), true);
  Object.assign(v, { height: 230, scale: 1.5 });
  v.handlers.resize();
  s.flush();
  assert.equal(s.root.styles['--screen-h'], '414px');
  assert.equal(s.reads(), 1);
  Object.assign(v, { height: 360, scale: 1 });
  s.context.innerHeight = 360;
  s.window.handlers.resize();
  s.flush();
  assert.equal(s.root.styles['--screen-h'], '360px');
  assert.equal(s.app.classList.contains('keyboard'), false);
});

test('without a visual viewport the chat uses the restored window height', () => {
  const s = screen(667, undefined);
  s.window.handlers.pageshow();
  s.flush();
  assert.equal(s.root.styles['--screen-h'], '667px');
});

function gesture() {
  const thread = target(), document = target(), window = target();
  const row = target(), bubble = target(), button = target();
  const replies = [];
  row.isConnected = true;
  row.querySelector = () => button;
  button.removeAttribute = () => {};
  bubble.offsetLeft = 20;
  bubble.closest = name => name === '.bubble' ? bubble : name === '.msg-row' ? row : null;
  let captured = 0;
  thread.setPointerCapture = id => { captured = id };
  vm.runInNewContext(section('let drag, suppressClickUntil=', "thread.addEventListener('click'"), {
    thread, document, window, replyToRow: x => replies.push(x),
    setTimeout() { return 42 }, clearTimeout() {}, performance: { now: () => 200 }
  });
  const start = { target: bubble, pointerId: 1, isPrimary: true, button: 0, clientX: 120, clientY: 80 };
  thread.handlers.pointerdown(start);
  return {
    thread, row, replies, captured: () => captured,
    move: (x,y=0) => thread.handlers.pointermove({...start,clientX:120+x,clientY:80+y}),
    finish: (type='pointerup') => document.handlers[type]({...start,type})
  };
}

test('left swipe exposes timestamps, release hides them and never replies', () => {
  const g = gesture();
  g.move(-100);
  assert.equal(g.captured(), 1);
  assert.equal(g.thread.styles['--shift'], '72px');
  assert.equal(g.thread.styles['--shown'], '1');
  g.finish();
  assert.equal(g.thread.classList.contains('revealing'), false);
  assert.equal(g.thread.styles['--shift'], undefined);
  assert.equal(g.replies.length, 0);
});

test('vertical scrolling and cancelled swipes do not start a reply', () => {
  const vertical = gesture();
  vertical.move(10, 65);
  vertical.finish();
  assert.equal(vertical.captured(), 0);
  const cancelled = gesture();
  cancelled.move(75);
  cancelled.finish('pointercancel');
  assert.equal(cancelled.replies.length, 0);
  assert.equal(cancelled.row.classList.contains('ready'), false);
});

test('a committed right swipe starts one reply, short movements do not', () => {
  const a = gesture();
  a.move(36); a.finish();
  assert.equal(a.replies.length, 0);
  const b = gesture();
  b.move(72); b.finish(); b.finish();
  assert.equal(b.replies.length, 1);
  assert.equal(b.replies[0], b.row);
});
