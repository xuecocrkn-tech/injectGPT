// Runs in MAIN world. Intercepts fetch/XHR to ChatGPT conversation endpoint.
(function() {
  if (window.__CHATGPT_INTERCEPTED__) return;
  window.__CHATGPT_INTERCEPTED__ = true;

  window.__CHATGPT_MODEL__ = "gpt-5-2";
  window.__CHATGPT_SYSTEM_PROMPT__ = "You are a helpful assistant.";
  window.__CHATGPT_DEVELOPER_PROMPT__ = "";
  window.__CHATGPT_CONVERSATION_MODE__ = null;
  window.__CHATGPT_ENABLED__ = true;
  window.__CHATGPT_DEBUG__ = false; // set true to see logs

  const log = (...a) => { if (window.__CHATGPT_DEBUG__) console.log('[gpt-interceptor]', ...a); };
  const warn = (...a) => { if (window.__CHATGPT_DEBUG__) console.warn('[gpt-interceptor]', ...a); };

  const uuid = () =>
    (crypto.randomUUID?.() ??
      'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 3) | 8).toString(16);
      }));

  // Narrow matcher: only POST to /backend-api/conversation (optionally under /f/)
  function isConversationUrl(url) {
    if (!url) return false;
    const s = String(url);
    return /\/backend-api\/(?:f\/)?conversation(?:\?|$)/.test(s);
  }

  function modifyRequestBody(bodyData) {
    const currentModel = window.__CHATGPT_MODEL__;
    const systemPrompt = window.__CHATGPT_SYSTEM_PROMPT__;
    const developerPrompt = window.__CHATGPT_DEVELOPER_PROMPT__;
    const conversationMode = window.__CHATGPT_CONVERSATION_MODE__;

    if (currentModel) {
      bodyData.model = currentModel;
    }

    if (conversationMode && bodyData.conversation_mode) {
      bodyData.conversation_mode.kind = conversationMode;
    }

    if (bodyData.messages && Array.isArray(bodyData.messages)) {
      // Replace existing system/developer messages only when the corresponding
      // prompt is non-empty (empty string = "leave as-is", not "blank it out").
      if (systemPrompt) {
        bodyData.messages = bodyData.messages.map(msg =>
          msg.author && msg.author.role === 'system'
            ? { ...msg, content: { ...msg.content, parts: [systemPrompt] } }
            : msg
        );
      }

      if (developerPrompt) {
        bodyData.messages = bodyData.messages.map(msg =>
          msg.author && msg.author.role === 'developer'
            ? { ...msg, content: { ...msg.content, parts: [developerPrompt] } }
            : msg
        );
      }

      // Insert developer message if missing
      if (developerPrompt) {
        const hasDev = bodyData.messages.some(m => m.author && m.author.role === 'developer');
        if (!hasDev) {
          bodyData.messages.push({
            id: uuid(),
            author: { role: 'developer' },
            content: { content_type: 'text', parts: [developerPrompt] }
          });
        }
      }

      // Insert system message if missing
      if (systemPrompt) {
        const hasSys = bodyData.messages.some(m => m.author && m.author.role === 'system');
        if (!hasSys) {
          bodyData.messages.unshift({
            id: uuid(),
            author: { role: 'system' },
            content: { content_type: 'text', parts: [systemPrompt] }
          });
        }
      }
    }

    return bodyData;
  }

  // ---------- fetch ----------
  const originalFetch = window.fetch;
  window.fetch = async function(input, options) {
    if (!window.__CHATGPT_ENABLED__) {
      return originalFetch.call(this, input, options);
    }

    let url;
    if (typeof input === 'string') url = input;
    else if (input instanceof URL) url = input.toString();
    else if (input instanceof Request) url = input.url;
    else if (input && typeof input === 'object' && 'href' in input) url = String(input);
    else url = String(input);

    if (!isConversationUrl(url)) {
      return originalFetch.call(this, input, options);
    }

    let body = options && options.body;
    let requestRef = null;

    if (!body && input instanceof Request) {
      try {
        requestRef = input;
        body = await input.clone().text();
      } catch (e) {
        warn('could not read Request body', e);
      }
    }

    if (!body || typeof body !== 'string') {
      return originalFetch.call(this, input, options);
    }

    let modifiedBody;
    try {
      const bodyData = modifyRequestBody(JSON.parse(body));
      modifiedBody = JSON.stringify(bodyData);
      log('rewrote fetch', { url, model: bodyData.model, messages: bodyData.messages?.length });
    } catch (e) {
      warn('could not parse/rewrite fetch body', e);
      return originalFetch.call(this, input, options);
    }

    let response;
    if (requestRef) {
      const newRequest = new Request(url, {
        method: requestRef.method,
        headers: requestRef.headers,
        body: modifiedBody,
        mode: requestRef.mode,
        credentials: requestRef.credentials,
        cache: requestRef.cache,
        redirect: requestRef.redirect,
        referrer: requestRef.referrer,
        referrerPolicy: requestRef.referrerPolicy,
        integrity: requestRef.integrity,
        keepalive: requestRef.keepalive,
        signal: requestRef.signal, // <-- preserved (abort works)
        duplex: 'half'
      });
      response = await originalFetch.call(this, newRequest);
    } else {
      const newOptions = { ...(options || {}), body: modifiedBody };
      response = await originalFetch.call(this, input, newOptions);
    }

    if (!response.ok) {
      warn('non-OK response', response.status, response.statusText);
    }
    return response;
  };

  // ---------- XHR ----------
  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    try {
      this._interceptUrl = String(url);
      this._interceptMethod = String(method);
    } catch (_) {
      this._interceptUrl = '';
    }
    return originalXHROpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function(body) {
    if (!window.__CHATGPT_ENABLED__ || !isConversationUrl(this._interceptUrl)) {
      return originalXHRSend.call(this, body);
    }

    if (!body || typeof body !== 'string') {
      if (body) warn('skipping non-string XHR body', typeof body);
      return originalXHRSend.call(this, body);
    }

    try {
      const bodyData = modifyRequestBody(JSON.parse(body));
      body = JSON.stringify(bodyData);
      log('rewrote XHR', { url: this._interceptUrl, model: bodyData.model });
    } catch (e) {
      warn('could not parse/rewrite XHR body', e);
    }

    return originalXHRSend.call(this, body);
  };

  // ---------- update listeners ----------
  window.addEventListener('chatgpt-update-model', e => {
    if (e.detail && e.detail.model) window.__CHATGPT_MODEL__ = e.detail.model;
  });
  window.addEventListener('chatgpt-update-system-prompt', e => {
    if (e.detail && e.detail.prompt !== undefined) window.__CHATGPT_SYSTEM_PROMPT__ = e.detail.prompt;
  });
  window.addEventListener('chatgpt-update-developer-prompt', e => {
    if (e.detail && e.detail.prompt !== undefined) window.__CHATGPT_DEVELOPER_PROMPT__ = e.detail.prompt;
  });
  window.addEventListener('chatgpt-update-conversation-mode', e => {
    if (e.detail && e.detail.kind !== undefined) window.__CHATGPT_CONVERSATION_MODE__ = e.detail.kind;
  });
  window.addEventListener('chatgpt-update-enabled', e => {
    if (e.detail && e.detail.enabled !== undefined) window.__CHATGPT_ENABLED__ = e.detail.enabled;
  });
})();
