// ==UserScript==
// @name         Reddit Profile → Rosint
// @namespace    reddit-to-rosint
// @version      1.0.1
// @description  Instantly redirects age-gated, hidden, empty, or unavailable Reddit profiles to a Rosint archive search for that username.
// @match        https://reddit.com/*
// @match        https://www.reddit.com/*
// @match        https://old.reddit.com/*
// @match        https://new.reddit.com/*
// @match        https://sh.reddit.com/*
// @run-at       document-start
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  const CONFIG = {
    // Age verification dialogs, full-page age interstitials, and Reddit's
    // age-gate URLs (/over18 and /age/provide with a profile dest).
    redirectOnAgeGate: true,

    // Profiles that explicitly say their posts/activity are hidden.
    redirectOnHiddenHistory: true,

    // Profiles showing "u/name hasn't posted yet" and similar empty states.
    // Reddit can show this same state for a genuinely new account, so disable
    // this if you only want profiles that explicitly say "hidden".
    redirectOnEmptyProfile: true,

    // Private, suspended, banned, deleted, or blocked profiles.
    // "Nobody goes by that name" pages are not included.
    redirectOnUnavailableProfile: true,

    // Small fallback button on normal profile pages. Opens Rosint in a new tab.
    showRosintButton: true,

    // Once an explicit hidden/private/unavailable message is found, wait this long
    // before redirecting. This lets the profile settle and avoids stale SPA content.
    explicitSettleMs: 250,

    // Empty profiles wait a little longer to make sure Reddit has finished loading.
    emptySettleMs: 900,

    // How long after clicking a profile link an age dialog can be attributed to it.
    pendingClickMs: 5000,

    // Set to true and check the browser console for "[Reddit→Rosint]" messages.
    debug: false,
  };

  const ROSINT_ORIGIN = 'https://rosint.dev/';
  const HOST_ID = 'rosint-userscript-root';
  const REDDIT_HOST_RE = /(?:^|\.)reddit\.com$/i;
  const USERNAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
  const DEBUG_PREFIX = '[Reddit→Rosint]';

  // /user/<name>/<tab> routes that are public enough to identify a profile.
  // Private-only tabs are deliberately excluded so they never trigger redirects.
  const PUBLIC_PROFILE_TABS = new Set([
    '',
    'overview',
    'submitted',
    'comments',
    'posts',
    'gilded',
  ]);
  const NON_PUBLIC_PROFILE_TABS = new Set([
    'saved',
    'upvoted',
    'downvoted',
    'hidden',
    'given',
  ]);

  // ---------------------------------------------------------------------------
  // Selectors and text patterns
  // ---------------------------------------------------------------------------

  // Tags/containers that are unambiguously an age gate when visible.
  const KNOWN_AGE_GATE_SELECTOR = [
    'shreddit-age-gate',
    'shreddit-age-verification',
    'shreddit-age-verification-gate',
    'shreddit-over-18-gate',
    'shreddit-over18-gate',
    'shreddit-nsfw-gate',
    'age-gate',
    'age-verification',
    '[data-testid="age-gate"]',
    '[data-testid="age-verification"]',
    '[data-testid="nsfw-age-gate"]',
    '[data-testid="age-restricted"]',
    '[data-testid="over18-gate"]',
    '[data-testid="over-18-gate"]',
    '[id*="age-gate" i]',
    '[id*="age-verification" i]',
    '[class*="age-gate" i]',
    '[class*="agegate" i]',
    '[class*="age-verification" i]',
    'form[action*="/over18"]',
  ].join(', ');

  // Dialogs that may contain an age gate. Generic modals need explicit age text.
  const AGE_DIALOG_SELECTOR = [
    KNOWN_AGE_GATE_SELECTOR,
    '[role="dialog"]',
    '[role="alertdialog"]',
    'dialog[open]',
    'faceplate-dialog',
    'shreddit-dialog',
    'faceplate-modal',
    'shreddit-modal',
    'shreddit-confirmation-dialog',
    '.modal',
    '#modal',
    '.modal-content',
    '.interstitial',
  ].join(', ');

  const AGE_TEXT_RE = new RegExp(
    [
      '\\bverify (?:your )?age\\b',
      '\\bage verification\\b',
      '\\bage[- ]verify\\b',
      '\\bage check\\b',
      '\\bconfirm (?:your age|(?:that )?you(?:\'re| are) (?:over |at least )?18)\\b',
      '\\bare you (?:over |at least )?18(?: years)?\\b',
      '\\byou must be (?:at least |over )?18\\b',
      '\\b18 or older\\b',
      '\\bover 18\\b',
      '\\b18 (?:years|and older)\\b',
      '(?:^|[^0-9])18\\+\\s*(?:only|content|profile|community|account)\\b',
      '\\b(?:must be|only for|for users) 18\\+',
      '\\bage[- ]restricted\\b',
      '\\bage[- ]gated\\b',
      '\\bmature content\\b',
      '\\badult content\\b',
      '\\bthis (?:profile|content|page|community|account) (?:is|contains|may contain) (?:mature|adult|nsfw)\\b',
    ].join('|'),
    'i',
  );

  const AGE_ACTION_RE =
    /\b(?:verify|confirm|continue|proceed|yes|allow|accept|get started|i(?:'m| am) (?:over |at least )?18|i am 18 or older)\b/i;

  // Small containers where profile empty/hidden/unavailable messages normally live.
  const STATE_CONTAINER_TIERS = [
    [
      'shreddit-empty-state',
      'faceplate-empty-state',
      '[data-testid*="empty-state" i]',
      '[data-testid*="profile-empty" i]',
      '[class*="empty-state" i]',
    ].join(', '),
    [
      'shreddit-profile-feed',
      'shreddit-profile-page',
      '[data-testid="profile-feed"]',
      '[data-testid="profile-page"]',
      '#siteTable',
      '.profile-page',
    ].join(', '),
    'main, [role="main"]',
  ];

  const HIDDEN_PATTERNS = [
    /\bhas (?:chosen|decided) to hide (?:their |his |her )?(?:posts|comments|post history|comment history|history|activity)\b/,
    /\bhas hidden (?:their |his |her )?(?:posts|comments|post history|comment history|history|activity)\b/,
    /\b(?:posts|comments|post history|comment history|activity) (?:are|is|have been|has been) hidden\b/,
    /\bhidden (?:their |his |her )?(?:post|comment) history\b/,
  ];

  const EMPTY_PATTERNS = [
    /\bhasn't posted (?:yet|anything)\b/,
    /\bhas not posted (?:yet|anything)\b/,
    /\bhasn't (?:submitted|commented) (?:yet|anything)\b/,
    /\bhas not (?:submitted|commented) (?:yet|anything)\b/,
    /\bno posts(?: or comments)?(?: yet| to show| found)?\b/,
    /\bno comments(?: yet| to show| found)?\b/,
    /\bno activity(?: yet| to show| found)?\b/,
    /\bnothing (?:to show|here|posted)(?: yet)?\b/,
    /\b(?:doesn't|does not) have any posts(?: yet)?\b/,
    /\bthere doesn't seem to be anything here\b/,
  ];

  const UNAVAILABLE_PATTERNS = [
    /\bthis (?:account|profile|user) is private\b/,
    /\b(?:this )?(?:account|profile) is private\b/,
    /\b(?:u\/)?[a-z0-9_-]+ is a private (?:account|profile)\b/,
    /\bthis (?:account|profile|user) (?:has been|is) (?:currently )?suspended\b/,
    /\b(?:account|profile) (?:is|has been|was) (?:currently )?suspended\b/,
    /\bthis (?:account|profile|user) (?:has been|is) (?:permanently )?banned\b/,
    /\b(?:account|profile) (?:is|has been|was) (?:permanently )?banned\b/,
    /\bthis (?:account|profile) (?:has been|is) (?:currently )?deleted\b/,
    /\byou(?:'ve| have) been blocked\b/,
    /\byou are blocked\b/,
    /\bthis user (?:has )?blocked you\b/,
    /\b(?:u\/)?[a-z0-9_-]+ has blocked you\b/,
  ];

  const PROFILE_HEADER_SELECTOR = [
    'shreddit-profile-header',
    'shreddit-profile-page',
    '[data-testid="profile-header"]',
    '[data-testid="profile-header-title"]',
    '[data-testid*="profile-title" i]',
    '[data-testid="profile-page"]',
    '#profile--id-card',
    '.profile-page',
    '.profile-heading',
    'main h1',
    '[role="main"] h1',
  ].join(', ');

  const FEED_SCOPE_SELECTOR = [
    'shreddit-profile-feed',
    '[data-testid="profile-feed"]',
    '#siteTable',
    '.profile-page',
  ].join(', ');

  const ACTIVITY_SELECTOR = [
    'shreddit-post',
    'shreddit-comment',
    '[data-testid="post-container"]',
    '[data-testid="comment"]',
    '[data-testid="profile-feed-item"]',
    '.thing.link',
    '.thing.comment',
  ].join(', ');

  const MAIN_SELECTOR = 'main, [role="main"]';

  const LOADING_SELECTOR = [
    '[role="progressbar"]',
    '[aria-busy="true"]',
    'faceplate-progress',
    'shreddit-progress-bar',
    '[data-testid*="skeleton" i]',
    '[class*="skeleton" i]',
  ].join(', ');

  const SELECTED_TAB_SELECTOR = [
    '[role="tab"][aria-selected="true"]',
    '[role="tab"][aria-current="page"]',
    '[data-testid*="tab" i][aria-selected="true"]',
    '.tabmenu li.selected a',
    '.tabmenu li.selected span',
    '.tabmenu li.selected',
    'a[aria-current="page"]',
  ].join(', ');

  const SKIP_TEXT_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'SVG',
    'CANVAS',
    'IFRAME',
    'OBJECT',
    'EMBED',
    'HEAD',
    'META',
    'LINK',
  ]);

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  function debugLog(...args) {
    if (CONFIG.debug) console.log(DEBUG_PREFIX, ...args);
  }

  function normalizeText(value) {
    return String(value || '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function containsUsername(lowerText, lowerUsername) {
    if (!lowerText || !lowerUsername) return false;
    const pattern = new RegExp(
      `(?:^|[^a-z0-9_-])${escapeRegExp(lowerUsername)}(?:$|[^a-z0-9_-])`,
      'i',
    );
    return pattern.test(lowerText);
  }

  function buildRosintUrl(username) {
    const url = new URL(ROSINT_ORIGIN);
    url.searchParams.set('u', username);
    return url.href;
  }

  function isRedditUrl(href) {
    try {
      const url = new URL(String(href), location.href);
      return (url.protocol === 'http:' || url.protocol === 'https:') && REDDIT_HOST_RE.test(url.hostname);
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // URL parsing
  // ---------------------------------------------------------------------------

  function parseProfileUrl(href, baseHref = location.href) {
    let url;
    try {
      url = new URL(String(href), baseHref);
    } catch {
      return null;
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!REDDIT_HOST_RE.test(url.hostname)) return null;

    let segments;
    try {
      segments = url.pathname
        .split('/')
        .filter(Boolean)
        .map((segment) => decodeURIComponent(segment));
    } catch {
      return null;
    }

    if (segments.length < 2) return null;
    const kind = segments[0].toLowerCase();
    if (kind !== 'user' && kind !== 'u') return null;

    let username = segments[1].replace(/^(?:u|user)\//i, '');
    if (!USERNAME_RE.test(username)) return null;
    if (username.toLowerCase() === 'me') return null;

    const tab = (segments[2] || '').toLowerCase();
    if (NON_PUBLIC_PROFILE_TABS.has(tab)) return null;
    if (!PUBLIC_PROFILE_TABS.has(tab)) return null;
    if (segments.length > 3) return null;

    const key = username.toLowerCase();
    return {
      username,
      key,
      tab,
      isOverview: tab === '' || tab === 'overview',
    };
  }

  function getAgeGateDestination() {
    const url = new URL(location.href);
    const path = url.pathname.replace(/\/+$/, '').toLowerCase();

    // Reddit uses a few different age-gate URLs:
    //   /over18?dest=...             (old Reddit)
    //   /age/provide?dest=...        (new Reddit)
    // Only treat them as profile gates when dest points to a Reddit profile.
    const isAgeGatePath = path === '/over18' || path === '/age' || path.startsWith('/age/');
    if (!isAgeGatePath) return null;

    const dest = url.searchParams.get('dest');
    if (!dest) return null;

    let candidate = dest.trim();
    if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate) && !candidate.startsWith('/')) {
      candidate = `https://${candidate}`;
    }

    const parsed = parseProfileUrl(candidate, location.origin);
    return parsed ? { username: parsed.username, key: parsed.key } : null;
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM registry and DOM helpers
  // ---------------------------------------------------------------------------

  const shadowRoots = new Set();
  let lastFullRootSweep = 0;

  function registerRootsWithin(node) {
    if (!node || node.nodeType !== 1) return;

    const stack = [node];
    while (stack.length) {
      const el = stack.pop();
      if (!el || el.nodeType !== 1) continue;
      if (el.id === HOST_ID) continue;

      const root = el.shadowRoot;
      if (root && !shadowRoots.has(root)) {
        shadowRoots.add(root);
        stack.push(root);
      }

      for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
        stack.push(child);
      }
    }
  }

  function refreshAllRoots(force = false) {
    const now = Date.now();
    if (!force && now - lastFullRootSweep < 1500) return;

    const root = document.documentElement;
    if (!root) return;
    lastFullRootSweep = now;

    for (const shadow of shadowRoots) {
      if (!shadow.host || !shadow.host.isConnected) shadowRoots.delete(shadow);
    }
    registerRootsWithin(root);
  }

  function isNodeWithin(node, container) {
    let current = node;
    while (current) {
      if (current === container) return true;
      if (current.parentNode) {
        current = current.parentNode;
      } else if (current.host) {
        current = current.host;
      } else {
        break;
      }
    }
    return false;
  }

  function queryAllCached(selector) {
    const found = new Set();
    const scopes = [document, ...shadowRoots];

    for (const scope of scopes) {
      let list;
      try {
        list = scope.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of list) found.add(el);
    }
    return found;
  }

  function deepQueryWithin(rootEl, selector) {
    const found = new Set();
    const scopes = [rootEl];

    for (const shadow of shadowRoots) {
      if (shadow.host && shadow.host.isConnected && isNodeWithin(shadow.host, rootEl)) {
        scopes.push(shadow);
      }
    }

    for (const scope of scopes) {
      let list;
      try {
        list = scope.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of list) found.add(el);
    }
    return found;
  }

  function isRendered(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    if (el.id === HOST_ID) return false;
    if (el.hidden) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;

    let style;
    try {
      style = getComputedStyle(el);
    } catch {
      return true;
    }

    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      Number(style.opacity) === 0
    ) {
      return false;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;

    // Custom-element hosts can have no box of their own while their shadow
    // content is visible (for example, display: contents or fixed-position
    // descendants inside a shadow root).
    if (el.shadowRoot) {
      for (let child = el.shadowRoot.firstElementChild; child; child = child.nextElementSibling) {
        if (isRendered(child)) return true;
      }
    }

    if (style.display === 'contents') {
      for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
        if (isRendered(child)) return true;
      }
    }

    return false;
  }

  // Rendered text of an element/DocumentFragment, including open shadow roots
  // and slotted content. Never reads text from a closed shadow root.
  function deepText(root, limit = 12000) {
    let output = '';
    let length = 0;
    let stopped = false;

    function append(value) {
      if (stopped) return;
      const cleaned = String(value || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleaned) return;

      const addition = (output ? ' ' : '') + cleaned;
      if (length + addition.length >= limit) {
        output += addition.slice(0, Math.max(0, limit - length));
        length = limit;
        stopped = true;
        return;
      }
      output += addition;
      length += addition.length;
    }

    function walk(node, depth) {
      if (stopped || !node || depth > 100) return;

      if (node.nodeType === 3) {
        append(node.nodeValue);
        return;
      }

      if (node.nodeType === 11) {
        for (let child = node.firstChild; child && !stopped; child = child.nextSibling) {
          walk(child, depth + 1);
        }
        return;
      }

      if (node.nodeType !== 1) return;

      const el = node;
      if (el.id === HOST_ID) return;

      const tag = el.tagName;
      if (SKIP_TEXT_TAGS.has(tag)) return;
      if (el.hidden || el.getAttribute('aria-hidden') === 'true') return;

      let style = null;
      try {
        style = getComputedStyle(el);
      } catch {
        style = null;
      }
      if (
        style &&
        (style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.visibility === 'collapse' ||
          Number(style.opacity) === 0)
      ) {
        return;
      }

      if (el.shadowRoot) {
        for (let child = el.shadowRoot.firstChild; child && !stopped; child = child.nextSibling) {
          walk(child, depth + 1);
        }
        return;
      }

      if (tag === 'SLOT') {
        let assigned = null;
        try {
          assigned = el.assignedNodes({ flatten: true });
        } catch {
          assigned = null;
        }
        const children = assigned && assigned.length ? assigned : el.childNodes;
        for (const child of children) {
          if (stopped) break;
          walk(child, depth + 1);
        }
        return;
      }

      for (let child = el.firstChild; child && !stopped; child = child.nextSibling) {
        walk(child, depth + 1);
      }
    }

    walk(root, 0);
    return output;
  }

  // ---------------------------------------------------------------------------
  // Detection
  // ---------------------------------------------------------------------------

  function detectAgeGate() {
    if (!CONFIG.redirectOnAgeGate) return false;

    const dialogs = queryAllCached(AGE_DIALOG_SELECTOR);
    for (const el of dialogs) {
      if (!isRendered(el)) continue;

      // Explicit age-gate tags/forms are enough on their own.
      try {
        if (el.matches(KNOWN_AGE_GATE_SELECTOR)) return true;
      } catch {
        // Ignore an unsupported selector and fall through to text detection.
      }

      const text = normalizeText(deepText(el, 4000));
      if (text && AGE_TEXT_RE.test(text) && AGE_ACTION_RE.test(text)) {
        return true;
      }
    }

    // Fallback for a full-page age gate that is not wrapped in a dialog or a
    // recognized age-gate element. It must be a short page with no profile
    // header visible, so text inside a feed/bio cannot trigger it.
    if (!hasVisibleProfileHeader()) {
      const mains = queryAllCached(MAIN_SELECTOR);
      for (const el of mains) {
        if (!isRendered(el)) continue;
        const text = normalizeText(deepText(el, 900));
        if (text.length > 0 && text.length < 850 && AGE_TEXT_RE.test(text) && AGE_ACTION_RE.test(text)) {
          return true;
        }
      }
    }

    return false;
  }

  function hasVisibleProfileHeader() {
    const headers = queryAllCached(PROFILE_HEADER_SELECTOR);
    for (const el of headers) {
      if (!isRendered(el)) continue;
      const text = normalizeText(deepText(el, 500));
      if (text) return true;
    }
    return false;
  }

  function matchStateText(text) {
    const categories = [
      ['hidden', CONFIG.redirectOnHiddenHistory, HIDDEN_PATTERNS],
      ['unavailable', CONFIG.redirectOnUnavailableProfile, UNAVAILABLE_PATTERNS],
      ['empty', CONFIG.redirectOnEmptyProfile, EMPTY_PATTERNS],
    ];

    for (const [kind, enabled, patterns] of categories) {
      if (!enabled) continue;
      for (const pattern of patterns) {
        if (pattern.test(text)) return kind;
      }
    }
    return null;
  }

  function findProfileState() {
    if (
      !CONFIG.redirectOnHiddenHistory &&
      !CONFIG.redirectOnUnavailableProfile &&
      !CONFIG.redirectOnEmptyProfile
    ) {
      return null;
    }

    const seen = new Set();

    for (const selector of STATE_CONTAINER_TIERS) {
      const candidates = queryAllCached(selector);
      for (const el of candidates) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (!isRendered(el)) continue;

        const text = normalizeText(deepText(el, 12000));
        if (!text) continue;

        const kind = matchStateText(text);
        if (kind) return { kind, text };
      }
    }

    return null;
  }

  function hasProfileIdentity(username, stateText = '') {
    const key = username.toLowerCase();

    // The document title is the least layout-dependent profile identity signal.
    if (containsUsername(normalizeText(document.title), key)) return true;

    const candidates = queryAllCached(PROFILE_HEADER_SELECTOR);
    for (const el of candidates) {
      if (!isRendered(el)) continue;
      const text = normalizeText(deepText(el, 4000));
      if (containsUsername(text, key)) return true;
    }

    // Some private/unavailable messages name the profile ("u/name is a private
    // account") while the document title stays generic.
    if (stateText && containsUsername(normalizeText(stateText), key)) return true;

    return false;
  }

  function isPromotedOrAd(item) {
    let current = item;
    while (current && current.nodeType === 1) {
      try {
        if (
          current.matches(
            '.promoted, [data-testid*="promoted" i], [data-testid*="ad-slot" i], [data-testid*="advertisement" i]',
          )
        ) {
          return true;
        }
      } catch {
        return false;
      }
      current = current.parentElement;
    }
    return false;
  }

  function hasVisibleProfileActivity() {
    let scopes = [...queryAllCached(FEED_SCOPE_SELECTOR)].filter(isRendered);
    if (!scopes.length) {
      scopes = [...queryAllCached(MAIN_SELECTOR)].filter(isRendered);
    }

    for (const scope of scopes) {
      const items = deepQueryWithin(scope, ACTIVITY_SELECTOR);
      for (const item of items) {
        if (isRendered(item) && !isPromotedOrAd(item)) return true;
      }
    }

    return false;
  }

  function hasVisibleLoader() {
    const loaders = queryAllCached(LOADING_SELECTOR);
    for (const el of loaders) {
      if (isRendered(el)) return true;
    }
    return false;
  }

  function isOverviewTabActive() {
    const tabs = queryAllCached(SELECTED_TAB_SELECTOR);
    let foundRecognizedTab = false;

    for (const el of tabs) {
      if (!isRendered(el)) continue;
      const text = normalizeText(deepText(el, 160));
      if (!text) continue;

      if (/\boverview\b/.test(text)) return true;

      if (/\b(?:posts|comments|about|saved|hidden|upvoted|downvoted|gilded|given|moderated|communities)\b/.test(text)) {
        foundRecognizedTab = true;
      }
    }

    // If no profile tab can be identified (for example, a private profile with
    // no tab bar), let the route determine whether this is the overview.
    return !foundRecognizedTab;
  }

  // ---------------------------------------------------------------------------
  // Controller
  // ---------------------------------------------------------------------------

  const state = {
    redirected: false,
    pendingClick: null,
    nonProfileLinkClickAt: 0,
    routeKey: '',
    routeSince: Date.now(),
    candidate: null,
  };

  function updateRouteState(route, now) {
    const key = route ? `${route.key}|${route.tab}` : '';
    if (key === state.routeKey) return;
    state.routeKey = key;
    state.routeSince = now;
    state.candidate = null;
    // A real profile route has now loaded, so an older non-profile click can
    // no longer be waiting for its own age dialog on top of this profile.
    if (route) state.nonProfileLinkClickAt = 0;
  }

  function expirePendingClick(now, route) {
    const pending = state.pendingClick;
    if (!pending) return;

    if (now - pending.at > CONFIG.pendingClickMs) {
      state.pendingClick = null;
      return;
    }

    // Once the URL has caught up with the clicked profile, the route itself is
    // enough to identify the profile; drop the pending hint.
    if (route && route.key === pending.key) {
      state.pendingClick = null;
    }
  }

  function getAgeGateTarget(route, now) {
    // Reddit sends gated profile visits through /over18 or /age/...?dest=<profile URL>.
    const gateDestination = getAgeGateDestination();
    if (gateDestination) {
      return { username: gateDestination.username, reason: 'age-gate-url', isAgeGateUrl: true };
    }

    const pending = state.pendingClick;
    const pendingFresh = pending && now - pending.at <= CONFIG.pendingClickMs;
    const otherRedditLinkFresh =
      state.nonProfileLinkClickAt > 0 && now - state.nonProfileLinkClickAt <= CONFIG.pendingClickMs;

    if (route) {
      // If a different profile link was clicked while this route is still
      // displayed, the pending destination is the profile being loaded.
      if (pendingFresh && pending.key !== route.key && pending.at >= state.routeSince) {
        return { username: pending.username, reason: 'age-gate-pending-click', isAgeGateUrl: false };
      }

      // An age dialog that appears right after clicking a post/community link
      // while the profile URL is still displayed belongs to that link, not to
      // the profile. Do not send the profile's username to Rosint in that case.
      if (otherRedditLinkFresh && (!pendingFresh || state.nonProfileLinkClickAt > pending.at)) {
        return null;
      }

      return { username: route.username, reason: 'age-gate', isAgeGateUrl: false };
    }

    if (pendingFresh && (!otherRedditLinkFresh || pending.at > state.nonProfileLinkClickAt)) {
      return { username: pending.username, reason: 'age-gate-pending-click', isAgeGateUrl: false };
    }

    return null;
  }

  function redirectToRosint(username, reason) {
    if (state.redirected) return;

    const target = buildRosintUrl(username);
    state.redirected = true;
    state.candidate = null;
    debugLog(`Redirecting u/${username} → ${target} (${reason})`);

    try {
      window.location.replace(target);
    } catch (error) {
      debugLog('location.replace failed, falling back to location.assign', error);
      window.location.assign(target);
    }
  }

  function considerProfileState(route, kind) {
    const now = Date.now();
    const key = `${route.key}|${route.tab}|${kind}`;

    if (!state.candidate || state.candidate.key !== key) {
      state.candidate = { key, kind, since: now };
      debugLog(`Detected ${kind} state for u/${route.username}; waiting for it to settle`);
    }

    const settleMs = kind === 'empty' ? CONFIG.emptySettleMs : CONFIG.explicitSettleMs;
    const elapsed = now - state.candidate.since;

    if (elapsed >= settleMs) {
      redirectToRosint(route.username, kind);
      return;
    }

    scheduleCheck(settleMs - elapsed + 20);
  }

  function check() {
    if (state.redirected) return;

    const now = Date.now();
    const route = parseProfileUrl(location.href);
    const gateDestination = getAgeGateDestination();
    updateRouteState(route, now);
    expirePendingClick(now, route);
    updateRosintButton(route);

    // An age-gate URL is active even on a full page load, where there is no
    // pending click because the click happened on the previous document.
    const active = Boolean(route) || Boolean(state.pendingClick) || Boolean(gateDestination);
    if (active) {
      refreshAllRoots(false);

      if (CONFIG.redirectOnAgeGate) {
        const target = getAgeGateTarget(route, now);
        if (target) {
          const isGate = target.isAgeGateUrl ? true : detectAgeGate();
          if (isGate) {
            redirectToRosint(target.username, target.reason);
            return;
          }
        }
      }
    }

    if (!route) {
      state.candidate = null;
      return;
    }

    // Only the profile overview can auto-redirect for hidden/empty history.
    // Activity sub-tabs stay put so a single empty tab on an otherwise visible
    // profile does not cause a redirect.
    if (!route.isOverview) {
      state.candidate = null;
      return;
    }

    if (
      !CONFIG.redirectOnHiddenHistory &&
      !CONFIG.redirectOnUnavailableProfile &&
      !CONFIG.redirectOnEmptyProfile
    ) {
      state.candidate = null;
      return;
    }

    if (hasVisibleLoader()) {
      state.candidate = null;
      return;
    }

    if (!isOverviewTabActive()) {
      state.candidate = null;
      return;
    }

    const found = findProfileState();
    if (!found) {
      state.candidate = null;
      return;
    }

    if (!hasProfileIdentity(route.username, found.text)) {
      state.candidate = null;
      return;
    }

    // Make sure every open shadow root has been discovered before deciding
    // that the profile has no visible posts/comments.
    refreshAllRoots(true);
    if (hasVisibleProfileActivity()) {
      state.candidate = null;
      return;
    }

    considerProfileState(route, found.kind);
  }

  let checkTimer = null;
  let checkTimerDue = 0;

  function scheduleCheck(delay = 100) {
    if (state.redirected) return;

    const due = Date.now() + delay;
    if (checkTimer) {
      // Never let an existing long settle timer delay an earlier check.
      if (due >= checkTimerDue) return;
      clearTimeout(checkTimer);
    }

    checkTimerDue = due;
    checkTimer = setTimeout(() => {
      checkTimer = null;
      checkTimerDue = 0;
      check();
    }, delay);
  }

  // ---------------------------------------------------------------------------
  // Navigation and click tracking
  // ---------------------------------------------------------------------------

  function isActiveContext(now = Date.now()) {
    if (parseProfileUrl(location.href)) return true;
    const pending = state.pendingClick;
    return Boolean(pending && now - pending.at <= CONFIG.pendingClickMs);
  }

  function findAnchorInPath(path) {
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      if (node.tagName && node.tagName.toUpperCase() === 'A' && node.hasAttribute('href')) {
        return node;
      }
      if (typeof node.closest === 'function') {
        const anchor = node.closest('a[href]');
        if (anchor) return anchor;
      }
    }
    return null;
  }

  function onDocumentClick(event) {
    if (!event.isTrusted) return;

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    if (path.some((node) => node && node.nodeType === 1 && node.id === HOST_ID)) return;

    const anchor = findAnchorInPath(path);
    if (!anchor) return; // Click on a non-link (button, tab control, etc.).

    let href = '';
    try {
      href = anchor.href;
    } catch {
      href = anchor.getAttribute('href') || '';
    }

    const target = parseProfileUrl(href);
    if (!target) {
      // A different link was clicked, so an older profile click is no longer pending.
      state.pendingClick = null;
      state.nonProfileLinkClickAt = isRedditUrl(href) ? Date.now() : 0;
      return;
    }

    state.pendingClick = {
      username: target.username,
      key: target.key,
      at: Date.now(),
    };
    state.nonProfileLinkClickAt = 0;
    debugLog('Profile link clicked:', target.username);
    scheduleCheck(0);
  }

  function onMutations(records) {
    if (state.redirected) return;
    if (!isActiveContext()) return;

    for (const record of records) {
      if (record.type !== 'childList' || !record.addedNodes.length) continue;
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1 || node.id === HOST_ID) continue;
        registerRootsWithin(node);
      }
    }

    scheduleCheck(100);
  }

  // ---------------------------------------------------------------------------
  // Userscript UI: fallback button and menu command
  // ---------------------------------------------------------------------------

  let ui = null;

  function ensureUi() {
    if (ui) {
      if (!ui.host.isConnected) {
        const parent = document.body || document.documentElement;
        if (parent) parent.appendChild(ui.host);
      }
      return ui;
    }

    const parent = document.body || document.documentElement;
    if (!parent) return null;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'all: initial; position: fixed; right: 16px; bottom: 84px; z-index: 2147483646; display: none;';

    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        button {
          all: unset;
          box-sizing: border-box;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 9px 13px;
          border-radius: 999px;
          background: #1f6f5c;
          color: #ffffff;
          font: 600 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          letter-spacing: 0.01em;
          cursor: pointer;
          box-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
          user-select: none;
          white-space: nowrap;
        }
        button:hover { background: #26826c; }
        button:active { background: #185948; }
        button:focus-visible { outline: 2px solid #ffffff; outline-offset: 2px; }
        .arrow { font-size: 14px; line-height: 1; }
      </style>
      <button type="button"><span class="label">Open on Rosint</span><span class="arrow" aria-hidden="true">↗</span></button>
    `;

    const button = root.querySelector('button');
    const label = root.querySelector('.label');
    button.addEventListener('click', () => {
      if (!ui || !ui.username) return;
      openInNewTab(buildRosintUrl(ui.username));
    });

    parent.appendChild(host);
    ui = { host, button, label, username: '' };
    return ui;
  }

  function updateRosintButton(route) {
    if (!CONFIG.showRosintButton) return;

    if (!route) {
      if (ui) ui.host.style.display = 'none';
      return;
    }

    const current = ensureUi();
    if (!current) return;

    if (current.username !== route.username) {
      current.username = route.username;
      current.label.textContent = 'Open on Rosint';
      const description = `Search u/${route.username} on Rosint (opens in a new tab)`;
      current.button.title = description;
      current.button.setAttribute('aria-label', description);
    }

    current.host.style.display = 'block';
  }

  function openInNewTab(url) {
    if (typeof GM_openInTab === 'function') {
      try {
        GM_openInTab(url, { active: true, insert: true, setParent: true });
        return;
      } catch {
        // Fall through to window.open.
      }
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function registerMenuCommand() {
    if (typeof GM_registerMenuCommand !== 'function') return;

    GM_registerMenuCommand('Open current profile on Rosint', () => {
      const route = parseProfileUrl(location.href);
      let username = route ? route.username : '';

      if (!username && state.pendingClick) {
        const now = Date.now();
        if (now - state.pendingClick.at <= CONFIG.pendingClickMs) {
          username = state.pendingClick.username;
        }
      }

      if (!username) return;
      openInNewTab(buildRosintUrl(username));
    });
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  function boot() {
    registerMenuCommand();

    document.addEventListener('click', onDocumentClick, true);

    window.addEventListener('popstate', () => scheduleCheck(0));
    window.addEventListener('hashchange', () => scheduleCheck(0));
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      state.redirected = false;
      state.candidate = null;
      scheduleCheck(0);
    });

    try {
      if (window.navigation && typeof window.navigation.addEventListener === 'function') {
        window.navigation.addEventListener('currententrychange', () => scheduleCheck(0));
      }
    } catch {
      // Navigation API is optional; MutationObserver and the interval below cover it.
    }

    const observer = new MutationObserver(onMutations);
    observer.observe(document, { childList: true, subtree: true, characterData: true });

    document.addEventListener(
      'DOMContentLoaded',
      () => {
        refreshAllRoots(true);
        scheduleCheck(0);
      },
      { once: true },
    );

    window.addEventListener(
      'load',
      () => {
        refreshAllRoots(true);
        scheduleCheck(0);
      },
      { once: true },
    );

    // Safety net for attribute-only visibility changes (open/hidden/style) and
    // for URL changes that do not produce DOM mutations in the observed tree.
    setInterval(check, 300);

    check();
  }

  boot();
})();
