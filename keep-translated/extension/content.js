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

  // Accept prose with simple inline formatting. Leave complex widgets and
  // block boundaries to the existing text-node translator.
  const inline = 'a,b,strong,em,i,mark,code,span,s,del,u';
  const marks = ['[]', '«»', '【】', '〈〉'];
  const reserved = /[\[\]«»【】〈〉]|ZXQ[A-D]/i;

  function block(node) {
    let el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    while (el?.matches?.(inline)) el = el.parentElement;
    return el?.matches?.('p,div,li,blockquote,figcaption,dd,dt,td,th,h1,h2,h3,h4,h5,h6,article,section') ? el : null;
  }

  function paragraph(root, originalText) {
    if (!root.childElementCount || root.childElementCount > marks.length ||
        root.childNodes.length > 2 * marks.length + 1 || protectedText(root)) return;
    const parts = [null];
    let codes = 0;
    for (const child of root.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (parts.at(-1)) return;
        parts[parts.length - 1] = { node: child, source: originalText(child) };
        continue;
      }
      if (!child.matches?.(inline) || child.hidden || child.shadowRoot) return;
      let leaf = child;
      while (leaf.childNodes.length === 1 && leaf.firstChild.matches?.(inline)) leaf = leaf.firstChild;
      if (leaf.childNodes.length !== 1 || leaf.firstChild.nodeType !== Node.TEXT_NODE) return;
      const node = leaf.firstChild;
      const code = leaf.localName === 'code';
      if (code ? protectedText(leaf.parentElement) : protectedText(leaf)) return;
      if (!originalText(node).trim()) return;
      const token = code ? 'ZXQ' + 'ABCD'[codes++] : undefined;
      parts.push({ node, source: originalText(node), token }, null);
    }
    if (!parts.some((p, i) => i % 2 === 0 && /[a-z]/i.test(p?.source ?? ''))) return;
    if (parts.some(p => p && reserved.test(p.source))) return;
    return parts;
  }

  // Place translated labels back inside their existing elements. Prefer the
  // unmarked translation whenever each label has a unique, ordered match.
  async function translateParagraph(parts, cached) {
    const texts = parts.map(p => p?.token ?? p?.source ?? '');
    const source = texts.join('');
    const plain = await cached(source.trim());
    const count = (parts.length - 1) / 2;
    const pad = values => {
      values[0] = source.match(/^\s*/)[0] + values[0];
      values[values.length - 1] += source.match(/\s*$/)[0];
      if (values.some((s, i) => !(i % 2) && reserved.test(s))) return;
      return values;
    };

    for (const offset of [0, 1]) {
      const pairs = marks.map((_, i) => marks[(i + offset) % marks.length]);
      const marked = texts.map((s, i) => {
        if (i % 2 === 0) return s;
        const [left, right] = pairs[(i - 1) / 2];
        return left + s + right;
      }).join('');
      const answer = await cached(marked.trim());
      const split = answer.split(/[\[\]«»【】〈〉]/);
      const symbols = answer.match(/[\[\]«»【】〈〉]/g) ?? [];
      if (symbols.length !== count * 2) continue;
      const order = Array.from({ length: count }, (_, i) =>
        pairs.slice(0, count).indexOf(symbols[2 * i] + symbols[2 * i + 1]));
      if (order.includes(-1) || new Set(order).size !== count) continue;
      const labels = order.map((index, i) => ({
        part: parts[index * 2 + 1], label: split[2 * i + 1].trim(),
      }));
      if (labels.some(({ part, label }) => !label ||
          (part.token ? label !== part.token : reserved.test(label)))) continue;
      const aligned = [];
      let cursor = 0;
      for (const { label } of labels) {
        const index = plain.indexOf(label);
        if (index < cursor || index !== plain.lastIndexOf(label)) break;
        aligned.push(plain.slice(cursor, index), label);
        cursor = index + label.length;
      }
      if (aligned.length === count * 2) {
        const result = pad([...aligned, plain.slice(cursor)]);
        if (result) return { values: result, order };
      }
      const result = pad(split);
      if (result) return { values: result, order };
    }

    // Do not guess clickable ranges when the model drops or duplicates marks.
    const values = await Promise.all(parts.map(async part => {
      if (!part) return '';
      const { source, token } = part;
      if (token || !/[a-z]/i.test(source)) return source;
      const result = await cached(source.trim());
      return source.replace(source.trim(), () => result);
    }));
    return { values, order: Array.from({ length: count }, (_, i) => i) };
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

    const groups = new WeakMap();

    function originalText(node) {
      const saved = originals.get(node);
      return saved?.value === node.data ? saved.source : node.data;
    }

    // Keep the site's own elements and listeners. Change child order only
    // when the model has returned each distinct marker pair exactly once.
    const layouts = new Map();
    function arrange(root, nodes) {
      if (nodes.length === root.childNodes.length && nodes.every((node, i) => node === root.childNodes[i])) return;
      const pending = changes.takeRecords();
      if (pending.length) queueMicrotask(() => handleChanges(pending));
      root.replaceChildren(...nodes);
      changes.takeRecords(); // Only our synchronous child moves.
    }

    function undoLayout(root) {
      const layout = layouts.get(root);
      if (!layout) return;
      layouts.delete(root);
      const { before, after } = layout;
      // Never overwrite new page content with a previous render.
      if (after.every((node, i) => node === root.childNodes[i])) {
        arrange(root, before.concat([...root.childNodes].slice(after.length)));
      }
    }

    function renderGroup(root, parts, { values, order }) {
      const before = [...root.childNodes];
      const elements = [...root.children];
      const after = [];
      for (let i = 0; i < values.length; i++) {
        const sourceIndex = i % 2 ? order[(i - 1) / 2] * 2 + 1 : i;
        const part = parts[sourceIndex];
        const value = values[i];
        if (i % 2) after.push(elements[(sourceIndex - 1) / 2]);
        else if (!part) {
          if (value) after.push(document.createTextNode(value));
          continue;
        } else if (!value) {
          // Keep the original node off-DOM so normalize() cannot delete it.
          continue;
        } else after.push(part.node);
        if (part.token || part.node.data === value) continue;
        originals.set(part.node, { source: part.source, value });
        part.node.data = value;
      }
      if (before.length !== after.length || before.some((node, i) => node !== after[i])) {
        layouts.set(root, { before, after });
        arrange(root, after);
      }
    }

    function invalidate(root) {
      const group = groups.get(root);
      if (!group) return;
      undoLayout(root);
      groups.delete(root);
      queued.delete(root);
      for (const part of group) if (part && !part.token) restore(part.node);
    }

    function enqueue(key, target, parts) {
      if (visible.has(target)) queued.set(key, { target, parts });
      else viewport.observe(target);
    }

    function queueText(node) {
      if (node.nodeType !== Node.TEXT_NODE || !node.isConnected) return;
      if (!node.parentElement || protectedText(node.parentElement)) return restore(node);
      if (originals.get(node)?.value === node.data) return;
      originals.delete(node);
      if (!/[a-z]/i.test(node.data)) return;
      const root = block(node);
      if (root) {
        if (groups.has(root)) return;
        const parts = paragraph(root, originalText);
        if (parts) {
          if (visible.has(root)) groups.set(root, parts);
          enqueue(root, root, parts);
          return;
        }
      }
      enqueue(node, node.parentElement, [{ node, source: node.data }]);
    }

    function valid(key, parts) {
      if (signal.aborted || !key.isConnected) return false;
      if (parts.length > 1 && groups.get(key) !== parts) return false;
      if (parts.length === 1 && groups.has(block(key))) return false;
      return parts.every(p => !p || (p.node.isConnected && originalText(p.node) === p.source &&
        p.node.parentElement && (p.token || !protectedText(p.node.parentElement))));
    }

    async function apply(key, parts) {
      for (const delay of [0, 350, 1200]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (!valid(key, parts)) return;
        try {
          if (parts.length > 1) {
            const result = await translateParagraph(parts, cached);
            if (valid(key, parts)) renderGroup(key, parts, result);
          } else {
            const { source } = parts[0];
            const result = await cached(source.trim());
            if (valid(key, parts) && result !== source.trim()) {
              const value = source.replace(source.trim(), () => result);
              originals.set(key, { source, value });
              key.data = value;
            }
          }
          return;
        } catch {
          // A transient failure must not restart successful translations.
        }
      }
      if (groups.get(key) === parts) groups.delete(key);
    }

    function drain() {
      if (batch) return;
      while (!signal.aborted && active < 4 && queued.size) {
        const [key, { target, parts }] = queued.entries().next().value;
        queued.delete(key);
        if (!visible.has(target) || !valid(key, parts)) {
          groups.delete(key);
          continue;
        }
        active++;
        apply(key, parts).finally(() => { active--; drain(); });
      }
    }

    const viewport = new IntersectionObserver(entries => {
      for (const { target, isIntersecting, boundingClientRect } of entries) {
        // A display:contents wrapper never intersects, even when its text is visible.
        if (isIntersecting || (!boundingClientRect.width && getComputedStyle(target).display === 'contents')) {
          visible.add(target);
          if (block(target) === target && paragraph(target, originalText)) scan(target);
          else target.childNodes.forEach(queueText);
        } else {
          visible.delete(target);
        }
      }
      drain();
    }, { rootMargin: '180px' });

    const changes = new MutationObserver(handleChanges);
    function handleChanges(records) {
      if (signal.aborted) return;
      const dirty = new Set();
      for (const record of records) {
        const root = block(record.target);
        if (record.type === 'characterData' && originals.get(record.target)?.value === record.target.data) continue;
        if (root && groups.has(root)) {
          invalidate(root);
          dirty.add(root);
        }
        if (record.type === 'characterData') queueText(record.target);
        else if (record.type === 'attributes') scan(record.target);
        else {
          record.removedNodes.forEach(node => {
            if (!node.isConnected) walk(node, forget);
          });
          record.addedNodes.forEach(scan);
        }
      }
      dirty.forEach(scan);
      // Let the page finish rendering. Even a cache hit must yield to the
      // browser when a framework immediately writes the original back.
      if (queued.size && !batch) {
        batch = setTimeout(() => { batch = null; drain(); }, 75);
      }
    }

    function forget(node) {
      if (node.nodeType === Node.TEXT_NODE) restore(node);
      else if (node.nodeType === Node.ELEMENT_NODE) {
        invalidate(node);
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
      for (const root of layouts.keys()) undoLayout(root);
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
