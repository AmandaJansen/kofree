(function () {
  'use strict';

  var STORAGE_KEY = 'financas.v1';
  var CATEGORIES = ['Moradia', 'Alimentação', 'Transporte', 'Saúde', 'Educação', 'Lazer', 'Cartão', 'Outros'];
  var CATEGORY_ICONS = {
    'Moradia': '\uD83C\uDFE0', 'Alimentação': '\uD83C\uDF54', 'Transporte': '\uD83D\uDE97', 'Saúde': '\uD83D\uDC8A',
    'Educação': '\uD83C\uDF93', 'Lazer': '\uD83C\uDFAE', 'Cartão': '\uD83D\uDCB3', 'Outros': '\uD83E\uDDFE'
  };
  var IN_ICON = '\uD83D\uDCB0';
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var MAX_IMPORT_BYTES = 5 * 1024 * 1024;
  var MAX_INSTALLMENTS = 120;
  var REMIND_DAYS = 3; // avisa contas que vencem em até N dias
  var NOTIFY_KEY = 'financas.lastNotify';

  var state = { entries: [] };
  var view = { year: 0, month: 0 }; // month: 0-11
  var editing = null; // { id|null, type }

  // ---------- Armazenamento ----------
  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) state = sanitizeData(JSON.parse(raw)) || state;
    } catch (e) {
      console.error('Falha ao ler dados locais');
    }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.error('Falha ao salvar dados locais');
      alert('Não foi possível salvar. Verifique o espaço do aparelho e exporte um backup.');
    }
  }

  // Valida e normaliza dados vindos do storage ou de arquivo importado
  function sanitizeData(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.entries)) return null;
    var out = [];
    data.entries.forEach(function (e) {
      if (!e || typeof e !== 'object') return;
      if (e.type !== 'in' && e.type !== 'out') return;
      if (typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) return;
      if (!Number.isSafeInteger(e.amount) || e.amount < 0) return;
      var hasInst = Number.isInteger(e.installTotal) && e.installTotal >= 2 && e.installTotal <= MAX_INSTALLMENTS &&
        Number.isInteger(e.installCur) && e.installCur >= 1 && e.installCur <= e.installTotal;
      out.push({
        id: typeof e.id === 'string' && e.id ? e.id.slice(0, 40) : newId(),
        type: e.type,
        desc: String(e.desc == null ? '' : e.desc).slice(0, 80),
        amount: e.amount,
        date: e.date,
        category: CATEGORIES.indexOf(e.category) >= 0 ? e.category : 'Outros',
        paid: e.paid === true,
        fixed: e.fixed === true,
        installCur: hasInst ? e.installCur : 0,
        installTotal: hasInst ? e.installTotal : 0
      });
    });
    return { entries: out };
  }

  function newId() {
    var a = new Uint32Array(2);
    crypto.getRandomValues(a);
    return Date.now().toString(36) + a[0].toString(36) + a[1].toString(36);
  }

  // ---------- Utilidades ----------
  var brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  function money(cents) { return brl.format(cents / 100); }

  function parseAmount(text) {
    var s = String(text).replace(/[R$\s]/g, '');
    if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(s)) return null;
    if (s.indexOf(',') >= 0 || /^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    var v = Math.round(parseFloat(s) * 100);
    return Number.isSafeInteger(v) && v > 0 ? v : null;
  }

  // Máscara de moeda: os dígitos digitados entram pela direita (1 -> 0,01; 12500 -> 125,00)
  function maskAmount(text) {
    var digits = String(text).replace(/\D/g, '').replace(/^0+/, '').slice(0, 11);
    if (!digits) return '';
    while (digits.length < 3) digits = '0' + digits;
    var int = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return int + ',' + digits.slice(-2);
  }

  function amountToInput(cents) {
    return maskAmount(String(cents));
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function monthKey(y, m) { return y + '-' + pad(m + 1); }

  function monthName(y, m) {
    return new Date(y, m, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  }

  function monthEntries(y, m, type) {
    var key = monthKey(y, m);
    return state.entries
      .filter(function (e) { return e.type === type && e.date.slice(0, 7) === key; })
      .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  }

  function sum(list) { return list.reduce(function (t, e) { return t + e.amount; }, 0); }

  function $(id) { return document.getElementById(id); }

  // ---------- Lembretes ----------
  function todayStr() {
    var t = new Date();
    return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
  }

  function dayNumber(iso) {
    return Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
  }

  // Saídas não pagas vencidas ou vencendo em breve (qualquer mês)
  function dueList() {
    var today = dayNumber(todayStr());
    return state.entries
      .filter(function (e) { return e.type === 'out' && !e.paid && dayNumber(e.date) - today <= REMIND_DAYS; })
      .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; })
      .map(function (e) { return { entry: e, diff: dayNumber(e.date) - today }; });
  }

  function dueText(diff, date) {
    if (diff < 0) return 'venceu há ' + (-diff) + (diff === -1 ? ' dia' : ' dias');
    if (diff === 0) return 'vence hoje';
    if (diff === 1) return 'vence amanhã';
    return 'vence em ' + diff + ' dias (' + date.slice(8, 10) + '/' + date.slice(5, 7) + ')';
  }

  // Pop-up de aviso: aparece uma vez a cada abertura do app; as contas continuam no quadro "Contas pendentes"
  function showDuePopup() {
    var dlg = $('dlgDue');
    if (!dlg || typeof dlg.showModal !== 'function') return;
    var list = dueList();
    if (!list.length) return;
    try {
      if (sessionStorage.getItem('financas.dueShown') === '1') return;
      sessionStorage.setItem('financas.dueShown', '1');
    } catch (e) { /* sem sessionStorage: mostra mesmo assim */ }

    var late = list.filter(function (it) { return it.diff < 0; }).length;
    $('dueTitle').textContent = '⚠️ ' + (list.length === 1 ? '1 conta para pagar' : list.length + ' contas para pagar');
    $('dueIntro').textContent = late
      ? (late === 1 ? '1 conta já venceu.' : late + ' contas já venceram.') + ' Veja abaixo o que precisa de atenção.'
      : 'Estas contas estão prestes a vencer.';

    var box = $('dueList');
    box.textContent = '';
    list.forEach(function (it) {
      var e = it.entry;
      var row = document.createElement('div');
      row.className = 'remind-item' + (it.diff < 0 ? ' late' : '');

      var ic = document.createElement('span');
      ic.className = 'item-ic';
      ic.textContent = CATEGORY_ICONS[e.category] || CATEGORY_ICONS.Outros;

      var txt = document.createElement('div');
      txt.className = 'item-main';
      var d = document.createElement('div');
      d.className = 'item-desc';
      d.textContent = e.desc;
      var m = document.createElement('div');
      m.className = 'item-meta';
      m.textContent = dueText(it.diff, e.date);
      txt.appendChild(d);
      txt.appendChild(m);

      var val = document.createElement('div');
      val.className = 'item-val neg';
      val.textContent = money(e.amount);

      row.appendChild(ic);
      row.appendChild(txt);
      row.appendChild(val);
      box.appendChild(row);
    });
    dlg.showModal();
  }

  function renderReminders() {
    var box = $('reminders');
    var list = dueList();
    box.textContent = '';
    box.hidden = !list.length;
    if (!list.length) return;

    var h = document.createElement('h2');
    h.textContent = '⚠️ Contas pendentes (' + list.length + ')';
    box.appendChild(h);

    list.forEach(function (it) {
      var e = it.entry;
      var row = document.createElement('div');
      row.className = 'remind-item' + (it.diff < 0 ? ' late' : '');
      row.dataset.date = e.date;

      var ic = document.createElement('span');
      ic.className = 'item-ic';
      ic.textContent = CATEGORY_ICONS[e.category] || CATEGORY_ICONS.Outros;

      var txt = document.createElement('div');
      txt.className = 'item-main';
      var d = document.createElement('div');
      d.className = 'item-desc';
      d.textContent = e.desc + ' · ' + money(e.amount);
      var m = document.createElement('div');
      m.className = 'item-meta';
      m.textContent = dueText(it.diff, e.date);
      txt.appendChild(d);
      txt.appendChild(m);

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn small pay-btn';
      btn.dataset.pay = e.id;
      btn.textContent = 'Pagar';

      row.appendChild(ic);
      row.appendChild(txt);
      row.appendChild(btn);
      box.appendChild(row);
    });
  }

  function notifyDue() {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    var list = dueList();
    if (!list.length) return;
    var today = todayStr();
    try {
      if (localStorage.getItem(NOTIFY_KEY) === today) return;
      localStorage.setItem(NOTIFY_KEY, today);
    } catch (e) { return; }

    var late = list.filter(function (it) { return it.diff < 0; }).length;
    var body = list.length + (list.length === 1 ? ' conta para pagar' : ' contas para pagar') +
      (late ? ' (' + late + ' vencida' + (late > 1 ? 's' : '') + ')' : '') + '.';
    var opts = { body: body, icon: 'icon-180.png', tag: 'financas-due' };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then(function (reg) { return reg.showNotification('Kofree: contas a pagar', opts); })
        .catch(function () {});
    } else {
      try { new Notification('Kofree: contas a pagar', opts); } catch (e) { /* ignora */ }
    }
  }

  function updateNotifyStatus() {
    var el = $('notifyMsg');
    var btn = $('notifyBtn');
    if (!('Notification' in window)) {
      el.textContent = 'Este navegador não suporta avisos.';
      btn.hidden = true;
    } else if (Notification.permission === 'granted') {
      el.textContent = 'Avisos ativados. Ao abrir o app, você é avisado das contas vencidas ou que vencem em até ' + REMIND_DAYS + ' dias.';
      btn.hidden = true;
    } else if (Notification.permission === 'denied') {
      el.textContent = 'Avisos bloqueados. Libere nas configurações do navegador para este site.';
      btn.hidden = true;
    } else {
      el.textContent = '';
      btn.hidden = false;
    }
  }

  function enableNotifications() {
    if (!('Notification' in window)) return;
    Notification.requestPermission().then(function () {
      updateNotifyStatus();
      notifyDue();
    });
  }

  // ---------- Renderização ----------
  function renderMonth() {
    $('monthTitle').textContent = monthName(view.year, view.month);

    var ins = monthEntries(view.year, view.month, 'in');
    var outs = monthEntries(view.year, view.month, 'out');
    var tIn = sum(ins), tOut = sum(outs), bal = tIn - tOut;

    $('sumIn').textContent = money(tIn);
    $('sumOut').textContent = money(tOut);
    var balEl = $('sumBal');
    balEl.textContent = money(bal);
    balEl.className = bal >= 0 ? 'pos' : 'neg';

    var pending = sum(outs.filter(function (e) { return !e.paid; }));
    $('sumPending').textContent = outs.length ? 'A pagar ainda: ' + money(pending) : '';

    renderHero(bal, tOut);
    renderChart();

    fillList($('listIn'), ins, 'Nenhuma entrada neste mês.');
    fillList($('listOut'), outs, 'Nenhuma saída neste mês.');
  }

  function renderHero(bal, tOut) {
    $('heroBalVal').textContent = money(bal);
    var chip = $('heroStatus');
    chip.className = 'chip ' + (bal >= 0 ? 'ok' : 'bad');
    chip.textContent = bal >= 0 ? '✓ Situação positiva' : '! Situação negativa';

    var py = view.year, pm = view.month - 1;
    if (pm < 0) { pm = 11; py--; }
    var prevOut = sum(monthEntries(py, pm, 'out'));
    var delta = $('heroDelta');
    if (prevOut > 0 && tOut > 0) {
      var pct = Math.round((tOut - prevOut) / prevOut * 100);
      delta.textContent = pct === 0 ? 'Saídas iguais às do mês anterior'
        : 'Saídas ' + (pct > 0 ? '↑ +' : '↓ ') + pct + '% em relação ao mês anterior';
    } else {
      delta.textContent = '';
    }
  }

  // Gráfico de barras (SVG) das entradas e saídas dos últimos 6 meses
  function svgEl(name, attrs, text) {
    var el = document.createElementNS(SVG_NS, name);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, String(attrs[k])); });
    if (text != null) el.textContent = text;
    return el;
  }

  function renderChart() {
    var W = 600, H = 210, top = 14, bottom = 28, plotH = H - top - bottom;
    var months = [];
    for (var i = 5; i >= 0; i--) {
      var y = view.year, m = view.month - i;
      while (m < 0) { m += 12; y--; }
      months.push({
        y: y, m: m,
        inn: sum(monthEntries(y, m, 'in')),
        out: sum(monthEntries(y, m, 'out')),
        label: new Date(y, m, 1).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')
      });
    }
    var max = months.reduce(function (t, x) { return Math.max(t, x.inn, x.out); }, 0);
    var host = $('chart');
    host.textContent = '';

    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'xMidYMid meet' });
    [0, 0.5, 1].forEach(function (f) {
      var gy = top + plotH * (1 - f);
      svg.appendChild(svgEl('line', { x1: 0, x2: W, y1: gy, y2: gy, 'class': 'grid' }));
    });

    var slot = W / months.length, bw = Math.min(34, slot / 3);
    months.forEach(function (x, idx) {
      var cx = slot * idx + slot / 2;
      [['inn', 'bar-in', -bw - 2, 'Entradas'], ['out', 'bar-out', 2, 'Saídas']].forEach(function (b) {
        var h = max ? Math.round(x[b[0]] / max * plotH) : 0;
        if (x[b[0]] > 0 && h < 3) h = 3;
        var r = svgEl('rect', { x: cx + b[2], y: top + plotH - h, width: bw, height: h, rx: 5, 'class': b[1] });
        r.appendChild(svgEl('title', {}, x.label + ' · ' + b[3] + ': ' + money(x[b[0]])));
        svg.appendChild(r);
      });
      var cur = x.y === view.year && x.m === view.month;
      svg.appendChild(svgEl('text', { x: cx, y: H - 8, 'text-anchor': 'middle', 'class': cur ? 'cur' : '' }, x.label));
    });
    host.appendChild(svg);
  }

  function fillList(ul, items, emptyText) {
    ul.textContent = '';
    if (!items.length) {
      var li = document.createElement('li');
      li.className = 'empty';
      li.textContent = emptyText;
      ul.appendChild(li);
      return;
    }
    items.forEach(function (e) {
      var li = document.createElement('li');
      if (e.paid) li.className = 'paid';
      li.dataset.id = e.id;

      var main = document.createElement('div');
      main.className = 'item-main';
      var d = document.createElement('div');
      d.className = 'item-desc';
      d.textContent = e.desc;
      var meta = document.createElement('div');
      meta.className = 'item-meta';
      var day = e.date.slice(8, 10) + '/' + e.date.slice(5, 7);
      var parts = [day];
      if (e.type === 'out') parts.push(e.category);
      if (e.fixed) parts.push('fixa');
      if (e.installTotal) {
        var left = e.installTotal - e.installCur;
        parts.push('parcela ' + e.installCur + '/' + e.installTotal);
        parts.push(left === 0 ? 'última parcela' : left === 1 ? 'resta 1 parcela' : 'restam ' + left + ' parcelas');
      }
      if (e.type === 'out') parts.push(e.paid ? 'paga' : 'pendente');
      meta.textContent = parts.join(' · ');
      main.appendChild(d);
      main.appendChild(meta);

      var val = document.createElement('div');
      val.className = 'item-val ' + (e.type === 'in' ? 'pos' : 'neg');
      val.textContent = money(e.amount);

      var ic = document.createElement('span');
      ic.className = 'item-ic';
      ic.textContent = e.type === 'in' ? IN_ICON : (CATEGORY_ICONS[e.category] || CATEGORY_ICONS.Outros);

      li.appendChild(ic);
      li.appendChild(main);
      li.appendChild(val);
      if (e.type === 'out') {
        var pay = document.createElement('button');
        pay.type = 'button';
        pay.className = 'btn small pay-btn' + (e.paid ? ' ghost' : '');
        pay.dataset.pay = e.id;
        pay.textContent = e.paid ? 'Desfazer' : 'Pagar';
        li.appendChild(pay);
      }
      ul.appendChild(li);
    });
  }

  function renderYear() {
    $('monthTitle').textContent = String(view.year);
    var body = $('yearBody');
    body.textContent = '';
    var totalIn = 0, totalOut = 0;

    for (var m = 0; m < 12; m++) {
      var i = sum(monthEntries(view.year, m, 'in'));
      var o = sum(monthEntries(view.year, m, 'out'));
      totalIn += i; totalOut += o;

      var tr = document.createElement('tr');
      tr.dataset.month = String(m);
      var name = new Date(view.year, m, 1).toLocaleDateString('pt-BR', { month: 'short' });
      addCell(tr, name);
      addCell(tr, money(i), 'pos');
      addCell(tr, money(o), 'neg');
      addCell(tr, money(i - o), i - o >= 0 ? 'pos' : 'neg');
      body.appendChild(tr);
    }

    var foot = $('yearFoot');
    foot.textContent = '';
    var tf = document.createElement('tr');
    addCell(tf, 'Total');
    addCell(tf, money(totalIn), 'pos');
    addCell(tf, money(totalOut), 'neg');
    addCell(tf, money(totalIn - totalOut), totalIn - totalOut >= 0 ? 'pos' : 'neg');
    foot.appendChild(tf);
  }

  function addCell(tr, text, cls) {
    var td = document.createElement('td');
    td.textContent = text;
    if (cls) td.className = cls;
    tr.appendChild(td);
  }

  // ---------- Abas ----------
  var currentTab = 'Month';
  function showTab(name) {
    currentTab = name;
    ['Month', 'Year', 'Backup'].forEach(function (n) {
      $('view' + n).hidden = n !== name;
      $('tab' + n).classList.toggle('active', n === name);
    });
    $('heroBal').hidden = name !== 'Month';
    $('prev').style.visibility = $('next').style.visibility = name === 'Backup' ? 'hidden' : 'visible';
    refresh();
  }

  function refresh() {
    renderReminders();
    if (currentTab === 'Month') renderMonth();
    else if (currentTab === 'Year') renderYear();
    else $('monthTitle').textContent = 'Backup';
  }

  function step(delta) {
    if (currentTab === 'Year') {
      view.year += delta;
    } else {
      view.month += delta;
      if (view.month < 0) { view.month = 11; view.year--; }
      if (view.month > 11) { view.month = 0; view.year++; }
    }
    refresh();
  }

  // ---------- Diálogo de lançamento ----------
  function openDialog(type, entry) {
    editing = { id: entry ? entry.id : null, type: type };
    $('dlgTitle').textContent = (entry ? 'Editar ' : 'Nova ') + (type === 'in' ? 'entrada' : 'saída');
    $('fError').textContent = '';
    $('fDesc').value = entry ? entry.desc : (type === 'in' ? 'Salário líquido' : '');
    $('fAmount').value = entry ? amountToInput(entry.amount) : '';
    var today = new Date();
    var defDate = (today.getFullYear() === view.year && today.getMonth() === view.month)
      ? monthKey(view.year, view.month) + '-' + pad(today.getDate())
      : monthKey(view.year, view.month) + '-01';
    $('fDate').value = entry ? entry.date : defDate;

    var cat = $('fCat');
    cat.textContent = '';
    CATEGORIES.forEach(function (c) {
      var o = document.createElement('option');
      o.value = o.textContent = c;
      cat.appendChild(o);
    });
    cat.value = entry ? entry.category : 'Outros';
    $('fPaid').checked = entry ? entry.paid : false;
    $('fFixed').checked = entry ? entry.fixed : false;
    $('fInstCur').value = entry && entry.installTotal ? String(entry.installCur) : '';
    $('fInstTotal').value = entry && entry.installTotal ? String(entry.installTotal) : '';

    var isOut = type === 'out';
    $('rowCat').hidden = $('rowPaid').hidden = $('rowInst').hidden = !isOut;
    $('btnDelete').hidden = !entry;
    $('dlg').showModal();
  }

  function onSubmit(ev) {
    ev.preventDefault();
    var desc = $('fDesc').value.trim();
    var amount = parseAmount($('fAmount').value);
    var date = $('fDate').value;
    if (!desc) { $('fError').textContent = 'Informe uma descrição.'; return; }
    if (amount === null) { $('fError').textContent = 'Valor inválido. Exemplo: 1250,90'; return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { $('fError').textContent = 'Informe a data.'; return; }

    var isOut = editing.type === 'out';
    var instCur = 0, instTotal = 0;
    var totalTxt = $('fInstTotal').value.trim(), curTxt = $('fInstCur').value.trim();
    if (isOut && (totalTxt || curTxt)) {
      var t = /^\d{1,3}$/.test(totalTxt) ? parseInt(totalTxt, 10) : 0;
      var c = curTxt ? (/^\d{1,3}$/.test(curTxt) ? parseInt(curTxt, 10) : 0) : 1;
      if (t < 2 || t > MAX_INSTALLMENTS) { $('fError').textContent = 'Total de parcelas deve ser de 2 a ' + MAX_INSTALLMENTS + '.'; return; }
      if (c < 1 || c > t) { $('fError').textContent = 'Parcela atual deve ser de 1 até ' + t + '.'; return; }
      instCur = c; instTotal = t;
    }
    var data = {
      type: editing.type,
      desc: desc.slice(0, 80),
      amount: amount,
      date: date,
      category: isOut ? $('fCat').value : 'Outros',
      paid: isOut ? $('fPaid').checked : false,
      fixed: $('fFixed').checked,
      installCur: instCur,
      installTotal: instTotal
    };

    if (editing.id) {
      var idx = state.entries.findIndex(function (e) { return e.id === editing.id; });
      if (idx >= 0) { data.id = editing.id; state.entries[idx] = data; }
    } else {
      data.id = newId();
      state.entries.push(data);
      // Gera as parcelas seguintes, uma por mês
      var baseY = parseInt(date.slice(0, 4), 10), baseM = parseInt(date.slice(5, 7), 10) - 1;
      var baseDay = parseInt(date.slice(8, 10), 10);
      for (var n = instCur + 1; n <= instTotal; n++) {
        var k = n - instCur;
        var ty = baseY + Math.floor((baseM + k) / 12), tm = (baseM + k) % 12;
        var lastDay = new Date(ty, tm + 1, 0).getDate();
        state.entries.push({
          id: newId(), type: 'out', desc: data.desc, amount: data.amount,
          date: monthKey(ty, tm) + '-' + pad(Math.min(baseDay, lastDay)),
          category: data.category, paid: false, fixed: data.fixed,
          installCur: n, installTotal: instTotal
        });
      }
    }
    save();
    $('dlg').close();
    // Mostra o mês do lançamento salvo
    view.year = parseInt(date.slice(0, 4), 10);
    view.month = parseInt(date.slice(5, 7), 10) - 1;
    refresh();
  }

  function onDelete() {
    if (!editing || !editing.id) return;
    if (!confirm('Excluir este lançamento?')) return;
    state.entries = state.entries.filter(function (e) { return e.id !== editing.id; });
    save();
    $('dlg').close();
    refresh();
  }

  // ---------- Copiar fixas do mês anterior ----------
  function copyFixed() {
    var py = view.year, pm = view.month - 1;
    if (pm < 0) { pm = 11; py--; }
    var src = monthEntries(py, pm, 'out').filter(function (e) { return e.fixed; });
    if (!src.length) { alert('Não há contas fixas no mês anterior.'); return; }

    var existing = monthEntries(view.year, view.month, 'out');
    var added = 0;
    src.forEach(function (e) {
      var dup = existing.some(function (x) { return x.desc === e.desc && x.fixed; });
      if (dup) return;
      var day = parseInt(e.date.slice(8, 10), 10);
      var last = new Date(view.year, view.month + 1, 0).getDate();
      state.entries.push({
        id: newId(), type: 'out', desc: e.desc, amount: e.amount,
        date: monthKey(view.year, view.month) + '-' + pad(Math.min(day, last)),
        category: e.category, paid: false, fixed: true
      });
      added++;
    });
    save();
    refresh();
    alert(added ? added + ' conta(s) copiada(s).' : 'As contas fixas já estavam neste mês.');
  }

  // ---------- Backup ----------
  function exportBackup() {
    var blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), entries: state.entries }, null, 2)],
      { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'financas-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    $('backupMsg').textContent = 'Backup exportado.';
  }

  function importBackup(ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) { $('backupMsg').textContent = 'Arquivo muito grande.'; return; }
    var reader = new FileReader();
    reader.onload = function () {
      var data;
      try { data = sanitizeData(JSON.parse(String(reader.result))); } catch (e) { data = null; }
      if (!data) { $('backupMsg').textContent = 'Arquivo de backup inválido.'; return; }
      if (!confirm('Importar ' + data.entries.length + ' lançamentos? Isso substitui os dados atuais deste aparelho.')) return;
      state = data;
      save();
      $('backupMsg').textContent = 'Backup importado com sucesso.';
      refresh();
    };
    reader.onerror = function () { $('backupMsg').textContent = 'Não foi possível ler o arquivo.'; };
    reader.readAsText(file);
  }

  // ---------- Inicialização ----------
  function init() {
    load();
    var now = new Date();
    view.year = now.getFullYear();
    view.month = now.getMonth();

    $('prev').addEventListener('click', function () { step(-1); });
    $('next').addEventListener('click', function () { step(1); });
    $('tabMonth').addEventListener('click', function () { showTab('Month'); });
    $('tabYear').addEventListener('click', function () { showTab('Year'); });
    $('tabBackup').addEventListener('click', function () { showTab('Backup'); });

    document.querySelectorAll('[data-add]').forEach(function (b) {
      b.addEventListener('click', function () { openDialog(b.dataset.add, null); });
    });

    $('reminders').addEventListener('click', function (ev) {
      var payBtn = ev.target.closest('button[data-pay]');
      if (payBtn) {
        var target = state.entries.find(function (e) { return e.id === payBtn.dataset.pay; });
        if (target) { target.paid = true; save(); refresh(); }
        return;
      }
      var row = ev.target.closest('.remind-item');
      if (!row) return;
      view.year = parseInt(row.dataset.date.slice(0, 4), 10);
      view.month = parseInt(row.dataset.date.slice(5, 7), 10) - 1;
      showTab('Month');
    });
    $('notifyBtn').addEventListener('click', enableNotifications);

    function onListClick(ev) {
      var payBtn = ev.target.closest('button[data-pay]');
      if (payBtn) {
        var target = state.entries.find(function (e) { return e.id === payBtn.dataset.pay; });
        if (target) { target.paid = !target.paid; save(); refresh(); }
        return;
      }
      var li = ev.target.closest('li[data-id]');
      if (!li) return;
      var entry = state.entries.find(function (e) { return e.id === li.dataset.id; });
      if (entry) openDialog(entry.type, entry);
    }
    $('listIn').addEventListener('click', onListClick);
    $('listOut').addEventListener('click', onListClick);

    $('yearBody').addEventListener('click', function (ev) {
      var tr = ev.target.closest('tr[data-month]');
      if (!tr) return;
      view.month = parseInt(tr.dataset.month, 10);
      showTab('Month');
    });

    $('form').addEventListener('submit', onSubmit);
    $('fAmount').addEventListener('input', function (ev) {
      ev.target.value = maskAmount(ev.target.value);
    });
    $('btnCancel').addEventListener('click', function () { $('dlg').close(); });
    $('dueOk').addEventListener('click', function () { $('dlgDue').close(); });
    $('btnDelete').addEventListener('click', onDelete);
    $('copyPrev').addEventListener('click', copyFixed);
    $('export').addEventListener('click', exportBackup);
    $('import').addEventListener('change', importBackup);

    renderReminders();
    renderMonth();
    updateNotifyStatus();
    notifyDue();
    showDuePopup();

    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
  }

  init();
})();
