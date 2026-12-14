// Isolated world, one controller per document even when the popup reopens.
(() => {
  if (globalThis.keepTranslated) return;

  const languages = { sourceLanguage: 'en', targetLanguage: 'ko' };
  const excluded = [
    'head', 'script', 'style', 'noscript', 'template', 'svg', 'math', 'canvas', 'iframe',
    'input', 'textarea', 'select', 'option', 'pre', 'code', 'kbd', 'samp', 'var',
    // Mentions can be non-editable islands inside a user's draft.
    '[contenteditable=""]', '[contenteditable="true" i]', '[contenteditable="plaintext-only" i]',
    '[role="textbox"]', '[translate="no" i]', '.notranslate', '.skiptranslate',
  ].join(',');
  let current;

  function protectedText(element) {
    while (element) {
      if (element.isContentEditable || element.closest(excluded)) return true;
      element = element.getRootNode().host;
    }
    return false;
  }

  // Keep the site's elements, listeners and whitespace intact. Split large
  // text nodes at sentence/word boundaries to fit the local model's quota.
  async function translate(model, text) {
    const parts = [];
    while (text.length > 900) {
      const prefix = text.slice(0, 900);
      const boundary = Math.max(prefix.lastIndexOf('. '), prefix.lastIndexOf('\n'));
      const end = boundary > 450 ? boundary + 1 : prefix.lastIndexOf(' ') + 1 || 900;
      parts.push(text.slice(0, end));
      text = text.slice(end);
    }
    parts.push(text);
    const output = [];
    for (const part of parts) {
      const result = (await model.translate(part.trim())).trim();
      if (!result && part.trim()) throw Error('Empty translation');
      output.push(result);
    }
    return output.join(' ');
  }

  function watch(model, signal) {
    const cache = new Map();
    const originals = new WeakMap();
    const visible = new WeakSet();
    const queued = new Map();
    let active = 0;
    let batch;

    function restore(node) {
      const saved = originals.get(node);
      if (saved && node.data === saved.value) node.data = saved.source;
      originals.delete(node);
      queued.delete(node);
    }

    function cached(text) {
      if (cache.has(text)) return cache.get(text);
      const job = translate(model, text).catch(error => {
        cache.delete(text);
        throw error;
      });
      cache.set(text, job);
      if (cache.size > 1500) cache.delete(cache.keys().next().value);
      return job;
    }

    function valid(node, source) {
      return !signal.aborted && node.isConnected && node.data === source &&
        node.parentElement && !protectedText(node.parentElement);
    }

    async function apply(node, source) {
      const text = source.trim();
      for (const delay of [0, 350, 1200]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (!valid(node, source)) return;
        try {
          const result = await cached(text);
          if (valid(node, source) && result !== text) {
            const value = source.replace(text, () => result);
            originals.set(node, { source, value });
            node.data = value;
          }
          return;
        } catch {
          // A transient failure must not restart successful translations.
        }
      }
    }

    function drain() {
      if (batch) return;
      while (!signal.aborted && active < 4 && queued.size) {
        const [node, source] = queued.entries().next().value;
        queued.delete(node);
        if (!visible.has(node.parentElement) || !valid(node, source)) continue;
        active++;
        apply(node, source).finally(() => { active--; drain(); });
      }
    }

    function queueText(node) {
      if (node.nodeType !== Node.TEXT_NODE) return;
      if (!node.parentElement || protectedText(node.parentElement)) return restore(node);
      if (originals.get(node)?.value === node.data) return;
      originals.delete(node);
      if (!/[a-z]/i.test(node.data)) return;
      if (visible.has(node.parentElement)) queued.set(node, node.data);
      else viewport.observe(node.parentElement);
    }

    const viewport = new IntersectionObserver(entries => {
      for (const { target, isIntersecting, boundingClientRect } of entries) {
        // A display:contents wrapper never intersects, even when its text is visible.
        if (isIntersecting || (!boundingClientRect.width && getComputedStyle(target).display === 'contents')) {
          visible.add(target);
          target.childNodes.forEach(queueText);
        } else {
          visible.delete(target);
        }
      }
      drain();
    }, { rootMargin: '180px' });

    const changes = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'characterData') queueText(record.target);
        else if (record.type === 'attributes') scan(record.target);
        else {
          record.removedNodes.forEach(node => {
            if (!node.isConnected) walk(node, forget);
          });
          record.addedNodes.forEach(scan);
        }
      }
      // Let the page finish rendering. Even a cache hit must yield to the
      // browser when a framework immediately writes the original back.
      if (queued.size && !batch) {
        batch = setTimeout(() => { batch = null; drain(); }, 75);
      }
    });

    function forget(node) {
      if (node.nodeType === Node.TEXT_NODE) restore(node);
      else if (node.nodeType === Node.ELEMENT_NODE) {
        viewport.unobserve(node);
        visible.delete(node);
      }
    }

    function observe(root) {
      changes.observe(root, {
        subtree: true, childList: true, characterData: true,
        attributeFilter: ['contenteditable', 'role', 'translate', 'hidden'],
      });
    }

    function walk(root, visit) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let node = root;
      do {
        visit(node);
        if (node.shadowRoot) walk(node.shadowRoot, visit);
      } while ((node = walker.nextNode()));
    }

    function scan(root) {
      if (!root.isConnected) return;
      walk(root, node => {
        if (node.shadowRoot) observe(node.shadowRoot);
        queueText(node);
      });
    }

    signal.addEventListener('abort', () => {
      changes.disconnect();
      viewport.disconnect();
      clearTimeout(batch);
      queued.clear();
      cache.clear();
      walk(document, restore);
    }, { once: true });
    observe(document);
    scan(document.body);
  }

  function start() {
    if (current) return;
    const session = new AbortController();
    current = session;
    const { signal } = session;
    session.state = 'preparing';
    async function prepare() {
      try {
        const model = await Translator.create({
          ...languages,
          monitor(monitor) {
            monitor.addEventListener('downloadprogress', event => {
              session.state = 'downloading';
              session.percent = Math.round(event.loaded * 100);
            });
          },
        });
        if (signal.aborted) return model.destroy();
        signal.addEventListener('abort', () => model.destroy(), { once: true });
        watch(model, signal);
        session.state = 'running';
      } catch (error) {
        if (signal.aborted) return;
        if (error.name === 'NotAllowedError') {
          session.state = 'activate';
          document.addEventListener('click', prepare, { once: true, capture: true, signal });
        } else session.state = 'error';
      }
    }
    prepare();
  }

  globalThis.keepTranslated = {
    start,
    stop() {
      current?.abort();
      current = null;
    },
    async status() {
      if (current) return { enabled: true, state: current.state, percent: current.percent };
      const state = await globalThis.Translator?.availability(languages).catch(() => 'unavailable');
      return { enabled: false, state: state || 'unavailable' };
    },
  };
})();
