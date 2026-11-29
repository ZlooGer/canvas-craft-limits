'use strict';
const button = document.querySelector('#open');
const status = document.querySelector('#status');
button.addEventListener('click', async () => {
  button.disabled = true;
  status.hidden = true;
  try {
    await window.CanvasTTYPlugin.canvas.open('chatgpt-limits');
  } catch {
    status.textContent = 'Не удалось открыть окно лимитов.';
    status.hidden = false;
  } finally {
    button.disabled = false;
  }
});