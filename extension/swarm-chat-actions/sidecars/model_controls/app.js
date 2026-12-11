'use strict';
(() => {
  const get = id => document.getElementById(id);
  async function call(route, payload) {
    const response = await window.sidecar.fetch('/api/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not load Swarm Controls.');
    return body;
  }
  let session;
  window.swarmProviderBridge = {
    async postMessage(message) {
      try {
        session ??= call('session', {});
        const { id } = await session;
        for (const data of await call('provider', { id, message })) window.dispatchEvent(new CustomEvent('provider-reply', { detail: data }));
      } catch (error) {
        session = undefined;
        window.dispatchEvent(new CustomEvent('provider-reply', { detail: { type: 'error', text: error.message } }));
      }
    },
  };
  const role = get('worker-role'), model = get('worker-model'), effort = get('worker-effort'), fields = get('worker-fields');
  let state;
  function showEfforts(saved) {
    const selected = state.models.find(item => item.name === model.value);
    effort.replaceChildren(...(selected?.levels || []).map(level => new Option(level, level)));
    effort.value = saved || selected?.effort || effort.options[0]?.value || '';
    get('worker-effort-row').hidden = !effort.options.length;
  }
  function showRole() {
    const selector = state.defaults[role.value] || '';
    const locate = value => state.models.find(m => m.name === value) || state.models.find(m => m.upstream === value || m.provider + '/' + m.upstream === value);
    let selected = locate(selector), saved;
    if (!selected && selector.includes('@')) {
      const split = selector.lastIndexOf('@');
      selected = locate(selector.slice(0, split)); saved = selector.slice(split + 1);
    }
    model.replaceChildren(new Option('Inherit from parent', ''), ...state.models.map(m => new Option(m.label, m.name)));
    model.value = selected?.name || '';
    showEfforts(saved);
    get('worker-status').textContent = selector && !selected ? 'Saved selection is unavailable: ' + selector : '';
  }
  async function workers(change = {}) {
    fields.disabled = true;
    try {
      const previous = role.value;
      state = await call('workers', change);
      role.replaceChildren(...Object.entries(state.roles).map(([key, label]) => new Option(label, key)));
      role.value = previous || 'swarm';
      showRole();
      if (change.role) get('worker-status').textContent = 'Saved for future workers.';
    } catch (error) { get('worker-status').textContent = error.message; }
    finally { fields.disabled = !state; }
  }
  function tab(isWorkers) {
    get('providers').hidden = isWorkers; get('workers').hidden = !isWorkers;
    get('providers-tab').setAttribute('aria-pressed', String(!isWorkers)); get('workers-tab').setAttribute('aria-pressed', String(isWorkers));
    if (isWorkers) void workers();
  }
  get('providers-tab').onclick = () => tab(false); get('workers-tab').onclick = () => tab(true);
  role.onchange = showRole; model.onchange = () => showEfforts();
  get('worker-form').onsubmit = event => {
    event.preventDefault();
    const selected = state.models.find(m => m.name === model.value);
    void workers({ role: role.value, expected: state.defaults[role.value], name: selected?.name, effort: effort.value || selected?.effort });
  };
})();
