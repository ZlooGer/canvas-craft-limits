'use strict';
(() => {
  const english = {
  "Страница входа открыта. Завершите вход в браузере, затем нажмите «Обновить».": "The sign-in page is open. Complete sign-in in your browser, then click Refresh.",
  "Вход завершён. Обновляем список аккаунтов.": "Signed in. Updating the account list.",
  "Открытие браузера пока не подтверждено. Если страница входа появилась, завершите вход и нажмите «Обновить».": "Browser launch is not confirmed yet. If the sign-in page appeared, complete sign-in and click Refresh.",
  "Hermes не найден. Проверьте установку в %LOCALAPPDATA%\\hermes\\bin.": "Hermes was not found. Check the installation in %LOCALAPPDATA%\\hermes\\bin.",
  "Hermes не смог открыть браузер. Проверьте браузер по умолчанию в Windows.": "Hermes could not open a browser. Check your default Windows browser.",
  "Hermes завершил команду входа с ошибкой. Повторите попытку.": "The Hermes sign-in command failed. Please try again.",
  "Нет данных. Нажмите «Обновить».": "No data. Click Refresh.",
  "Получаем данные из Hermes…": "Fetching data from Hermes…",
  "Аккаунты и порядок загружены. Лимиты по аккаунтам недоступны в этой версии Hermes.": "Accounts and order loaded. Per-account limits are unavailable in this version of Hermes.",
  "В профиле Hermes нет авторизованных аккаунтов OpenAI Codex.": "No signed-in OpenAI Codex accounts in the Hermes profile.",
  "Остаток по двум окнам лимита.": "Remaining capacity in both limit windows.",
  "Нет данных для некоторых лимитов.": "Some limits are unavailable.",
  "Показаны последние данные. Запрашиваем свежие, когда плитка видна.": "Showing the latest data. Fresh data is requested while this tile is visible.",
  "Обновление не удалось. При наличии показаны последние данные.": "Refresh failed. Showing the latest data, if available.",
  "Hermes не ответил вовремя. При наличии показаны последние данные.": "Hermes did not respond in time. Showing the latest data, if available.",
  "Нет данных: не найден Hermes в %LOCALAPPDATA%\\hermes\\bin.": "No data: Hermes was not found in %LOCALAPPDATA%\\hermes\\bin.",
  "нужен вход": "sign-in required",
  "доступен": "ready",
  "лимиты не подтверждены": "limits unconfirmed",
  "на паузе": "paused",
  "в резерве": "standby",
  "ограничен": "limited",
  "недоступен": "unavailable",
  "Сброс {0}": "Resets {0}",
  "Аккаунт {0}": "Account {0}",
  "Название изменено в этом сеансе. Сохранение недоступно.": "Name changed for this session. Saving is unavailable.",
  "Подписка": "Subscription",
  "Указанная дата прошла": "The selected date has passed",
  "Окончание сегодня": "Ends today",
  "До окончания: {0} дн.": "Ends in {0} days",
  "Подписка скоро заканчивается, доступны сохранённые сбросы": "Subscription ends soon; saved resets are available",
  "Дата окончания подписки": "Subscription end date",
  "Укажите дату окончания подписки": "Set the subscription end date",
  "Дата изменена в этом сеансе. Сохранение недоступно.": "Date changed for this session. Saving is unavailable.",
  "Название аккаунта": "Account name",
  "Модель по умолчанию · {0}": "Default model · {0}",
  "Двойной щелчок или F2 — переименовать": "Double-click or press F2 to rename",
  "{0}. Двойной щелчок или F2 для переименования.": "{0}. Double-click or press F2 to rename.",
  "Перетащите на нужную карточку или нажмите Alt и стрелку": "Drag onto another card or press Alt and an arrow key",
  "Изменить позицию ": "Change position for ",
  "Переименовать аккаунт": "Rename account",
  "Вернуть название по умолчанию": "Restore default name",
  "Позиция в очереди CraftAnything": "Position in the CraftAnything queue",
  "Позиция в очереди Hermes": "Position in the Hermes queue",
  "5 часов": "5 hours",
  "Неделя": "Weekly",
  "Выбран": "Selected",
  "Выбрать": "Select",
  "Войти": "Sign in",
  "Следующий доступный: {0}. Выберите его вручную или дождитесь сброса.": "Next available: {0}. Select it manually or wait for the limit to reset.",
  "Дождитесь сброса лимита.": "Wait for the limit to reset.",
  "Сброс по Hermes · {0}": "Hermes reset · {0}",
  "Hermes отдаёт одно время сброса на аккаунт, для окна с максимальным расходом.": "Hermes reports one reset time per account, for the window with the highest usage.",
  "Доступно сбросов: {0}{1}": "Available resets: {0}{1}",
  " · до {0}": " · until {0}",
  "Проверяем сохранённые сбросы…": "Checking saved resets…",
  "Сохранённые сбросы: нет данных": "Saved resets: no data",
  "Проверяем…": "Checking…",
  "Подтвердить расход 1 сброса": "Confirm using 1 reset",
  "Применить сброс": "Apply reset",
  "Будет использован один сохранённый сброс для {0}.": "One saved reset will be used for {0}.",
  "Отмена": "Cancel",
  "Первый в очереди": "First in queue",
  "↑ Использовать первым": "↑ Use first",
  "Порядок недоступен": "Order unavailable",
  "Для новых сессий с порядком fill_first. Автобалансировка Hermes может изменить порядок.": "For new sessions using fill_first. Hermes auto-balancing may change the order.",
  "Сброс применён. Обновляем статистику.": "Reset applied. Updating statistics.",
  "Codex сообщает, что сейчас сброс не требуется.": "Codex reports that a reset is not needed right now.",
  "Сохранённый сброс больше недоступен.": "The saved reset is no longer available.",
  "Этот сброс уже использован.": "This reset has already been used.",
  "Аккаунт или доступный сброс изменился. Повторно проверьте данные.": "The account or available reset changed. Check the data again.",
  "Результат не подтверждён. Сначала проверьте статистику.": "The result is unconfirmed. Check statistics first.",
  "Позиция № {0}.": "Position No. {0}.",
  "{0} теперь № {1}. Автобалансировка Hermes может изменить порядок.": "{0} is now No. {1}. Hermes auto-balancing may change the order.",
  "Сервис не подтвердил новую позицию. Показан актуальный порядок.": "The service did not confirm the new position. Showing the current order.",
  "Приоритет не удалось изменить. Обновите данные и повторите.": "Could not change priority. Refresh and try again.",
  "Проверяем Codex…": "Checking Codex…",
  "Добавьте аккаунт и войдите через Codex.": "Add an account and sign in through Codex.",
  "Лимиты Codex по профилям.": "Codex limits by profile.",
  "Нажмите «Обновить».": "Click Refresh.",
  " Повтор через {0} с.": " Retry in {0} s.",
  "Лимиты агентов Craft": "Craft agent limits",
  "Лимиты Hermes": "Hermes limits",
  "CanvasTTY не разрешил сервис «{0}». Откройте Настройки → Агенты → Нативный код расширений.": "CanvasTTY did not allow the “{0}” service. Open Settings → Agents → Extension native code.",
  "Сервис недоступен. При наличии показаны последние данные.": "Service unavailable. Showing the latest data, if available.",
  "Запрашиваем запуск входа…": "Requesting sign-in…",
  "Профиль выбран для новых запусков Craft.": "Profile selected for new Craft launches.",
  "Craft запущен.": "Craft started.",
  "Вход не запущен: в CanvasTTY откройте Настройки → Агенты → Нативный код расширений и проверьте разрешение для «Лимитов агентов».": "Sign-in was not started: open Settings → Agents → Extension native code in CanvasTTY and check permission for Agent Limits.",
  "Запуск входа не подтверждён. Открытие браузера не проверено.": "Sign-in launch is unconfirmed. Browser launch was not verified.",
  "Не удалось запустить Craft. Проверьте выбранный профиль и закройте уже открытый Craft.": "Could not start Craft. Check the selected profile and close any running Craft instance.",
  "Не удалось выполнить действие. Проверьте разрешение нативного сервиса.": "Could not complete the action. Check native service permission.",
  "Добавить аккаунт": "Add account",
  "Войти / добавить аккаунт": "Sign in / add account",
  "Читаем настройки CraftAnything…": "Reading CraftAnything settings…",
  "Не подтверждён": "Unconfirmed",
  "Бэкенд включён в настройках CraftAnything. Активная сессия не проверяется.": "The backend is enabled in CraftAnything settings. The active session is not verified.",
  "Включено несколько бэкендов Hermes. Активный не определён.": "Multiple Hermes backends are enabled. The active one is unknown.",
  "Включённый бэкенд Hermes не найден.": "No enabled Hermes backend found.",
  "Не удалось прочитать список бэкендов CraftAnything.": "Could not read the CraftAnything backend list.",
  "Hermes Agent (настроенный бэкенд)": "Hermes Agent (configured backend)",
  "Сервис Craft недоступен. Проверьте «Настройки → Агенты → Нативный код расширений».": "Craft service unavailable. Check Settings → Agents → Extension native code.",
  "Вход в пул аккаунтов Hermes": "Sign in to the Hermes account pool",
  "Запрашиваем запуск входа в Hermes…": "Requesting Hermes sign-in…",
  "Вход не запущен. Проверьте разрешение сервиса «Лимиты Hermes» в настройках CanvasTTY.": "Sign-in was not started. Check the Hermes limits service permission in CanvasTTY settings.",
  "Не удалось открыть окно лимитов.": "Could not open the limits window.",
  "Лимиты Агентов": "Agent Limits",
  "Обновить": "Refresh",
  "Интеграция CraftAnything → Hermes": "CraftAnything → Hermes integration",
  "Агент": "Agent",
  "Модель и провайдер": "Model and provider",
  "Не подтверждены для текущего запуска.": "Unconfirmed for the current launch.",
  "Авторизация": "Authentication",
  "В режиме Hermes входом управляет Hermes Agent. Аккаунт текущего запуска не подтверждён.": "In Hermes mode, Hermes Agent handles sign-in. The account for the current launch is unconfirmed.",
  "Лимиты": "Limits",
  "Лимиты Hermes см. на вкладке Hermes. Какие аккаунты и лимиты относятся к запуску Craft, не подтверждено.": "See the Hermes tab for Hermes limits. Accounts and limits associated with the Craft launch are unconfirmed.",
  "Прямой Codex — резервный режим": "Direct Codex — fallback mode",
  "Запустить Craft": "Launch Craft",
  "Подключаемся к Hermes…": "Connecting to Hermes…",
  "Последнее успешное обновление:": "Last successful refresh:",
  "Менеджеры аккаунтов": "Account managers",
  "Аккаунты OpenAI Codex": "OpenAI Codex accounts",
  "Состояние лимитов и время обновления": "Limit status and refresh time"
};
  const host = window.CanvasTTYPlugin;
  let locale = null;
  let initialized = false;
  function applyContext(context) {
    const next = context?.appearance?.locale === 'en' ? 'en' : 'ru';
    if (initialized && next !== locale) {
      // Reload only this sandboxed view. Account preferences remain in SDK storage.
      window.location.reload();
      return;
    }
    locale = next;
    document.documentElement.lang = next;
  }
  host.onContext(applyContext);
  const ready = host.request('host.getContext').then(applyContext).catch(() => {
    if (!locale) applyContext({ appearance: { locale: 'ru' } });
  }).then(() => { initialized = true; });
  function t(source, values = []) {
    const message = locale === 'en' && Object.hasOwn(english, source) ? english[source] : source;
    return message.replace(/\{(\d+)\}/g, (_, index) => String(values[index] ?? ''));
  }
  function translateDOM(root = document) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const source = node.textContent.trim();
      if (Object.hasOwn(english, source)) node.textContent = node.textContent.replace(source, t(source));
    }
    for (const element of root.querySelectorAll('*')) {
      for (const attribute of ['aria-label', 'title']) {
        const source = element.getAttribute(attribute);
        if (source && Object.hasOwn(english, source)) element.setAttribute(attribute, t(source));
      }
      if (element instanceof HTMLTemplateElement) translateDOM(element.content);
    }
  }
  window.AgentLimitsI18n = Object.freeze({ ready, t, translateDOM,
    dateFormatter: options => new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'ru-RU', options) });

})();
