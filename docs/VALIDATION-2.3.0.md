# 2.3.0 review candidate — not a finished release

Historical baseline below applies to f46b2a9 only. For the changed follow-up candidate, use [REVIEW-FOLLOWUP.md](REVIEW-FOLLOWUP.md) and its new test results; previous 199/32 checks are not acceptance of the changed files.

This branch contains a snapshot of the installed plugin, not the surrounding development workspace. Stable main and existing releases are not replaced by this review candidate. The original NOT_READY.txt is retained.

## Changes available for review

- Four compact account columns where space permits, with responsive narrow layouts.
- Whole-card drag, detachment gestures and alignment guides.
- Individual settings gear for every group: name, color and account order. Populated-group controls follow its upper-right corner; empty groups remain editable and are not deleted automatically.
- Bounded error-log overlay with its own scrolling rather than expansion of the account layout.
- Group persistence and the installed Codex/group/relay implementation and native process helper required by this snapshot. These are candidate functionality, not a claim of completed runtime isolation.

## Checks already executed on the matching installed UI

- Full development checks: 199 Node tests passed, zero failed, one known security test skipped; 17 offline Python and three tooling checks passed.
- Installed manifest entry, UI, board and shared group service: 32 headless checks passed, zero failed, zero skipped. SDK, inventory and storage boundaries used synthetic data; no real authentication, saved reset or running agent was exercised.
- Covered individual gear positioning at scales 0.8 and 1.25, empty-group preservation, color/name/order persistence and reload, dragging and cancellation, and input focus.
- Installed shared group service successfully saved and read a color change on a separate copy of group metadata. This did not reproduce or explain the earlier live-service failure.
- Publication staging checks syntax and manifest entry existence. The published commit archive is compared against the reviewed files; this is distribution verification, not a fresh application acceptance test.

The full checks were not repeated merely to publish the same bytes. No CI success is implied by these local results. No real account state, credentials, logs, screenshots supplied by the owner, backups or development exports are included.

## Still pending / limitations

- Hermes runtime group isolation is not implemented.
- Final independent review and owner acceptance in the actual CanvasTTY application are pending.
- The earlier live color-action failure and embedded-renderer blur have not been proven fixed.
- Automatic resizing of the outer HOME tile is not implemented; no host files or settings are patched.
- Process control handles ordinary failures, not hostile manipulation by another process running as the same user.
- Existing screenshots and the 2.2.0 user guide show the stable release, not this candidate.
- A plugin installer targeting the repository URL downloads the default branch. It will not install this review branch until a deliberate merge; no merge or new release is performed by this publication.

# Кандидат 2.3.0 для проверки — не готовый релиз

В этой ветке опубликована копия установленного плагина с компактными карточками, перетаскиванием, направляющими и собственной шестерёнкой каждой группы: цвет, имя и порядок аккаунтов. Журнал ошибок ограничен отдельной прокручиваемой панелью. Пустые группы сохранены.

Основная ветка main и прежние релизы не заменены. NOT_READY.txt сохранён. Локально ранее прошли 199 Node-проверок (одна security-проверка пропущена), 17 Python и три tooling-проверки; для установленных файлов — 32 headless-проверки на синтетических данных. Для публикации эти прогоны не повторялись.

Не подтверждены: устранение прежнего отказа смены цвета в живом приложении, размытие, полная изоляция Hermes, независимое ревью и пользовательская приёмка. Изменение размера внешней HOME-плитки не реализовано. Хост, пользовательские аккаунты и работающие терминалы не изменялись. Установка по обычному адресу репозитория по-прежнему получает main, а не эту ветку.
