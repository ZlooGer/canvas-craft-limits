# Чистая установка: локальный мост Hermes ↔ CanvasTTY

Этот документ относится к плагину, а не к установке или изменению ядра Hermes.
Поставка остаётся review candidate: успешная проверка контракта не означает
проверенный запуск в CanvasTTY или работу с реальными аккаунтами.

## Что требуется

- Уже установленный CanvasTTY и уже установленный Hermes с его рабочим Python/runtime.
  Установка зависимостей, вход в аккаунты, изменение глобального окружения и
  перезапуск хоста не являются частью приведённой проверки.
- Python 3 и Node.js для офлайн-тестов. Новые зависимости не нужны.
- Каталог **той копии плагина, которую предстоит использовать**. Все команды ниже
  выполнять из его корня. Контракт лежит рядом с `bootstrap.py`, а не в cwd,
  `$HERMES_HOME`, пользовательском профиле или каталоге проекта агента.
- Локально квалифицированный контракт **именно установленной версии CanvasTTY**.
  Он содержит абсолютные пути и SHA-256 доверенных файлов, не токены аккаунтов.
  Не присылайте и не публикуйте его, журналы аккаунтов или чужие настройки.

Отсутствие `hermes-provider/host-bridge-contract.json` нормально для свежей копии
репозитория/архива: файл намеренно исключён из Git. Оно отключает запуск Hermes
через этот мост, но не должно блокировать загрузку сервисов и работу остальных
провайдеров. Настройка выполняется только по явному решению владельца;
плагин не копирует пример, не создаёт контракт, не ищет его на чужой машине и
не подставляет чужой профиль или другую группу аккаунтов.

## 1. Сначала — безопасная диагностика

В PowerShell или Git Bash из корня плагина:

```text
python -I -B hermes-provider/bootstrap.py --check-host-bridge
```

Эта команда читает только локальный контракт и закреплённые в нём файлы хоста:
не запускает Hermes, helper, браузер, аккаунт, runtime probe или установщик,
не создаёт home и не пишет настройки. Передавайте ей только свой доверенный
локальный контракт, а не JSON от неизвестного автора.

Результаты:

| Код/вывод | Значение и действие |
|---|---|
| exit 1, `HERMES_HOST_BRIDGE_MISSING` | Нет локального `hermes-provider/host-bridge-contract.json`. Выполнить локальную настройку ниже; остальные провайдеры не требуют этого файла. |
| exit 1, `HERMES_HOST_BRIDGE_INVALID` | Контракт существует, но не читается/не разбирается, не соответствует платформе, закреплённому ASAR или helper-файлам. Не отключать проверку и не подменять хеши текущими наугад. |
| exit 0, `HERMES_HOST_BRIDGE_OK` | Текущие проверки `qualified_contract()` прошли. Это проверка pinned-файлов, **не** доказательство полного schema-аудита или рабочего PTY/сессии. |

При отсутствии файла обычный bootstrap и `task-relay --broker` также отказывают
с `HERMES_HOST_BRIDGE_MISSING` и ссылкой на этот документ, без сырого
`FileNotFoundError`/абсолютного пути. Подготовка/кнопка запуска Hermes отказывает
до запуска runtime и создания сессии. Проверка в JS launcher — только наличие
обычного файла; окончательная проверка хешей остаётся в bootstrap.
Ошибки другого рода у relay сохраняют нейтральное `Task relay unavailable`,
чтобы не выводить содержимое контрактов, capabilities и персональные пути.

## 2. Локальная настройка — только для квалифицированной сборки

`hermes-provider/host-bridge-contract.example.json` — опубликованный образец
формата и закрепления **конкретной** исследованной сборки. Его
`<CANVASTTY_INSTALL_DIR>` не разворачивается кодом плагина. Хеши примера не являются
универсальными хешами CanvasTTY; версия продукта с тем же названием тоже может
иметь другие байты.

1. Определить реальный каталог установленного CanvasTTY. В нём должны быть
   `CanvasTTY.exe`, `resources/app.asar`, `resources/agent-control` и helper-файлы,
   перечисленные в образце. Не выбирать исследовательскую распаковку вместо
   установленного приложения.
