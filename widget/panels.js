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
  return {bind, open, active, close: () => active()?.close()};
})();
