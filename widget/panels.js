'use strict';
// Native top-layer dialogs stay inside the plugin document, never a desktop window.
window.AgentLimitsPanels = (() => {
  const bound = new WeakSet();
  const active = () => document.querySelector('dialog.plugin-sheet[open]');
  function open(details, trigger = document.activeElement) {
    if (details.closest('dialog[open]')) return;
    if (active()) return;
    const t = window.AgentLimitsI18n.t;
    const owner = trigger?.closest('.account-group, .account');
    const groupId = owner?.dataset.groupId, accountId = owner?.dataset.accountId;
    const instance = owner?.dataset.instance;
    const accountSelector = instance ? `.account[data-instance="${CSS.escape(instance)}"]` : accountId ? `.account[data-account-id="${CSS.escape(accountId)}"]` : null;
    const triggerClass = trigger?.matches('.group-heading h2') ? '.group-heading h2' : trigger?.classList.contains('group-settings') ? '.group-settings' : trigger?.classList.contains('group-rename') ? '.group-rename' : 'summary';
    const dialog = document.createElement('dialog'); dialog.className = 'plugin-sheet';
    const heading = document.createElement('h2'); heading.id = 'plugin-sheet-title';
    heading.textContent = details.querySelector(':scope > summary')?.textContent || t('Подтверждение');
    dialog.setAttribute('aria-labelledby', heading.id);
    const close = document.createElement('button'); close.type = 'button'; close.className = 'sheet-close';
    close.textContent = t('Закрыть'); close.onclick = () => dialog.close();
    const home = details.parentElement, root = details.closest('section') || document.querySelector('main');
    root.append(dialog); dialog.append(heading, close, details); details.open = true;
    dialog.addEventListener('close', () => {
      details.open = false;
      const currentHome = groupId ? root.querySelector(`.account-group[data-group-id="${CSS.escape(groupId)}"]`) : accountSelector ? root.querySelector(`${accountSelector} .account-settings-home`) : null;
      (home.isConnected ? home : currentHome || root).append(details); dialog.remove();
      document.dispatchEvent(new CustomEvent('agent-limits-panel-close'));
      const selector = groupId ? `.account-group[data-group-id="${CSS.escape(groupId)}"] ${triggerClass}` : accountSelector ? `${accountSelector} .account-more > summary` : null;
      const destination = trigger?.isConnected ? trigger : selector ? document.querySelector(selector) : null;
      destination?.focus({preventScroll:true});
    }, {once:true});
    try { dialog.showModal(); }
    catch (error) { details.open=false; home.append(details); dialog.remove(); throw error; }
    (details.querySelector('input:not([type="checkbox"]),textarea,select,button') || close).focus({preventScroll:true});
  }
  function bind(details) {
    if (bound.has(details)) return;
    bound.add(details);
    details.querySelector(':scope > summary')?.addEventListener('click', event => {
      event.preventDefault();
      if (!details.open) open(details, event.currentTarget);
      else details.closest('dialog.plugin-sheet[open]')?.close();
    });
    details.addEventListener('toggle', () => {
      // Only explicit user activation opens a sheet. A queued toggle during
      // native Escape/close must never reopen it before the close event runs.
      if (!details.open) details.closest('dialog.plugin-sheet[open]')?.close();
    });
  }
  // Single stroke weight for all compact actions. Accessible names stay on the buttons.
  const paths = {
    drag: 'M7 5h.2 M13 5h.2 M7 10h.2 M13 10h.2 M7 15h.2 M13 15h.2',
    edit: 'M4 13l9-9 3 3-9 9-4 1z M11 6l3 3',
    restore: 'M3 9a7 7 0 1 1 2 6 M3 4v5h5',
    settings: 'M3 6h4m4 0h6M3 14h7m4 0h3 M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M10 14a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    terminal: 'M3 5l5 5-5 5 M10 15h7',
    team: 'M7 2h6v5H7z M10 7v3 M4 13v-3h12v3 M1.5 13h5v5h-5z M13.5 13h5v5h-5z'
  };
  function icon(button, name) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 20 20');
    svg.setAttribute('aria-hidden','true');
    svg.setAttribute('class','action-icon '+name);
    const line=document.createElementNS(svg.namespaceURI,'path');
    line.setAttribute('d',paths[name]);
    svg.append(line);
    button.replaceChildren(svg);
  }
  return {icon, bind, open, active, close: () => active()?.close()};
})();