2. Сверить доверенную сборку с квалифицированным образцом. `source_sha256` относится
   к **байтам члена** `out/main/index.js` внутри ASAR, а не к хешу всего архива.
   `file_hashes` закрепляет каждый перечисленный файл целиком.
   `source_ranges` — ссылки для ревью, не самостоятельное разрешение запуска.
   Нужно подтвердить совместимость handoff/runtime/orchestration policy;
   механическое вычисление новых хешей такой проверкой не является.
3. Если сборка соответствует квалифицированному образцу и владелец явно решил
   настроить мост, выполнить следующий блок **PowerShell** из корня плагина.
   Он меняет только placeholders путей, сохраняет все qualification hashes и
   создаёт локальный файл эксклюзивно: существующий контракт не перезаписывается.
   Никакой автоматической установки/включения плагина этот блок не делает.

```powershell
$env:CANVASTTY_INSTALL_DIR = Read-Host 'Абсолютный каталог установленного CanvasTTY'
@'
import json, os
from pathlib import Path

root = Path(os.environ['CANVASTTY_INSTALL_DIR'])
if not root.is_absolute() or not root.is_dir():
    raise SystemExit('Specify an existing absolute CanvasTTY installation directory')
example = Path('hermes-provider/host-bridge-contract.example.json')
target = Path('hermes-provider/host-bridge-contract.json')

def localize(value):
    if isinstance(value, str):
        return value.replace('<CANVASTTY_INSTALL_DIR>', root.as_posix())
    if isinstance(value, list):
        return [localize(item) for item in value]
    if isinstance(value, dict):
        return {localize(key): localize(item) for key, item in value.items()}
    return value

contract = localize(json.loads(example.read_text(encoding='utf-8')))
with target.open('x', encoding='utf-8') as stream:
    json.dump(contract, stream, ensure_ascii=False, indent=2)
print('Local candidate written; qualification is still required')
'@ | python -I -B -
if ($LASTEXITCODE -ne 0) { throw 'Local contract was not created; stop here' }
python -I -B hermes-provider/bootstrap.py --check-host-bridge
if ($LASTEXITCODE -ne 0) { throw 'Host bridge is not qualified; do not launch Hermes' }
Remove-Item Env:CANVASTTY_INSTALL_DIR
```

Если проверка не прошла, остановиться: не запускать Hermes через мост и не
заменять `source_sha256`/`file_hashes` только ради зелёного статуса. Для другой
сборки нужен отдельный локальный review: проверить фактическую host policy,
набор/семантику передаваемых capabilities и helpers, затем получить контракт
для этих точных байтов и снова выполнить read-only проверку. Портативный
генератор квалификации или универсальный установщик здесь не заявлены.
Существующий локальный контракт вручную не перезаписывать без его владельца.

## 3. Защита локального файла и офлайн-регрессия

Команды не читают персональный контракт. `git check-ignore` проверяет только имя:

```text
git check-ignore --no-index hermes-provider/host-bridge-contract.json
python -I -B tests/test_host_bridge_contract.py -v
```

Первый вызов должен вывести относительный путь и завершиться с exit 0.
`.gitignore` уже содержит точное правило; образец остаётся публикуемым.
Если персональный файл когда-либо был добавлен в Git раньше, ignore не удаляет
его из индекса/истории: **не публиковать**, согласовать исправление отдельно.

Тесты используют одноразовую копию разрешённых исходников в `.artifacts/`,
синтетический ASAR/JSON/helper и поддельную инвентаризацию Codex. Они не читают
локальный JSON из исходной копии, авторизацию или установленный runtime.
Проверяются отсутствие файла, отказ без активации примера, CLI bootstrap/relay,
ленивая подготовка Hermes, сохранение platform/hash checks и независимый
Codex prepare. Это не live-проверка всех провайдеров или реальных аккаунтов.

## 4. Следующий разрешённый этап

После квалификации потребуется отдельная приёмка владельцем/родителем:
обычный вход CanvasTTY → запуск Hermes выбранной группы → интерактивный PTY,
сохранение работающих соседних терминалов и независимость других провайдеров.
Установка, разрешение native-кода, вход в реальные аккаунты и перезапуск хоста
требуют отдельного согласования. Наличие `HERMES_HOST_BRIDGE_OK` и зелёные
офлайн-тесты эту приёмку не закрывают.
