// SillyTavern entry point. The writing desk and its request handling are the
// same code as in Lumiverse; this file only supplies what they need from the app.
import { HOST } from './host.js';
import { setup } from './frontend.js';
import { registerBackend } from './backend.js';

Object.assign(HOST, {
  app: 'SillyTavern',
  composer: '#send_form',
  input: '#send_textarea',
  message: '#chat .mes_text',
  searchSettings: 'Extensions → BookWorm',
});

const KEY = 'bookworm';
const CURRENT = 'current';
const context = () => SillyTavern.getContext();
const LEXICON = new URL('../data/', import.meta.url);

function settings() {
  const all = context().extensionSettings;
  all[KEY] = { searchProvider: '', searxngUrl: '', ...all[KEY] };
  return all[KEY];
}

async function post(url, body) {
  const response = await fetch(url, { method: 'POST', headers: context().getRequestHeaders(), body: JSON.stringify(body) });
  if (response.status === 400) throw new Error(`The search provider is not set up. Add its key in ${HOST.searchSettings}.`);
  if (!response.ok) throw new Error(`The search failed (${response.status}). Check the provider in ${HOST.searchSettings}.`);
  return response;
}

// --- model requests ---------------------------------------------------------

// Only a length or filter stop matters: BookWorm then leaves the draft alone.
function finishReason(data) {
  const reason = String(data?.choices?.[0]?.finish_reason ?? data?.stop_reason ?? '');
  if (/length|max[_ -]?tokens/i.test(reason)) return 'length';
  return /content_filter|safety|blocked|refusal/i.test(reason) ? 'content_filter' : '';
}

async function generate({ connection_id, messages, parameters, signal }) {
  const ctx = context();
  if (connection_id !== CURRENT) {
    const service = ctx.ConnectionManagerRequestService;
    const api = service.validateProfile(service.getProfile(connection_id)).selected;
    const data = await service.sendRequest(connection_id, messages, parameters.max_tokens,
      { stream: false, signal, extractData: false }, { temperature: parameters.temperature });
    return { content: ctx.extractMessageFromData(data, api), finish_reason: finishReason(data) };
  }
  if (document.body.dataset.generating) throw new Error('Wait for the current reply to finish, then try again.');
  const stop = () => { if (!document.body.dataset.generating) ctx.eventSource.emit(ctx.eventTypes.GENERATION_STOPPED); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const request = { prompt: messages, responseLength: parameters.max_tokens };
    if (ctx.mainApi === 'openai' && ctx.generateRawData && ctx.extractMessageFromData) {
      const data = await ctx.generateRawData(request);
      return { content: ctx.extractMessageFromData(data, 'openai'), finish_reason: finishReason(data) };
    }
    return { content: await ctx.generateRaw({ ...request, trimNames: false }) };
  } finally { signal.removeEventListener('abort', stop); }
}

function connections() {
  let profiles = [];
  try { profiles = context().ConnectionManagerRequestService.getSupportedProfiles(); } catch { /* Connection Profiles is off. */ }
  return [{ id: CURRENT, name: 'Current SillyTavern connection', is_default: true }, ...profiles.map(p => ({ id: p.id, name: p.name }))];
}

// --- online search ----------------------------------------------------------

async function search({ query }) {
  const { searchProvider, searxngUrl } = settings();
  if (searchProvider === 'tavily') {
    const data = await (await post('/api/search/tavily', { query })).json();
    return { results: (data.results || []).map(r => ({ url: r.url, title: r.title, snippet: r.content })) };
  }
  if (searchProvider === 'serper') {
    const data = await (await post('/api/search/serper', { query })).json();
    return { results: (data.organic || []).map(r => ({ url: r.link, title: r.title, snippet: r.snippet })) };
  }
  const page = new DOMParser().parseFromString(await (await post('/api/search/searxng', { baseUrl: searxngUrl, query })).text(), 'text/html');
  return { results: [...page.querySelectorAll('.result')].map(r => {
    const link = r.querySelector('h3 a, a.url_header');
    return { url: link?.getAttribute('href'), title: link?.textContent.trim(), snippet: r.querySelector('.content')?.textContent.trim() };
  }) };
}

