'use strict';
(async () => {
  await window.AgentLimitsI18n.ready;
  const { t, dateFormatter } = window.AgentLimitsI18n;
  window.AgentLimitsI18n.translateDOM();
const button = document.querySelector('#open');
const status = document.querySelector('#status');
button.addEventListener('click', async () => {
  button.disabled = true;
  status.hidden = true;
  try {
    await window.CanvasTTYPlugin.canvas.open('chatgpt-limits');
  } catch {
    status.textContent = t("Не удалось открыть окно лимитов.");
    status.hidden = false;
  } finally {
    button.disabled = false;
  }
});
})();
