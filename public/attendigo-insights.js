'use strict';

(() => {
  const charts = new Map();
  const count = new Intl.NumberFormat('en-PH');
  const clock = new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit'
  });
  const states = {
    loading: 'Loading verified records…',
    empty: 'No records for this period.',
    error: 'Records could not be verified. Try refreshing.',
    offline: 'Reconnect to get current records.'
  };

  function create(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function updateStatus(chart) {
    if (chart.state !== 'ready') return;
    let label = 'Checked ' + clock.format(chart.checkedAt) + ' PHT';
    if (navigator.onLine === false) label += ' · Offline';
    else if (Date.now() - chart.checkedAt > 300_000) label += ' · Refresh for current figures';
    if (chart.status.textContent !== label) chart.status.textContent = label;
  }

  function draw(id, {rows = [], state = 'ready', checkedAt = Date.now(), message, note} = {}) {
    const host = document.getElementById(id);
    if (!host) return;
    let chart = charts.get(id);
    if (chart?.host !== host) {
      const heading = create('h3', 'insight-title', host.dataset.insightTitle);
      heading.id = id + '-title';
      const status = create('p', 'insight-status');
      status.setAttribute('role', 'status');
      const header = create('header', 'insight-header');
      header.append(heading, status);
      const list = create('ul', 'insight-bars');
      const noteElement = create('p', 'insight-note');
      host.replaceChildren(header, list, noteElement);
      host.setAttribute('aria-labelledby', heading.id);
      chart = {host, status, list, noteElement, signature: ''};
      charts.set(id, chart);
    }
    const valid = rows.every(row => Number.isSafeInteger(row.value) && row.value >= 0);
    if (state === 'ready' && (!valid || !rows.length)) state = valid ? 'empty' : 'error';
    const description = note ?? host.dataset.insightNote ?? '';
    if (chart.noteElement.textContent !== description) chart.noteElement.textContent = description;
    chart.noteElement.hidden = !description;
    chart.state = state;
    chart.checkedAt = checkedAt;
    host.dataset.insightState = state;
    chart.list.hidden = !['ready', 'cached'].includes(state) || !valid || !rows.length;
    if (state === 'ready') updateStatus(chart);
    else chart.status.textContent = message || states[state] || 'Cached records';
    if (chart.list.hidden) {
      chart.list.replaceChildren();
      chart.signature = '';
      return;
    }
    const signature = JSON.stringify(rows);
    if (signature === chart.signature) return;
    chart.signature = signature;
    const maximum = Math.max(1, ...rows.map(row => row.value));
    chart.list.replaceChildren(...rows.map(({label, value, tone}) => {
      const item = create('li', 'insight-row');
      const track = create('span', 'insight-track');
      track.setAttribute('aria-hidden', 'true');
      const fill = create('span', 'insight-fill');
      fill.dataset.tone = tone || 'accent';
      fill.style.setProperty('--insight-value', value / maximum);
      track.append(fill);
      item.append(create('span', 'insight-label', label), create('strong', 'insight-count', count.format(value)), track);
      return item;
    }));
  }

  function historyDateFilter(prefix, mode) {
    const group = document.getElementById(prefix + 'HistoryRange');
    if (!group) return null;
    group.hidden = mode !== 'RANGE';
    if (group.hidden) return null;
    const start = document.getElementById(prefix + 'HistoryFrom').value;
    const end = document.getElementById(prefix + 'HistoryTo').value;
    const error = !start || !end ? 'Choose a start and end date.'
      : start > end ? 'The end date must be on or after the start date.' : '';
    document.getElementById(prefix + 'HistoryRangeStatus').textContent = error;
    return {start, end, error};
  }

  function drawHistory(id, records, formatDate, {checkedAt, cached, snapshotDate, dateError} = {}) {
    const host = document.getElementById(id);
    if (!host) return;
    host.hidden = Boolean(dateError) || !checkedAt && !cached;
    if (host.hidden) return;

    const days = new Map();
    for (const record of records) {
      const date = String(record.schoolDate || '').slice(0, 10);
      if (date) days.set(date, (days.get(date) || 0) + 1);
    }
    const dates = [...days.keys()].sort();
    const latest = dates.slice(-7);
    const first = dates[0];
    const last = dates.at(-1);
    const rows = dates.length > 1
      ? latest.map(date => ({label: formatDate(date), value: days.get(date)}))
      : first ? [
        {label: 'Class events', value: records.filter(record => record.scope === 'CLASS').length},
        {label: 'Gate events', value: records.filter(record => record.scope === 'SCHOOL').length}
      ] : [];
    const shownFirst = formatDate(latest[0]);
    const note = !first ? '' : first === last ? shownFirst
      : (dates.length > latest.length ? 'Latest 7 matching dates · ' : '') + shownFirst + ' – ' + formatDate(last);
    draw(id, {
      rows,
      state: cached ? 'cached' : rows.length ? 'ready' : 'empty',
      checkedAt,
      message: cached ? 'Offline snapshot' + (snapshotDate ? ' · ' + formatDate(snapshotDate) : '') +
        (rows.length ? '' : ' · No matching cached events') : undefined,
      note
    });
  }

  function watch(id, refresh, {visibilityTarget = id} = {}) {
    let busy = false;
    window.setInterval(async () => {
      const host = document.getElementById(visibilityTarget);
      if (busy || document.hidden || !navigator.onLine || !host?.getClientRects().length) return;
      if (document.querySelector('dialog[open]')) return;
      busy = true;
      try {
        await refresh();
      } catch {
        if (document.getElementById(id)?.hasAttribute('data-insight-title')) draw(id, {state: 'error'});
      } finally {
        busy = false;
      }
    }, 90_000);
  }

  function updateAll() {
    if (!document.hidden) charts.forEach(updateStatus);
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-insight-title]').forEach(host => {
      if (!charts.has(host.id)) draw(host.id, {state: 'loading'});
    });
  }, {once:true});
  document.addEventListener('visibilitychange', updateAll);
  window.addEventListener('online', updateAll);
  window.addEventListener('offline', updateAll);
  window.setInterval(updateAll, 30_000);
  window.AttendigoInsights = Object.freeze({draw, drawHistory, historyDateFilter, watch});
})();