function searchReady() {
  const { searchProvider, searxngUrl } = settings();
  if (!searchProvider) throw new Error(`Choose a search provider in ${HOST.searchSettings}.`);
  if (searchProvider === 'searxng' && !searxngUrl) throw new Error(`Add your SearXNG address in ${HOST.searchSettings}.`);
  return { enabled: true };
}

// --- the two halves of BookWorm, joined in one page ---------------------------

let toBackend, toFrontend;
registerBackend({
  storage: {
    async read(path) {
      const response = await fetch(new URL(path, LEXICON));
      if (!response.ok) throw new Error(`Could not read ${path} (${response.status})`);
      return response.text();
    },
  },
  connections: { list: async () => connections() },
  generate: { quiet: generate },
  webSearch: { getSettings: async () => searchReady(), query: search },
  personas: {
    async getActive() {
      const { name1, powerUserSettings, substituteParams } = context();
      return { name: name1, description: substituteParams(powerUserSettings?.persona_description || '') };
    },
  },
  log: console,
  onFrontendMessage(handler) { toBackend = handler; },
  sendToFrontend(payload) { queueMicrotask(() => toFrontend?.(payload)); },
});

function startDesk() {
  setup({
    dom: {
      addStyle(css) {
        const style = document.createElement('style');
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      },
    },
    state: { get: name => name === 'chat.active' ? { chatId: context().getCurrentChatId() } : undefined },
    messages: {
      getRecent: count => context().chat.filter(m => !m.is_system).slice(-count)
        .map(m => ({ role: m.is_user ? 'user' : 'assistant', name: m.name, content: m.mes })),
    },
    sendToBackend: payload => toBackend(payload),
    onBackendMessage(handler) { toFrontend = handler; return () => { toFrontend = null; }; },
  });
}

function addSettings() {
  const root = document.createElement('div');
  root.innerHTML = `
    <div class="inline-drawer">
      <div class="inline-drawer-toggle inline-drawer-header"><b>BookWorm</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
      <div class="inline-drawer-content">
        <small>Click Buggy above the chat box to open the book. Highlight text for quick help and Polish draft. The writing model is chosen inside the book.</small>
        <label for="bw-st-provider">Online search</label>
        <select id="bw-st-provider" class="text_pole">
          <option value="">Off</option><option value="tavily">Tavily</option><option value="serper">Serper</option><option value="searxng">SearXNG</option>
        </select>
        <div id="bw-st-key-row"><label for="bw-st-key">API key</label>
          <input id="bw-st-key" class="text_pole" type="password" autocomplete="off" placeholder="Paste a key to save it">
          <small>Saved with your other SillyTavern API keys.</small></div>
        <div id="bw-st-url-row"><label for="bw-st-url">SearXNG address</label>
          <input id="bw-st-url" class="text_pole" type="url" placeholder="http://localhost:8080"></div>
      </div>
    </div>`;
  document.querySelector('#extensions_settings2, #extensions_settings')?.append(root);
  const $ = id => root.querySelector('#' + id);
  const show = () => {
    const { searchProvider } = settings();
    $('bw-st-key-row').hidden = !['tavily', 'serper'].includes(searchProvider);
    $('bw-st-url-row').hidden = searchProvider !== 'searxng';
  };
  $('bw-st-provider').value = settings().searchProvider;
  $('bw-st-url').value = settings().searxngUrl;
  $('bw-st-provider').onchange = e => { settings().searchProvider = e.target.value; context().saveSettingsDebounced(); show(); };
  $('bw-st-url').onchange = e => { settings().searxngUrl = e.target.value.trim(); context().saveSettingsDebounced(); };
  $('bw-st-key').onchange = async e => {
    const value = e.target.value.trim();
    if (!value) return;
    try {
      await post('/api/secrets/write', { key: `api_key_${settings().searchProvider}`, value, label: 'BookWorm' });
      e.target.value = ''; toastr.success('Search key saved.', 'BookWorm');
    } catch { toastr.error('The key could not be saved.', 'BookWorm'); }
  };
  show();
}

addSettings();
startDesk();
